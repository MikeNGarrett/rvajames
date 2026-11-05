/**
 * conditions_snapshots retention — docs/snapshot-retention-plan.md.
 *
 * Runs once a day inside the 03:00 cron (app/api/cron/usgs-percentiles): the
 * account's five Cloudflare cron triggers are all in use, so this piggybacks
 * on an existing handler instead of adding a sixth.
 *
 * What needs history (verified 2026-11-05):
 *   - usgs: latest row per gauge + the last 72 h of gage_ft for the sparkline
 *     (lib/queries/river-segment.ts). Normal ranges come from USGS's own
 *     statistics service via usgs_percentiles, NOT from our snapshots.
 *   - nws_hourly, noaa-ahps: only the latest row is ever read.
 * Anything past the window exists only for after-the-fact debugging.
 *
 * Selection lives in the prune_conditions_snapshots() SQL function
 * (migration 0023): one call per source, oldest first, capped per call, and it
 * never deletes a location's newest row for that source — if an ingest stalls
 * longer than the window, the site keeps its last-known reading and shows the
 * stale-data warning instead of losing the gauge.
 */

import { createServerClient } from '@/lib/supabase/server';
import type { RunResult } from './run';

export interface RetentionPolicy {
  source: string;
  /** Rows fetched more than this many days ago are deleted. */
  keepDays: number;
}

/**
 * Must cover every source that writes conditions_snapshots rows; a source
 * missing here grows without bound. The SQL function refuses windows under
 * 4 days (the 72 h sparkline plus a day of margin).
 */
export const SNAPSHOT_RETENTION: readonly RetentionPolicy[] = [
  { source: 'usgs',       keepDays: 30 },
  { source: 'nws_hourly', keepDays: 30 },
  { source: 'noaa-ahps',  keepDays: 30 },
];

/**
 * Per-source cap per daily run. Steady state deletes ~192 usgs and ~24 rows of
 * each other source a day; the cap only matters for a backlog (e.g. the code
 * ships before the one-time cleanup runs), which then drains over a few days
 * instead of one long statement.
 */
export const PRUNE_MAX_ROWS_PER_SOURCE = 5000;

const DAY_MS = 86_400_000;

/** Cutoff timestamp for a policy: rows fetched before it are eligible. */
export function retentionCutoff(now: Date, keepDays: number): string {
  if (!Number.isFinite(keepDays) || keepDays < 4) {
    throw new Error(`keepDays must be >= 4 (got ${keepDays})`);
  }
  return new Date(now.getTime() - keepDays * DAY_MS).toISOString();
}

/**
 * Delete expired snapshot rows for every policy. One source failing doesn't
 * stop the others. rowsWritten reports rows deleted (the ingestion_runs
 * column is the only per-run counter we have).
 */
export async function runSnapshotRetention(
  now: Date = new Date(),
  policies: readonly RetentionPolicy[] = SNAPSHOT_RETENTION,
): Promise<RunResult> {
  const supabase = await createServerClient('service');
  let deleted = 0;
  const errors: string[] = [];

  for (const { source, keepDays } of policies) {
    let cutoff: string;
    try {
      cutoff = retentionCutoff(now, keepDays);
    } catch (err) {
      errors.push(`${source}: ${String(err)}`);
      continue;
    }

    const { data, error } = await supabase.rpc('prune_conditions_snapshots', {
      p_source:     source,
      p_older_than: cutoff,
      p_max_rows:   PRUNE_MAX_ROWS_PER_SOURCE,
    });

    if (error) {
      errors.push(`${source}: ${error.message}`);
      continue;
    }

    const n = typeof data === 'number' ? data : 0;
    deleted += n;
    if (n === PRUNE_MAX_ROWS_PER_SOURCE) {
      console.warn(`[snapshot-retention] ${source}: hit the ${n}-row cap; backlog continues tomorrow`);
    }
  }

  return {
    ok: errors.length === 0,
    rowsWritten: deleted,
    error: errors.length ? errors.join('; ') : undefined,
  };
}
