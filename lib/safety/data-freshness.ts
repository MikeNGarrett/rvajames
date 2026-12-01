/**
 * Is a stored reading still current? Pure — no I/O.
 *
 * Readers use this on the LATEST stored row: if our ingest stopped (USGS
 * outage, cron failure, the 2027 WaterServices shutdown), the newest row keeps
 * its old value forever. Past the window the value is "unavailable" — callers
 * pass null on, never the old value and never a default.
 * Windows live in thresholds.json `dataFreshness`.
 */

import thresholds from './thresholds.json';

export function isFresh(
  timestamp: string | null | undefined,
  maxAgeHours: number,
  now: Date = new Date(),
): boolean {
  if (!timestamp) return false;
  const t = Date.parse(timestamp);
  return Number.isFinite(t) && now.getTime() - t <= maxAgeHours * 3_600_000;
}

/** A USGS gauge row's values, with anything past its freshness window nulled. */
export function currentGaugeValues(
  snap: { gage_ft: number | null; discharge_cfs: number | null; water_temp_f: number | null; fetched_at: string } | null | undefined,
  now: Date = new Date(),
): { gageFt: number | null; dischargeCfs: number | null; waterTempF: number | null } {
  if (!snap) return { gageFt: null, dischargeCfs: null, waterTempF: null };
  const f = thresholds.dataFreshness;
  const levelOk = isFresh(snap.fetched_at, f.usgsLevelMaxAgeHours, now);
  const tempOk = isFresh(snap.fetched_at, f.usgsTempMaxAgeHours, now);
  return {
    gageFt:       levelOk ? snap.gage_ft : null,
    dischargeCfs: levelOk ? snap.discharge_cfs : null,
    waterTempF:   tempOk ? snap.water_temp_f : null,
  };
}
