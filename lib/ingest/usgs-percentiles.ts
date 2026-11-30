/**
 * USGS Daily Statistics ingest — sub-goal 35.
 *
 * Fetches historical day-of-year percentiles (p10/p25/p50/p75/p90) of daily
 * mean discharge and upserts them into `usgs_percentiles`.
 *
 * Source (2026-11-30): the USGS Water Data Statistics API, which replaces the
 * legacy `waterservices.usgs.gov/nwis/stat` RDB service (decommissioned
 * 2027-02-22; docs/usgs-migration-plan.md):
 *   https://api.waterdata.usgs.gov/statistics/v0/observationNormals
 *     ?monitoring_location_id=USGS-{site}&parameter_code=00060
 *     &normal_type=DOY&computation_type=percentile
 * One feature per site; `properties.data[]` per parameter; `values[]` per
 * day of year ("MM-DD", including "02-29") with parallel `percentiles` /
 * `values` string arrays and a `sample_count`.
 *
 * The statistics API is labelled BETA. A failure leaves the rows already in
 * `usgs_percentiles` in place (they change slowly), and the run is logged as
 * failed on the status page.
 *
 * Only discharge (00060) is used: the comparison shown is "today's flow vs
 * normal for this date" (lib/queries/normal-range.ts).
 */

import { createServerClient } from '@/lib/supabase/server';
import type { RunResult } from './run';
import { getUsgsApiKey } from '@/lib/env';

/** Stations to fetch percentile stats for. Extend when new gauges are added. */
const STATIONS = ['02037500'];

/**
 * Convert (month, day) to 1-based day-of-year using a fixed non-leap year.
 *
 * Feb 29 MUST be handled explicitly: passing it to `new Date(2001, 1, 29)`
 * (2001 = non-leap year) causes JavaScript to overflow to March 1, which returns
 * day 60 — the same value as the real March 1 entry. Two rows in the same upsert
 * batch with the same (station_id, parameter_cd, day_of_year) trigger Postgres:
 * "ON CONFLICT DO UPDATE command cannot affect row a second time".
 *
 * Fix: assign Feb 29 its natural leap-year slot, day 366. No other calendar date
 * in a 365-day year produces 366, so there is no collision.
 */
function dayOfYear(month: number, day: number): number {
  if (month === 2 && day === 29) return 366; // leap-day slot — avoids March 1 collision
  // UTC, not local time: in a time zone with DST the local-date difference is
  // an hour short after the spring change and floor() lands on the previous
  // day (two dates → one day_of_year). Workers run in UTC, so production data
  // was unaffected; local runs were not.
  const d = Date.UTC(2001, month - 1, day);  // 2001 = non-leap year (safe for all other dates)
  const start = Date.UTC(2001, 0, 1);
  return Math.round((d - start) / 86_400_000) + 1;
}

/** Parse numeric column; returns null if absent or not a number. */
function numOrNull(s: string | undefined): number | null {
  if (!s || s.trim() === '') return null;
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
}

const NORMALS_URL = 'https://api.waterdata.usgs.gov/statistics/v0/observationNormals';
const DISCHARGE = '00060';

export interface PercentileRow {
  parameter_cd: string;
  month_nu: number;
  day_nu: number;
  day_of_year: number;
  p10: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  p90: number | null;
  record_count: number | null;
}

export function observationNormalsUrl(stationId: string): string {
  const params = new URLSearchParams({
    monitoring_location_id: `USGS-${stationId}`,
    parameter_code: DISCHARGE,
    normal_type: 'DOY',
    computation_type: 'percentile',
    page_size: '1000',
  });
  return `${NORMALS_URL}?${params.toString()}`;
}

interface NormalsValue {
  time_of_year?: string;
  time_of_year_type?: string;
  percentiles?: string[];
  values?: (string | null)[];
  sample_count?: number | null;
  computation?: string;
}
interface NormalsData {
  parameter_code?: string;
  parent_statistic_id?: string;
  values?: NormalsValue[];
}
interface NormalsResponse {
  features?: { properties?: { data?: NormalsData[] } }[];
  next?: string | null;
}

/**
 * Pure: an observationNormals response → usgs_percentiles rows for daily-mean
 * discharge. Entries without a usable "MM-DD" or percentile set are skipped.
 */
