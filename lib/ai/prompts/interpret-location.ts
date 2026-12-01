import { z } from 'zod';
import { formatSeasonDate } from '@/lib/safety/water-quality-season';
import type { ColdTier } from '@/lib/safety/rules';
import type { WaterBand } from '@/lib/safety/cold-season';
import { coldGateLines, waterBandLines } from './cold-blocks';

// ─── Output schema (zod mirrors the JSON schema in system-prompt.ts) ─────────

export const ActivityStatusSchema = z.object({
  slug: z.string(),
  status: z.enum(['safe', 'caution', 'deny']),
  note: z.string(),
});

export const InterpretationSchema = z.object({
  status: z.enum(['safe', 'caution', 'danger', 'flood']),
  headline: z.string(),
  body_md: z.string(),
  activities: z.array(ActivityStatusSchema),
  prep_items: z.array(z.string()),
  attribution: z.array(z.string()),
});

export type Interpretation = z.infer<typeof InterpretationSchema>;

// ─── Water quality input types ────────────────────────────────────────────────

export type WqFreshness = 'current' | 'recent' | 'stale';

/** Freshness label derived from days since collection. */
export function computeWqFreshness(daysOld: number): WqFreshness {
  if (daysOld < 7) return 'current';
  if (daysOld <= 14) return 'recent';
  return 'stale';
}

/** Per-call water quality data for the primary (nearest) JRA station. */
export interface WaterQualityStationInput {
  stationCode: string;
  stationName: string;
  /** E. coli in CFU/100mL, or null if not measured in this sample. */
  ecoliCfuPer100ml: number | null;
  /**
   * Enterococcus in CFU/100mL; always null for all current JRA Richmond-reach
   * stations — all 9 tested stations are E. coli–only (verified 2026-05-25).
   */
  enterococciCfuPer100ml: number | null;
  /** Whole days since the sample was collected. */
  daysOld: number;
  freshness: WqFreshness;
  /** True when the station methodology includes enterococcus. Currently always false. */
  testsEnterococcus: boolean;
}

/** Per-call water quality data for an upstream watch station (typically J24). */
export interface WaterQualityWatchInput {
  stationCode: string;
  stationName: string;
  ecoliCfuPer100ml: number | null;
  daysOld: number;
  freshness: WqFreshness;
}

/**
 * Full water quality block for the AI per-call input.
 * null = no JRA station is mapped to this access point (gauge slugs, pipeline-trail).
 */
export interface WaterQualityInput {
  /** Nearest JRA station; null when no reading exists within the recency window. */
  primaryStation: WaterQualityStationInput | null;
  /** Upstream watch reading (J24 Huguenot Flatwater for most downtown points). */
  watchStation: WaterQualityWatchInput | null;
}

// ─── Per-call input ───────────────────────────────────────────────────────────

