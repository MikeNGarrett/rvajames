import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import type { Json } from '@/lib/supabase/types';
import type { RunResult } from './run';
import thresholds from '@/lib/safety/thresholds.json';
import { getUsgsApiKey } from '@/lib/env';

// Parameter codes
const PARAM_GAGE_HT = '00065';       // Gage height, ft (arbitrary datum) — 02037500 Westham
const PARAM_DISCHARGE = '00060';     // Discharge, cfs
const PARAM_WATER_TEMP = '00010';    // Water temperature, °C
const PARAM_TIDAL_ELEV = '62620';    // Estuary water surface elevation above NAVD 1988, ft — 02037705 City Locks

/**
 * Temperature proxy — neither Richmond gauge has an active water temp sensor:
 *   02037500 (Westham) reports only 00060 + 00065
 *   02037705 (City Locks) reports only 62620 (tidal elevation)
 *
 * USGS 02035000 (James River at Cartersville, VA) is ~40 mi upstream and has a
 * live 00010 sensor. Water temperature changes slowly over river distance, so
 * this gives a reasonable ±2–4 °F ballpark for the Richmond reach — good enough
 * for family swim/paddle safety guidance.
 *
 * We include this station in the API request but do NOT write a conditions_snapshot
 * row for it (no matching location in the DB). It is used only as a fallback value
 * for stations that lack their own temp reading.
 */
const TEMP_PROXY_STATION = '02035000'; // James River at Cartersville, VA
const TEMP_PROXY_FOR: Record<string, string> = {
  '02037500': TEMP_PROXY_STATION,
  '02037705': TEMP_PROXY_STATION,
};

/**
 * USGS Water Data API — `latest-continuous` collection (OGC API Features).
 * Replaces the legacy `waterservices.usgs.gov/nwis/iv` service, which USGS
 * decommissions on 2027-02-22 (docs/usgs-migration-plan.md).
 *
 * One GeoJSON feature per time series, carrying only its most recent value.
 * `value` is a string ("6.19"); missing data is null. `time` is UTC ISO.
 * `statistic_id` "00011" = instantaneous (the 15-minute record).
 */
const LATEST_CONTINUOUS_URL =
  'https://api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/items';
const INSTANTANEOUS = '00011';

const OgcFeatureSchema = z.object({
  properties: z.object({
    monitoring_location_id: z.string(),
    parameter_code:         z.string(),
    statistic_id:           z.string().nullable().optional(),
    time:                   z.string(),
    value:                  z.union([z.string(), z.number()]).nullable(),
    unit_of_measure:        z.string().nullable().optional(),
  }),
});

const LatestContinuousSchema = z.object({
  type:     z.literal('FeatureCollection'),
  features: z.array(OgcFeatureSchema),
});

type LatestContinuousResponse = z.infer<typeof LatestContinuousSchema>;

/** Every site+parameter this ingest asks for, as a latest-continuous URL. */
export function latestContinuousUrl(siteIds: string[], paramCodes: string[]): string {
  const params = new URLSearchParams({
    f: 'json',
    monitoring_location_id: siteIds.map((s) => `USGS-${s}`).join(','),
    parameter_code: paramCodes.join(','),
    properties: 'monitoring_location_id,parameter_code,statistic_id,time,value,unit_of_measure',
    limit: '100',
  });
  return `${LATEST_CONTINUOUS_URL}?${params.toString()}`;
}

/**
 * One latest reading exactly as USGS reported it, kept in the snapshot
 * payload as the provenance of the typed columns. Raw units: 00010 is °C.
 * `at` is the USGS observation time (site-local offset), NOT our fetch time —
 * fetched_at keeps advancing even when a gauge stops reporting, so this is
 * the only stored record of how old the reading behind a row really was.
 */
interface UsgsReading {
  site: string;
  param: string;
  /** null when USGS sent its no-data sentinel (-999999) or a non-number */
  value: number | null;
  at: string;
}

/**
 * What a source='usgs' conditions_snapshots row stores in `payload`.
 *
 * Until 2026-11 each row stored the whole raw response (all stations, 24 h of
 * 15-minute values: ~69 kB of JSON, ~12.6 kB compressed, twice per run),
 * which grew the database ~65 MB/month. No reader ever used it — every query
 * reads the typed columns (gage_ft, discharge_cfs, water_temp_f, fetched_at).
 * Legacy rows hold either that raw response (top-level "value" key) or '{}'
 * after the one-time cleanup in supabase/manual/.
 */
