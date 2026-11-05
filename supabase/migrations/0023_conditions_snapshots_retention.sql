-- 0023_conditions_snapshots_retention.sql
-- Bounded retention for conditions_snapshots (docs/snapshot-retention-plan.md).
--
-- Before this, nothing pruned the table: the 15-minute USGS cron wrote two
-- rows per run, each carrying the full raw USGS response (~69 kB of JSON,
-- ~12.6 kB compressed), and the table reached 392 MB of a 417 MB database
-- by 2026-11-05. The ingest now stores a ~0.4 kB payload (lib/ingest/usgs.ts);
-- this function lets the daily 03:00 cron (app/api/cron/usgs-percentiles)
-- delete rows past the retention window without a new cron trigger.
--
-- Selection rule, per call:
--   - rows of ONE source fetched before p_older_than,
--   - EXCEPT each location's newest row for that source, so an ingest that
--     stalls longer than the window still leaves the last-known reading (and
--     the site's stale-data warning) in place,
--   - oldest first, at most p_max_rows per call, so a large backlog is worked
--     off over several daily runs instead of in one long statement.
--
-- Hard floor: p_older_than must be at least 4 days ago. The longest history
-- any reader uses is the 72 h gage sparkline (lib/queries/river-segment.ts),
-- so a misconfigured window can never empty it.
--
-- SECURITY INVOKER: the service-role client already has DELETE and bypasses
-- RLS; anon and authenticated can't execute it at all.

create or replace function public.prune_conditions_snapshots(
  p_source     text,
  p_older_than timestamptz,
  p_max_rows   integer default 5000
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  deleted integer;
begin
  if p_source is null or p_older_than is null then
    raise exception 'prune_conditions_snapshots: p_source and p_older_than are required';
  end if;
  if p_older_than > now() - interval '4 days' then
    raise exception 'prune_conditions_snapshots: cutoff % is inside the 4-day floor', p_older_than;
  end if;
  if p_max_rows is null or p_max_rows < 1 then
    raise exception 'prune_conditions_snapshots: p_max_rows must be >= 1';
  end if;

  with doomed as (
    select s.id
    from public.conditions_snapshots s
    where s.source = p_source
      and s.fetched_at < p_older_than
      and exists (
        select 1
        from public.conditions_snapshots newer
        where newer.location_id = s.location_id
          and newer.source      = s.source
          and newer.fetched_at  > s.fetched_at
      )
    order by s.fetched_at
    limit p_max_rows
  )
  delete from public.conditions_snapshots s
  using doomed
  where s.id = doomed.id;

  get diagnostics deleted = row_count;
  return deleted;
end;
$$;

revoke execute on function public.prune_conditions_snapshots(text, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.prune_conditions_snapshots(text, timestamptz, integer)
  to service_role;
