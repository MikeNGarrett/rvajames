# conditions_snapshots retention (2026-11-05)

## Problem

Nothing pruned `conditions_snapshots`. The 15-minute USGS cron wrote two rows
per run (one per gauge), and **each row stored the entire raw USGS response**:
three stations × 24 h of 15-minute values (6 series, 691 values, ~69 kB of
JSON, ~12.6 kB compressed). Production on 2026-11-05 (read-only queries):

| | rows | payload | |
|---|---|---|---|
| `usgs` | 28,314 | 342 MB | ~12.6 kB/row |
| `nws_hourly` | 3,961 | 5.6 MB | ~1.4 kB/row |
| `noaa-ahps` | 3,969 | 4.6 MB | ~1.2 kB/row |

Table 392 MB (372 MB of it TOAST) of a 417 MB database, growing ~65 MB/month.

### What happens at the Supabase free-tier cap

- The 500 MB **database size** quota does *not* make the database read-only.
  It is a fair-use quota measured as the **average daily database size over the
  billing period, summed across every project in the organization**. Over it,
  Supabase can restrict the organization so API requests return **HTTP 402**:
  site reads and cron writes would both fail.
- Read-only mode is separate: it starts at 95% of the free plan's 2 GB
  **disk**. A full disk stops Postgres until the project is upgraded.
- Deleted rows keep counting until a VACUUM. Plain VACUUM only makes their
  pages reusable; `VACUUM FULL` is what shrinks the files the quota measures.

At +65 MB/month the live size would have crossed 500 MB around mid-December.

Sources: [Database size](https://supabase.com/docs/guides/platform/database-size),
[Billing on Supabase](https://supabase.com/docs/guides/platform/billing-on-supabase).

## What reads conditions_snapshots (verified in code)

| Reader | Source | Reads | History needed |
|---|---|---|---|
| `getMetroRiverState` (`lib/queries/river-segment.ts`) | `usgs` | typed cols, latest per gauge | latest |
| same, sparkline | `usgs` | `gage_ft`, `fetched_at` | **72 h** |
| `getLocationDetail` (`lib/queries/location.ts`) | `usgs` | typed cols | latest |
| `getRichmondConditionsData`, `getStoredWeather` | `nws_hourly` | `payload` | latest |
| `getLocationDetail`, `getMetroSummary` | `nws_hourly` | `air_temp_f`, `precip_in` | latest |
| `getForecast` (`lib/queries/forecast.ts`) | `noaa-ahps` | `payload` | latest |

**Nothing reads the USGS `payload`.** Normal ranges come from USGS's own
statistics service (`lib/ingest/usgs-percentiles.ts` → `usgs_percentiles`),
not from our snapshots. The 48 h rain hold uses Open-Meteo's `past_days`,
stored in the latest `nws_hourly` row, not snapshot history.

## Changes

1. **Slim USGS payload** (`lib/ingest/usgs.ts`). Rows now store
   `{format: 'usgs-latest-v1', site, readings: [{site, param, value, at}]}`:
   only the readings behind the row's typed columns, including the
   Cartersville temperature proxy when it was used, with the **USGS
   observation time**. That time was never stored before; `fetched_at` keeps
   advancing even when a gauge stops reporting. Measured: 294–406 bytes per row
   vs 12,375 (~30–40× smaller), stored inline (no TOAST). Typed columns are
   unchanged.
2. **Retention** (migration `0023_conditions_snapshots_retention.sql` +
   `lib/ingest/snapshot-retention.ts`). `prune_conditions_snapshots(source,
   older_than, max_rows)` deletes one source's rows older than the cutoff:
   oldest first, capped per call, never a location's newest row (a stalled
   ingest keeps its last-known reading and stale warning). Refuses cutoffs
   inside 4 days (72 h sparkline + 1 day). Service-role only. Called once a
   day from the existing `0 3 * * *` handler (`/api/cron/usgs-percentiles`)
   as its own `ingestion_runs` source, `snapshot-retention` (`rows_written` =
   rows deleted). **No new cron trigger.**
   Window: **30 days** for all three sources (user decision 2026-11-05, over
   90 days or a year of USGS history). Steady state ~7,200 rows:
   ~5,800 `usgs` × ~0.4 kB + ~1,450 `nws_hourly`/`noaa-ahps` × ~1.3 kB.
   Cap 5,000 rows/source/run; steady state deletes ~192 `usgs` + 24 + 24 a day.
3. **One-time cleanup** (`supabase/manual/2026-11-05_conditions_snapshots_cleanup.sql`),
   for a human to run in Studio: launch-day `usgs` rows on access points
   (18), the 30-day rule without the cap, `payload = '{}'` on in-window rows
   still holding raw responses, then `VACUUM (FULL, ANALYZE)`.

## Handoff: order of operations (human)

1. Apply `supabase/migrations/0023_conditions_snapshots_retention.sql` in
   Studio → SQL Editor.
2. Run the cleanup file's STEP 1 → STEP 4 (STEP 3, the VACUUM FULL, on its
   own, away from :00/:15/:30/:45).
3. Deploy (end of round). The slim ingest has no schema dependency. If the
   code ships before step 1, the daily route returns 500 with
   `snapshot-retention: Could not find the function…` in `ingestion_runs`
   until the migration lands; nothing else is affected.

Check after the first 03:00 run:

```sql
select source, ok, rows_written, error, started_at
from ingestion_runs where source = 'snapshot-retention' order by started_at desc limit 3;
```

## Verification (local, prod mirror of 2026-11-05)

- `pnpm sync:prod-to-local --yes` (dump is 1.9 GB, almost all raw USGS JSON).
- `GET /api/cron/usgs` → `{"ok":true,"rowsWritten":2}`; new rows 406 B
  (Westham) and 294 B (City Locks) payload vs 12,375 B before; typed columns
  identical to the previous prod row (3.44 ft, 1,050 cfs, 62.1 °F / 0.74 ft).
- `GET /api/cron/usgs-percentiles` on the uncleaned mirror →
  `"retention":{"ok":true,"rowsWritten":11500}` (5,000 usgs at the cap +
  3,249 nws_hourly + 3,251 noaa-ahps) in 0.31 s; 72 h window untouched
  (576 usgs rows); percentiles and closures still ok.
- Cleanup file on a fresh mirror: 418 MB → 418 MB after STEP 2 → **29 MB**
  after STEP 3 (table 393 MB → 3.5 MB). Re-running the crons afterwards:
  retention deletes 0, ingest writes slim rows beside the `'{}'` ones.
- `/`, `/locations/belle-isle`, `/status` → 200; homepage shows 3.44 ft,
  the sparkline and no stale warning.
- `supabase test db` → pgTAP 10/10 (`supabase/tests/prune_conditions_snapshots.test.sql`).
- Vitest: `lib/ingest/usgs.test.ts`, `lib/ingest/snapshot-retention.test.ts`.

## Follow-ups (not done here)

- `ingestion_runs` is also unbounded: 25k rows / 4.6 MB, ~0.85 MB/month.
  Same pattern applies if it ever matters.
- `ai_interpretations` (5.2 MB) and `metro_summaries` (2.6 MB) grow with
  traffic. They're the AI cache, so prune them by `created_at` only after
  checking the cache-key lifetime in `lib/ai/get-or-generate.ts`.
