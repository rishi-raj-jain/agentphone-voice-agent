# AgentPhone voice agent with Neon

A phone agent for a plumbing company. [AgentPhone](https://agentphone.ai) turns each caller turn into
text and sends it to a [Neon Function](https://neon.com/docs/compute/functions/overview), which streams
the reply from [Neon AI Gateway](https://neon.com/docs/ai-gateway/overview) one sentence at a time.
AgentPhone speaks each sentence as it arrives. When a call ends, the function saves the transcript in
Postgres and writes a short summary, which the agent reads as notes the next time the same number calls.

## Files

| File | What it does |
| --- | --- |
| `functions/voice-agent.ts` | Verifies each webhook, answers voice turns as NDJSON, and saves calls and summaries |
| `neon.ts` | Declares the `voiceagent` function and AI Gateway |
| `schema.sql` | Creates the `calls` and `turns` tables |

## Set up

```bash
npm install
cp .env.example .env.local
neon projects create --name agentphone-voice-agent --region-id aws-us-east-2
neon link --project-id <project-id>
npm run db:schema
```

Create the agent and its webhook with the AgentPhone API, save the webhook secret in `.env.local`, and
deploy:

```bash
npm run deploy
```

Then attach a phone number to the agent and call it.

The guide is at [neon.com/guides/agentphone-voice-agent-neon-functions](https://neon.com/guides/agentphone-voice-agent-neon-functions).