export function parseObservationNormals(json: NormalsResponse): PercentileRow[] {
  const rows: PercentileRow[] = [];
  for (const feature of json.features ?? []) {
    for (const data of feature.properties?.data ?? []) {
      if (data.parameter_code !== DISCHARGE) continue;
      // Daily-mean discharge (statistic 00003) is what the legacy service used.
      if (data.parent_statistic_id && data.parent_statistic_id !== '00003') continue;
      for (const v of data.values ?? []) {
        if (v.computation && v.computation !== 'percentile') continue;
        const m = /^(\d{2})-(\d{2})$/.exec(v.time_of_year ?? '');
        if (!m) continue;
        const month = parseInt(m[1], 10);
        const day = parseInt(m[2], 10);
        const byPct = new Map<string, number | null>();
        (v.percentiles ?? []).forEach((pct, i) => {
          byPct.set(String(Number(pct)), numOrNull(v.values?.[i] ?? undefined));
        });
        rows.push({
          parameter_cd: DISCHARGE,
          month_nu:     month,
          day_nu:       day,
          day_of_year:  dayOfYear(month, day),
          p10:          byPct.get('10') ?? null,
          p25:          byPct.get('25') ?? null,
          p50:          byPct.get('50') ?? null,
          p75:          byPct.get('75') ?? null,
          p90:          byPct.get('90') ?? null,
          record_count: v.sample_count ?? null,
        });
      }
    }
  }
  return rows;
}

/** Fetch every page of day-of-year discharge percentiles for one station. */
async function fetchPercentileNormals(stationId: string): Promise<PercentileRow[]> {
  const apiKey = await getUsgsApiKey();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'RVAJames/1.0 (rvajames.org; river safety app)',
    ...(apiKey ? { 'X-Api-Key': apiKey } : {}),
  };
  const rows: PercentileRow[] = [];
  let url: string | null = observationNormalsUrl(stationId);
  for (let page = 0; url && page < 10; page++) {
    const res: Response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      throw new Error(`USGS statistics HTTP ${res.status} for station ${stationId}`);
    }
    const json = (await res.json()) as NormalsResponse;
    rows.push(...parseObservationNormals(json));
    // Pagination is by next_token; the API returns the token (not a URL) in `next`.
    url = json.next
      ? `${observationNormalsUrl(stationId)}&next_token=${encodeURIComponent(json.next)}`
      : null;
  }
  return rows;
}

export async function runUsgsPercentilesIngestion(): Promise<RunResult> {
  const supabase = await createServerClient('service');
  let rowsWritten = 0;

  for (const stationId of STATIONS) {
    let rows;
    try {
      rows = await fetchPercentileNormals(stationId);
    } catch (err) {
      return {
        ok: false,
        rowsWritten,
        error: `Failed to fetch USGS stats for ${stationId}: ${String(err)}`,
      };
    }

    if (rows.length === 0) {
      console.warn(`[usgs-percentiles] No data rows returned for station ${stationId}`);
      continue;
    }

    // Deduplicate by conflict key before batching. USGS may include both a
    // Feb 29 row and a March 1 row; after dayOfYear() they should now have
    // distinct values (366 vs 60), but this guard catches any future collisions
    // that would otherwise cause "ON CONFLICT DO UPDATE … affect row a second time".
    const seen = new Set<string>();
    const dedupedRows = rows.filter((r) => {
      const key = `${r.parameter_cd}|${r.day_of_year}`;
      if (seen.has(key)) {
        console.warn(`[usgs-percentiles] Dropping duplicate key: station=${stationId} ${key}`);
        return false;
      }
      seen.add(key);
      return true;
    });

    // Upsert in batches of 200 to stay within Supabase payload limits.
    const BATCH = 200;
    for (let i = 0; i < dedupedRows.length; i += BATCH) {
      const batch = dedupedRows.slice(i, i + BATCH).map((r) => ({
        station_id:   stationId,
        parameter_cd: r.parameter_cd,
        day_of_year:  r.day_of_year,
        month_nu:     r.month_nu,
        day_nu:       r.day_nu,
        p10:          r.p10,
        p25:          r.p25,
        p50:          r.p50,
        p75:          r.p75,
        p90:          r.p90,
        record_count: r.record_count,
        fetched_at:   new Date().toISOString(),
      }));

      const { error } = await supabase
        .from('usgs_percentiles')
        .upsert(batch, { onConflict: 'station_id,parameter_cd,day_of_year' });

      if (error) {
        return {
          ok: false,
          rowsWritten,
          error: `Upsert failed at batch ${i / BATCH}: ${error.message}`,
        };
      }

      rowsWritten += batch.length;
    }

    console.log(`[usgs-percentiles] ${stationId}: wrote ${rowsWritten} rows (${dedupedRows.length} after dedup from ${rows.length} raw)`);
  }

  return { ok: true, rowsWritten };
}