interface UsgsSnapshotPayload {
  /**
   * v1 = legacy nwis/iv provenance (`at` in site-local offset);
   * v2 = Water Data API latest-continuous (`at` in UTC). Same shape.
   */
  format: 'usgs-latest-v1' | 'usgs-latest-v2';
  /** The gauge station this row describes. */
  site: string;
  /**
   * The readings behind this row's typed columns: the station's own series,
   * plus the temperature-proxy station's 00010 when water_temp_f came from it.
   */
  readings: UsgsReading[];
}

export interface UsgsSnapshotRow {
  location_id: string;
  source: 'usgs';
  payload: UsgsSnapshotPayload;
  gage_ft: number | null;
  discharge_cfs: number | null;
  water_temp_f: number | null;
}

interface GaugeLocation {
  id: string;
  usgs_station_id: string | null;
}

/** "6.19" → 6.19; null / "" / non-number / legacy -999999 sentinel → null. */
function parseValue(v: string | number | null): number | null {
  if (v === null) return null;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) && n !== -999999 ? n : null;
}

/**
 * Latest reading per site+parameter. Prefers the instantaneous statistic
 * (00011) and, within it, the newest time — result order isn't guaranteed.
 */
function latestReadings(response: LatestContinuousResponse): UsgsReading[] {
  const best = new Map<string, { reading: UsgsReading; instantaneous: boolean }>();
  for (const f of response.features) {
    const p = f.properties;
    const site = p.monitoring_location_id.replace(/^USGS-/, '');
    const reading: UsgsReading = { site, param: p.parameter_code, value: parseValue(p.value), at: p.time };
    const instantaneous = (p.statistic_id ?? INSTANTANEOUS) === INSTANTANEOUS;
    const key = `${site}|${p.parameter_code}`;
    const prev = best.get(key);
    const better = !prev
      || (instantaneous && !prev.instantaneous)
      || (instantaneous === prev.instantaneous && Date.parse(p.time) > Date.parse(prev.reading.at));
    if (better) best.set(key, { reading, instantaneous });
  }
  return [...best.values()].map((b) => b.reading);
}

/** Hours between a USGS observation time and now; Infinity when unparseable. */
function ageHours(at: string, now: Date): number {
  const t = Date.parse(at);
  return Number.isFinite(t) ? (now.getTime() - t) / 3_600_000 : Infinity;
}

const celsiusToF = (c: number) => Math.round((c * 9 / 5 + 32) * 10) / 10;

/**
 * Turn a parsed latest-continuous response into one conditions_snapshots row per gauge
 * location. Pure — no I/O — so the stored shape is unit-tested.
 *
 * Null gage_ft is valid — it means the USGS API returned no timeseries for that
 * station (e.g. 02037705 is a tidal-stream station without active IV data). The
 * row is still written so ingestion_runs.rows_written reflects both gauges were
 * checked.
 */
