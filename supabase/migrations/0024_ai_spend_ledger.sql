-- 0024_ai_spend_ledger.sql
-- SEC-7 (security audit 2026-12-01): record EVERY paid Anthropic call.
--
-- Before this, cost lived only on the content rows (ai_interpretations,
-- metro_summaries). A call whose output failed schema validation, or whose
-- row failed to persist, was billed by Anthropic but left no row, so:
--   1. its spend was invisible to the SEC-3 daily ceiling, and
--   2. the next request for that key generated again, one paid call per
--      request, with nothing to stop a key that fails reliably.
--
-- ai_spend_ledger gets one row per completed Messages API call, written
-- after the outcome is known (ok / parse_error / persist_error). The daily
-- ceiling now sums this table. Rows with a failure outcome also drive a
-- short per-key backoff in lib/ai/get-or-generate.ts.
--
-- Deploy order: apply this migration, then deploy the code. Either order is
-- safe. Old code against the new function sums an empty ledger (the breaker
-- simply doesn't trip that day). New code against the old schema logs ledger
-- insert errors and its backoff check fails open.
--
-- Size: one ~150-byte row per paid call (tens per day; an abusive day is
-- bounded by the ceiling itself). No pruning needed at this scale.

create table public.ai_spend_ledger (
  id                 bigint generated always as identity primary key,
  created_at         timestamptz not null default now(),
  kind               text        not null check (kind in ('location', 'metro')),
  prompt_hash        text        not null,
  model              text        not null,
  outcome            text        not null check (outcome in ('ok', 'parse_error', 'persist_error')),
  input_tokens       integer     not null check (input_tokens >= 0),
  cache_write_tokens integer     not null check (cache_write_tokens >= 0),
  cache_read_tokens  integer     not null check (cache_read_tokens >= 0),
  output_tokens      integer     not null check (output_tokens >= 0),
  cost_usd           numeric(12, 6) not null check (cost_usd >= 0)
);

-- Daily ceiling: SUM over created_at >= day_start.
create index ai_spend_ledger_created_at_idx on public.ai_spend_ledger (created_at);
-- Failure backoff: recent failure rows for one prompt_hash.
create index ai_spend_ledger_failures_idx on public.ai_spend_ledger (prompt_hash, created_at desc)
  where outcome <> 'ok';

-- RLS stays enabled on every table (project hard constraint). No policies:
-- only the service-role client (RLS-exempt) writes or reads it.
alter table public.ai_spend_ledger enable row level security;

-- The ceiling now sums the ledger: every paid call, including ones that
-- produced no content row. Same signature and return type as 0020, so
-- callers are unchanged.
create or replace function public.daily_ai_spend_usd(day_start timestamptz)
returns double precision
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(cost_usd), 0)::double precision
  from public.ai_spend_ledger
  where created_at >= day_start;
$$;

-- Re-assert 0020's grants (CREATE OR REPLACE keeps them; explicit for review).
revoke execute on function public.daily_ai_spend_usd(timestamptz) from public, anon, authenticated;
grant execute on function public.daily_ai_spend_usd(timestamptz) to service_role;

-- agent_reader read parity (0013 / 0020 pattern).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_reader') then
    grant select on public.ai_spend_ledger to agent_reader;
  end if;
end $$;