export interface InterpretLocationInput {
  date: string;               // YYYY-MM-DD
  locationSlug: string;
  locationName: string;
  ageBucket: '0-2' | '3-5' | '6-9' | '10-13' | '14+' | 'none';
  /** 'observed' for today (live gauge data); 'forecast' for days +1..+3. */
  mode: 'observed' | 'forecast';
  /** Forecast confidence band; null when mode is 'observed'. */
  forecastConfidence: 'high' | 'medium' | 'low' | null;
  /** Calendar days from today. 0 = today (observed). */
  daysOut: number;
  gageFt: number | null;
  dischargeCfs: number | null;
  waterTempF: number | null;
  airTempF: number | null;
  precip24hIn: number | null;
  dataAgeMinutes: number | null;
  activeAdvisoryHeadlines: string[];
  /**
   * Deterministic severe-weather gate (NWS alerts). 'watch'/'warning' (storm)
   * suppresses activity recommendations; 'heat' leads with heat safety without
   * suppressing water activities — heat is an exertion hazard, not a river one.
   */
  severeWeather?: { tier: 'none' | 'heat' | 'watch' | 'warning'; message: string };
  availableActivitySlugs: string[];
  /**
   * Deterministic per-activity verdicts (age-filtered, rules engine). The AI
   * copies slug + status verbatim and writes the note; the serve-time
   * override replaces any status that differs. Optional so older fixtures
   * still type-check; location.ts always sets it.
   */
  deterministicActivities?: { slug: string; status: 'safe' | 'caution' | 'deny'; baseReason: string }[];
  /** Deterministic location card status + reason. */
  deterministicStatus?: { status: 'safe' | 'caution' | 'danger' | 'closed'; reason: string };
  /** Winter / cold / frost gate (coldExposureStatus). */
  cold?: { tier: ColdTier; message: string; detail?: string };
  /** Resolved water band (reading, else month default). */
  water?: { band: WaterBand | null; source: 'reading' | 'season' | 'none' };
  /**
   * James River Watch bacterial data for this location's mapped station(s).
   * null = no JRA station mapping (gauge slugs, pipeline-trail).
   * Non-null with primaryStation=null = station mapped but no recent reading.
   */
  waterQuality: WaterQualityInput | null;
  /**
   * James River Watch sampling season (Memorial Day → Labor Day). Off-season
   * the AI is told testing has stopped and gets no bacteria numbers at all.
   * Optional so older fixtures still type-check; location.ts always sets it.
   */
  bacteriaSeason?: { inSeason: boolean; nextSeasonStart: string };
  /**
   * Upstream CSO signal for this location — count-only (sub-goal 96).
   * null = confirmed: no active CSO events upstream in the past 72 h.
   * Non-null = one or more outfalls discharged upstream within the window,
   * and/or statusUnavailable (a read failed or an upstream outfall missed the
   * latest check — "no overflows" can't be claimed).
   * Outfall names/IDs are intentionally omitted — the AI must use counts and
   * geographic context, never outfall IDs like "CSO 34".
   */
  upstreamCso: {
    count: number;
    mostRecentAt: string | null;
    statusUnavailable?: boolean;
  } | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pluralDays(n: number): string {
  return `${n} day${n !== 1 ? 's' : ''}`;
}

/** Schema A has no "closed" — an operational closure reads as danger. */
function schemaAStatus(s: 'safe' | 'caution' | 'danger' | 'closed'): 'safe' | 'caution' | 'danger' {
  return s === 'closed' ? 'danger' : s;
}

export function buildUserMessage(input: InterpretLocationInput): string {
  const isForecast = input.mode === 'forecast';
  const modeLabel = isForecast
    ? `forecast (${input.forecastConfidence ?? 'unknown'} confidence, day +${input.daysOut})`
    : 'observed';
  const conditionsHeader = isForecast
    ? `--- Forecast conditions (day +${input.daysOut}) ---`
    : '--- Current conditions ---';

  const lines: string[] = [
    `Date: ${input.date}`,
    `Mode: ${modeLabel}`,
    `Location: ${input.locationName} (${input.locationSlug})`,
    `Age context: ${input.ageBucket === 'none' ? 'General audience — no children (adult visitors only)' : `Youngest family member: ${input.ageBucket}`}`,
    '',
    ...(input.severeWeather && (input.severeWeather.tier === 'watch' || input.severeWeather.tier === 'warning')
      ? [
          `--- SEVERE WEATHER (deterministic safety gate, tier: ${input.severeWeather.tier}) ---`,
          input.severeWeather.message,
          'DIRECTIVE: This overrides everything below. Do NOT recommend any activities at this location. Lead with this safety message; today is unsafe to be out near the river regardless of gage or temperature.',
          '',
        ]
      : []),
    ...(input.severeWeather && input.severeWeather.tier === 'heat'
      ? [
          '--- EXTREME HEAT (deterministic safety gate, tier: heat) ---',
          input.severeWeather.message,
          'DIRECTIVE: This is a heat alert, NOT storm weather — do not mention lightning, thunderstorms, or flash flooding. Weave in heat safety (hydration, shade, sun protection, watching kids for heat illness) and prefer morning/evening timing. Do NOT tell people to avoid this location — activities keep their normal statuses below.',
          '',
        ]
      : []),
    ...coldGateLines(input.cold),
    conditionsHeader,
    `Gage height: ${input.gageFt !== null ? `${input.gageFt} ft` : 'unavailable'}`,
    `Discharge: ${input.dischargeCfs !== null ? `${input.dischargeCfs} cfs` : 'unavailable'}`,
    // Water temperature is absent from AHPS forecast payloads; only emit for observed mode.
    ...(isForecast ? [] : [`Water temp: ${input.waterTempF !== null ? `${input.waterTempF}°F` : 'unavailable'}`]),
    ...waterBandLines(input.water, isForecast),
    `Air temp: ${input.airTempF !== null ? `${input.airTempF}°F` : 'unavailable'}`,
    `Precipitation last 24h: ${input.precip24hIn !== null ? `${input.precip24hIn} in` : 'unavailable'}`,
    // Data age only meaningful for observed (live snapshot); forecast data has no age.
    ...(isForecast ? [] : [`Data age: ${input.dataAgeMinutes !== null ? `${input.dataAgeMinutes} minutes` : 'unknown'}`]),
    '',
    '--- Active advisories ---',
    input.activeAdvisoryHeadlines.length
      ? input.activeAdvisoryHeadlines.map((h) => `• ${h}`).join('\n')
      : 'None',
    '',
    '--- Activities available at this location ---',
    input.availableActivitySlugs.join(', '),
    ...(input.deterministicActivities
      ? [
          '',
          '--- Deterministic verdicts (copy statuses verbatim; write notes in your own words) ---',
          ...(input.deterministicStatus
            ? [`deterministic_location_status: ${schemaAStatus(input.deterministicStatus.status)}  (reason: ${input.deterministicStatus.reason})`]
            : []),
          'deterministic_activities:',
          ...input.deterministicActivities.map(
            (a) => `  { slug: "${a.slug}", status: "${a.status}", baseReason: "${a.baseReason}" }`,
          ),
        ]
      : []),
  ];

  // ── Water quality block ────────────────────────────────────────────────────
  lines.push('');
  lines.push('--- Water quality (James River Watch) ---');

  const offSeason = input.bacteriaSeason ? !input.bacteriaSeason.inSeason : false;
  const hasCurrentPrimary = input.waterQuality?.primaryStation != null;
  if (offSeason && input.bacteriaSeason) {
    const resume = formatSeasonDate(input.bacteriaSeason.nextSeasonStart);
    lines.push(hasCurrentPrimary
      // A late sample can trail Labor Day by a few days (J41 on Sep 11 2026).
      ? `Bacteria testing season has ended (Memorial Day–Labor Day); the sample below is ` +
        `one of the last of the season. Testing resumes around ${resume}.`
      : `Bacteria testing is OFF-SEASON: James River Watch samples Memorial Day–Labor Day; ` +
        `results resume around ${resume}. There are no current bacteria results — do not ` +
        'cite any. After rain or a sewer overflow, assume bacteria are elevated and say to ' +
        'skip water contact for 3 days.');
  }

  if (input.waterQuality === null) {
    lines.push('No JRA station mapped for this location.');
  } else {
    const { primaryStation, watchStation } = input.waterQuality;

    if (!primaryStation) {
      lines.push(offSeason
        ? 'Primary station: no current sample (off-season).'
        : 'Primary station: no sample within the 14-day recency window (sampling may be delayed).');
    } else {
      const { stationCode, stationName, ecoliCfuPer100ml, enterococciCfuPer100ml, daysOld, freshness, testsEnterococcus } = primaryStation;
      lines.push(`Primary station: ${stationName} (${stationCode})`);
      lines.push(`  E. coli: ${ecoliCfuPer100ml !== null ? `${ecoliCfuPer100ml} CFU/100mL` : 'not measured in this sample'}`);
      if (testsEnterococcus) {
        lines.push(`  Enterococcus: ${enterococciCfuPer100ml !== null ? `${enterococciCfuPer100ml} CFU/100mL` : 'not measured in this sample'}`);
      } else {
        lines.push(`  Enterococcus: not tested (E. coli–only station)`);
      }
      lines.push(`  Sample age: ${pluralDays(daysOld)} (${freshness})`);
    }

    if (watchStation) {
      const { stationCode, stationName, ecoliCfuPer100ml, daysOld, freshness } = watchStation;
      const ecoliStr = ecoliCfuPer100ml !== null ? `${ecoliCfuPer100ml} CFU/100mL` : 'no reading';
      lines.push(`Watch station: ${stationName} (${stationCode}) — ${ecoliStr}, ${pluralDays(daysOld)} old (${freshness})`);
    }
  }

  // ── Upstream CSO block ─────────────────────────────────────────────────────
  // For observed mode: report events upstream in the past 72h + approximate timing.
  // For forecast mode: the signal reflects advisory windows covering the selected date
  // (not "events right now"), so the tense and framing differ accordingly.
  lines.push('');
  lines.push('--- Upstream CSO (combined sewer overflow) ---');

  const cso = input.upstreamCso;
  if (cso?.count === 0 && cso.statusUnavailable) {
    lines.push('Upstream CSO: STATUS UNAVAILABLE — the overflow monitors upstream did not all report in the latest check.');
    lines.push('Do NOT say there are no overflows upstream. Say the overflow status is unavailable and to skip swimming or wading for 3 days after rain.');
  } else if (!cso || cso.count === 0) {
    lines.push('Upstream CSO: no active events in past 72h.');
  } else if (isForecast) {
    const advisoryWord = cso.count !== 1 ? 'advisories' : 'advisory';
    lines.push(`Upstream CSO: ${cso.count} overflow ${advisoryWord} from upstream will cover the selected date.`);
    lines.push('Advisory window extends through the forecast date; caution for swim/wade on that day.');
  } else {
    lines.push(`Upstream CSO: ${cso.count} event${cso.count !== 1 ? 's' : ''} upstream in past 72h.`);
    if (cso.mostRecentAt) {
      const hoursAgo = Math.round(
        (Date.now() - new Date(cso.mostRecentAt).getTime()) / 3_600_000,
      );
      lines.push(`Most recent event: ~${hoursAgo}h ago.`);
    }
    lines.push('Bacteria likely elevated; caution for swim/wade.');
  }

  lines.push('');
  lines.push('Respond with a single JSON object matching the schema in the system prompt.');

  return lines.join('\n');
}