export function buildUsgsSnapshotRows(
  response: LatestContinuousResponse,
  gaugeLocations: GaugeLocation[],
  now: Date = new Date(),
): UsgsSnapshotRow[] {
  type StationData = {
    gageFt: number | null;
    dischargeCfs: number | null;
    waterTempF: number | null;
    readings: UsgsReading[];
    /** The 00010 reading water_temp_f came from (own sensor or proxy). */
    tempReading: UsgsReading | null;
  };
  const stationData: Record<string, StationData> = {};
  const emptyStation = (): StationData => ({
    gageFt: null, dischargeCfs: null, waterTempF: null, readings: [], tempReading: null,
  });

  // Readings older than the freshness window are kept as provenance (value +
  // observation time) but NOT promoted to the typed columns: a gauge that
  // stopped transmitting must read "unavailable", never its last value.
  const maxLevelAge = thresholds.dataFreshness.usgsLevelMaxAgeHours;
  const maxTempAge = thresholds.dataFreshness.usgsTempMaxAgeHours;

  for (const reading of latestReadings(response)) {
    const station = (stationData[reading.site] ??= emptyStation());
    station.readings.push(reading);

    const age = ageHours(reading.at, now);
    const val = reading.value;
    if (reading.param === PARAM_GAGE_HT) {
      station.gageFt = age <= maxLevelAge ? val : null;
    } else if (reading.param === PARAM_TIDAL_ELEV) {
      // 02037705 City Locks: water surface elevation above NAVD 1988 (ft).
      // Stored in gageFt for structural consistency; NOT comparable to 02037500's
      // gage height (arbitrary datum). Used for tidal context only.
      station.gageFt = age <= maxLevelAge ? val : null;
    } else if (reading.param === PARAM_DISCHARGE) {
      station.dischargeCfs = age <= maxLevelAge ? val : null;
    } else if (reading.param === PARAM_WATER_TEMP && val !== null && age <= maxTempAge) {
      station.waterTempF = celsiusToF(val);
      station.tempReading = reading;
    }
  }

  // Apply temperature proxy fallback: if a Richmond gauge station has null waterTempF
  // (no sensor), substitute the value from the designated proxy station (Cartersville).
  for (const [stationId, proxyId] of Object.entries(TEMP_PROXY_FOR)) {
    const gauge = stationData[stationId];
    const proxy = stationData[proxyId];
    if (gauge && gauge.waterTempF === null && proxy?.waterTempF != null) {
      gauge.waterTempF = proxy.waterTempF;
      gauge.tempReading = proxy.tempReading;
    }
  }

  return gaugeLocations
    .filter((loc): loc is GaugeLocation & { usgs_station_id: string } => Boolean(loc.usgs_station_id))
    .map((loc) => {
      const site = loc.usgs_station_id;
      const data = stationData[site] ?? emptyStation();
      const readings = [...data.readings];
      if (data.tempReading && data.tempReading.site !== site) readings.push(data.tempReading);
      return {
        location_id: loc.id,
        source: 'usgs' as const,
        payload: { format: 'usgs-latest-v2' as const, site, readings },
        gage_ft: data.gageFt,
        discharge_cfs: data.dischargeCfs,
        water_temp_f: data.waterTempF,
      };
    });
}

export async function runUsgsIngestion(): Promise<RunResult> {
  const supabase = await createServerClient('service');

  // Pull gauge locations to determine which USGS stations to fetch
  const { data: gaugeLocations, error: locErr } = await supabase
    .from('locations')
    .select('id, slug, usgs_station_id')
    .eq('kind', 'gauge');

  if (locErr) {
    return { ok: false, rowsWritten: 0, error: `Failed to load gauge locations: ${locErr.message}` };
  }
  if (!gaugeLocations?.length) {
    return { ok: false, rowsWritten: 0, error: 'No gauge locations found in DB' };
  }

  const stationIds = [...new Set(
    gaugeLocations
      .map((l) => l.usgs_station_id)
      .filter((id): id is string => Boolean(id))
  )];

  // Include the temperature proxy station alongside the gauge stations.
  // latest-continuous returns only the series that exist for each site, so
  // asking for all four parameters at all three stations is harmless.
  const allFetchStations = [...new Set([...stationIds, TEMP_PROXY_STATION])];
  const url = latestContinuousUrl(
    allFetchStations,
    [PARAM_GAGE_HT, PARAM_DISCHARGE, PARAM_WATER_TEMP, PARAM_TIDAL_ELEV],
  );

  const apiKey = await getUsgsApiKey();
  const resp = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'RVAJames/1.0 (rvajames.org; river safety app)',
      ...(apiKey ? { 'X-Api-Key': apiKey } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!resp.ok) {
    return { ok: false, rowsWritten: 0, error: `USGS Water Data API HTTP ${resp.status}` };
  }

  const json = await resp.json();
  const parsed = LatestContinuousSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, rowsWritten: 0, error: `Parse error: ${parsed.error.message}` };
  }

  const rows = buildUsgsSnapshotRows(parsed.data, gaugeLocations).map((row) => ({
    ...row,
    payload: row.payload as unknown as Json,
  }));

  if (!rows.length) {
    return { ok: true, rowsWritten: 0 };
  }

  const { error } = await supabase.from('conditions_snapshots').insert(rows);
  if (error) return { ok: false, rowsWritten: 0, error: error.message };

  return { ok: true, rowsWritten: rows.length };
}
