import { neon } from '@neon/ai-sdk-provider';
import { attachDatabasePool, waitUntil } from '@neon/functions';
import {
  constructEvent,
  WebhookVerificationError,
  type WebhookEvent,
} from 'agentphone';
import { generateText, streamText, type ModelMessage } from 'ai';
import { Pool } from 'pg';

// Create the pool once at module scope so it's reused across requests.
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
attachDatabasePool(pool);

const model = neon('gpt-5-4-mini');

const INSTRUCTIONS = `You answer the phone for Fixwell Plumbing, which books repair visits.
Your reply is read aloud, so answer in one or two short sentences, with no lists, markdown, or emoji.
When the caller asks about an earlier call, answer from the notes, including any time they asked for.
You can't confirm bookings yourself, so say that a person will call back to confirm.`;

type HistoryItem = { content: string; direction: 'inbound' | 'outbound' };
type TranscriptTurn = { role: 'agent' | 'user'; content: string };
type VoiceData = { callId: string; from: string; transcript: string };
type CallEndedData = {
  callId: string;
  from: string;
  to: string;
  direction: string;
  startedAt?: string;
  endedAt: string;
  durationSeconds?: number;
  transcript: TranscriptTurn[];
  summary?: string | null;
};

// Notes from the caller's last three calls, newest first.
async function callerNotes(caller: string): Promise<string> {
  const { rows } = await pool.query<{ summary: string; ended_at: Date }>(
    `SELECT summary, ended_at FROM calls
     WHERE caller = $1 AND summary IS NOT NULL
     ORDER BY ended_at DESC
     LIMIT 3`,
    [caller]
  );
  return rows
    .map(
      (row) => `- ${row.ended_at.toISOString().slice(0, 10)}: ${row.summary}`
    )
    .join('\n');
}

// Answers one voice turn, sending each sentence as soon as it's written.
function answerTurn(event: WebhookEvent): Response {
  const { callId, from, transcript } = event.data as VoiceData;
  const started = Date.now();
  const encoder = new TextEncoder();
  // AgentPhone closes the stream when the caller starts talking again.
  const abort = new AbortController();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: { text: string; interim?: boolean }) =>
        controller.enqueue(encoder.encode(JSON.stringify(chunk) + '\n'));

      let reply = '';
      let firstChunkMs: number | null = null;
      try {
        const notes = await callerNotes(from);
        const messages: ModelMessage[] = (
          (event.recentHistory ?? []) as HistoryItem[]
        ).map((item) => ({
          role: item.direction === 'inbound' ? 'user' : 'assistant',
          content: item.content,
        }));
        // recentHistory may not include the current turn yet, so add it.
        const last = messages.at(-1);
        if (last?.role !== 'user' || last.content !== transcript) {
          messages.push({ role: 'user', content: transcript });
        }

        const result = streamText({
          model,
          system: notes
            ? `${INSTRUCTIONS}\n\nNotes from this caller's earlier calls:\n${notes}`
            : INSTRUCTIONS,
          messages,
          abortSignal: abort.signal,
        });

        let buffer = '';
        for await (const delta of result.textStream) {
          buffer += delta;
          const sentences = buffer.split(/(?<=[.!?])\s+/);
          buffer = sentences.pop() ?? '';
          for (const sentence of sentences) {
            send({ text: sentence, interim: true });
            firstChunkMs ??= Date.now() - started;
            reply += `${sentence} `;
          }
        }
        // The final chunk has no `interim` flag, which ends the turn.
        send({ text: buffer.trim() });
        firstChunkMs ??= Date.now() - started;
        reply += buffer;
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error('Voice turn failed', callId, error);
          reply =
            "Sorry, I'm having trouble right now. Please call back in a few minutes.";
          send({ text: reply });
        }
      }

      await pool.query(
        `INSERT INTO turns (call_id, caller_text, reply,
                            first_chunk_ms, total_ms, interrupted)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          callId,
          transcript,
          reply.trim(),
          firstChunkMs,
          Date.now() - started,
          abort.signal.aborted,
        ]
      );
      if (!abort.signal.aborted) controller.close();
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(body, {
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

// Writes short notes for the next call when AgentPhone sends no summary.
async function summarize(callId: string, transcript: TranscriptTurn[]) {
  const { text } = await generateText({
    model,
    system:
      'Summarize this phone call in one or two sentences for the next ' +
      'agent. Include what the caller wanted, any times, names, or ' +
      'addresses they gave, and what was agreed.',
    prompt: transcript
      .map((turn) => `${turn.role}: ${turn.content}`)
      .join('\n'),
  });
  await pool.query('UPDATE calls SET summary = $2 WHERE call_id = $1', [
    callId,
    text.trim(),
  ]);
}

async function saveCall(data: CallEndedData) {
  const caller = data.direction === 'outbound' ? data.to : data.from;
  // A retry carries the same callId, so it inserts nothing.
  const { rowCount } = await pool.query(
    `INSERT INTO calls (call_id, caller, direction, started_at, ended_at,
                        duration_seconds, transcript, summary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (call_id) DO NOTHING`,
    [
      data.callId,
      caller,
      data.direction,
      data.startedAt ?? null,
      data.endedAt,
      data.durationSeconds ?? null,
      JSON.stringify(data.transcript),
      data.summary ?? null,
    ]
  );
  if (rowCount && !data.summary && data.transcript.length > 0) {
    waitUntil(summarize(data.callId, data.transcript));
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return new Response('Use POST', { status: 405 });
    }

    const rawBody = await request.text();
    let event: WebhookEvent;
    try {
      event = constructEvent(
        rawBody,
        request.headers.get('x-webhook-signature') ?? '',
        process.env.AGENTPHONE_WEBHOOK_SECRET!,
        request.headers.get('x-webhook-timestamp') ?? ''
      );
    } catch (error) {
      if (error instanceof WebhookVerificationError) {
        return new Response('Invalid signature', { status: 401 });
      }
      throw error;
    }

    if (event.event === 'agent.message' && event.channel === 'voice') {
      // AgentPhone can send an empty transcript as the call ends.
      if (!(event.data as VoiceData).transcript?.trim()) {
        return Response.json({ text: '' });
      }
      return answerTurn(event);
    }
    if (event.event === 'agent.call_ended') {
      await saveCall(event.data as unknown as CallEndedData);
    }
    return new Response(null, { status: 200 });
  },
};
