-- One-time cleanup: conditions_snapshots backlog (docs/snapshot-retention-plan.md)
--
-- FOR A HUMAN TO RUN in Supabase Studio → SQL Editor on PRODUCTION.
-- This file is deliberately outside supabase/migrations/: it deletes data,
-- and VACUUM FULL can't run inside a migration's transaction.
--
-- Order:
--   0. Migration 0023_conditions_snapshots_retention.sql is applied
--      (step 2 calls the function it creates; it fails harmlessly without it).
--   1. Run STEP 1 (read-only) and note the numbers.
--   2. Run STEP 2 as one execution (it is one transaction).
--   3. Run STEP 3 ON ITS OWN — select only that statement and run it.
--      Pick a minute away from :00/:15/:30/:45 (cron writes).
--   4. Run STEP 4 (read-only) to confirm.
--
-- Measured on a local mirror of production taken 2026-11-05 09:42 ET:
--   STEP 2  deletes 18 + 22,648 usgs + 3,249 nws_hourly + 3,251 noaa-ahps
--           rows, slims 5,650 in-window usgs rows: ~4.4 s
--           (expect a few times longer on the hosted instance; the counts
--           will be slightly higher by the time you run it).
--   after STEP 2: database 418 MB, conditions_snapshots 393 MB (unchanged)
--   STEP 3  VACUUM FULL: 0.1 s
--   after STEP 3: database 29 MB, conditions_snapshots 3.5 MB
-- So ~390 MB comes back, and only at STEP 3: Postgres keeps deleted rows'
-- pages until VACUUM, and plain VACUUM only makes them reusable, so the
-- reported database size (what the 500 MB quota measures) would stay ~417 MB.
--
-- VACUUM FULL holds an ACCESS EXCLUSIVE lock on conditions_snapshots while it
-- rewrites the table, so site reads of river data wait for it — a fraction of
-- a second once STEP 2 has shrunk the table to ~7k live rows.

-- ── STEP 1: before (read-only) ───────────────────────────────────────────────
select pg_size_pretty(pg_database_size(current_database()))           as database,
       pg_size_pretty(pg_total_relation_size('public.conditions_snapshots')) as conditions_snapshots;

select source,
       count(*)                                                      as rows,
       count(*) filter (where fetched_at < now() - interval '30 days') as older_than_window,
       pg_size_pretty(sum(pg_column_size(payload))::bigint)          as payload
from public.conditions_snapshots
group by source
order by source;

-- ── STEP 2: delete + slim (one transaction) ──────────────────────────────────
begin;

-- 2a. Launch-day USGS rows (2026-05-23) written against the nine access
--     points before the ingest was limited to gauges. Nothing reads usgs rows
--     for non-gauge locations. Expect 18 rows.
delete from public.conditions_snapshots s
using public.locations l
where l.id = s.location_id
  and s.source = 'usgs'
  and l.kind <> 'gauge';

-- 2b. The daily retention rule without its per-run cap: rows past the window,
--     keeping each location's newest row per source. Same function the
--     03:00 cron calls, so the one-time and recurring rules can't diverge.
--     KEEP IN SYNC with SNAPSHOT_RETENTION in lib/ingest/snapshot-retention.ts.
select public.prune_conditions_snapshots('usgs',       now() - interval '30 days', 1000000) as usgs_deleted;
select public.prune_conditions_snapshots('nws_hourly', now() - interval '30 days', 1000000) as nws_hourly_deleted;
select public.prune_conditions_snapshots('noaa-ahps',  now() - interval '30 days', 1000000) as noaa_ahps_deleted;

-- 2c. USGS rows inside the window still carrying the raw response (~69 kB of
--     JSON each; top-level "value" key). No reader uses it — every query reads
--     the typed columns — so reset it to the column default. Rows written by
--     the slimmed ingest carry {"format": "usgs-latest-v1", ...} and are untouched.
update public.conditions_snapshots
set payload = '{}'::jsonb
where source = 'usgs'
  and payload ? 'value';

commit;

-- ── STEP 3: return the space (RUN ALONE, outside a transaction) ──────────────
vacuum (full, analyze) public.conditions_snapshots;

-- ── STEP 4: after (read-only) ────────────────────────────────────────────────
select pg_size_pretty(pg_database_size(current_database()))           as database,
       pg_size_pretty(pg_total_relation_size('public.conditions_snapshots')) as conditions_snapshots;

select source, count(*) as rows, min(fetched_at) as oldest, max(fetched_at) as newest
from public.conditions_snapshots
group by source
order by source;
