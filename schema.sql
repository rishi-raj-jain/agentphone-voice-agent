CREATE TABLE calls (
  call_id          text PRIMARY KEY,
  caller           text NOT NULL,
  direction        text NOT NULL,
  started_at       timestamptz,
  ended_at         timestamptz NOT NULL,
  duration_seconds real,
  transcript       jsonb NOT NULL,
  summary          text
);

CREATE INDEX calls_caller_idx ON calls (caller, ended_at DESC);

CREATE TABLE turns (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  call_id        text NOT NULL,
  caller_text    text NOT NULL,
  reply          text NOT NULL,
  first_chunk_ms integer,
  total_ms       integer NOT NULL,
  interrupted    boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
