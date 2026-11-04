/**
 * Cold-season safety model — water band × age verdicts.
 *
 * Pure functions; no I/O. The thresholds and the activity × band × age
 * matrix live in thresholds.json `coldSeason` (single source of truth, also
 * rendered into the AI system prompt) and are validated here at module load,
 * so a typo like "cuation" fails fast instead of silently compiling.
 *
 * Bands follow the National Center for Cold Water Safety: warm ≥ 70°F,
 * cool 60–69.9 ("dangerous"), cold 50–59.9 ("immediately life-threatening",
 * maximum cold shock), frigid < 50. Only water temperature decides immersion
 * risk — air temperature is deliberately not an input here.
 */

import { z } from 'zod';
import thresholds from './thresholds.json';
import type { AgeBucket } from '@/lib/url-state';

export type WaterBand = 'warm' | 'cool' | 'cold' | 'frigid';
export type AgeClass = 'young' | 'child' | 'preteen' | 'teen' | 'adult';
export type ColdActivity =
  | 'swim' | 'snorkeling' | 'tubing' | 'wade' | 'kayak' | 'rock-hop' | 'fishing';
export type ActivityStatus = 'safe' | 'caution' | 'deny';

export const COLD_BANDS = ['cool', 'cold', 'frigid'] as const;
export const AGE_CLASSES = ['young', 'child', 'preteen', 'teen', 'adult'] as const;
export const COLD_ACTIVITIES = [
  'swim', 'snorkeling', 'tubing', 'wade', 'kayak', 'rock-hop', 'fishing',
] as const;

// ── Config validation ─────────────────────────────────────────────────────────

const statusSchema = z.enum(['safe', 'caution', 'deny']);
const bandSchema = z.enum(['warm', 'cool', 'cold', 'frigid']);
const rowSchema = z.strictObject({
  young: statusSchema, child: statusSchema, preteen: statusSchema,
  teen: statusSchema, adult: statusSchema,
});
const activitySchema = z.strictObject({ cool: rowSchema, cold: rowSchema, frigid: rowSchema });

const coldSeasonSchema = z.object({
  waterBands: z.object({ warmMinF: z.number(), coolMinF: z.number(), coldMinF: z.number() }),
  bandLabels: z.object({ warm: z.string(), cool: z.string(), cold: z.string(), frigid: z.string() }),
  monthDefaultBand: z.record(z.string(), bandSchema),
  ageClasses: z.object({
    '0-2': z.enum(AGE_CLASSES), '3-5': z.enum(AGE_CLASSES), '6-9': z.enum(AGE_CLASSES),
    '10-13': z.enum(AGE_CLASSES), '14+': z.enum(AGE_CLASSES), none: z.enum(AGE_CLASSES),
  }),
  matrix: z.strictObject({
    swim: activitySchema, snorkeling: activitySchema, tubing: activitySchema,
    wade: activitySchema, kayak: activitySchema, 'rock-hop': activitySchema,
    fishing: activitySchema,
  }),
  happiness: z.object({
    coldApparentPenalties: z.array(z.object({ atOrBelowF: z.number(), penalty: z.number() })),
    tierPenalty: z.object({ frost: z.number(), icy: z.number(), severe: z.number() }),
    /** Water-temp penalty when there's no reading and the band comes from the month default. */
    seasonWaterPenalty: z.object({ cool: z.number(), cold: z.number(), frigid: z.number() }),
  }),
  exposure: z.object({
    chillyFeelsF: z.number(),
    freezingF: z.number(),
    bitterFeelsF: z.number(),
    dangerousFeelsF: z.number(),
    /** Daily snowfall (in) at or above which a day is "icy" (Phase 2 day summary). */
    icySnowfallIn: z.number(),
    pavedLocations: z.array(z.string()),
  }),
});

export const COLD_SEASON = coldSeasonSchema.parse(thresholds.coldSeason);

// ── Bands ─────────────────────────────────────────────────────────────────────

export function waterBandForTemp(tempF: number): WaterBand {
  const b = COLD_SEASON.waterBands;
  if (tempF >= b.warmMinF) return 'warm';
  if (tempF >= b.coolMinF) return 'cool';
  if (tempF >= b.coldMinF) return 'cold';
  return 'frigid';
}

/** User-facing band label. "cool" is never shown as "cool" — it sounds pleasant. */
export function bandLabel(band: WaterBand): string {
  return COLD_SEASON.bandLabels[band];
}

export interface ResolvedWater {
  band:   WaterBand | null;
  tempF:  number | null;
  /** 'reading' = a measured temperature; 'season' = month fallback; 'none' = unknown, warm season. */
  source: 'reading' | 'season' | 'none';
}

/**
 * Resolve the water band for a Richmond calendar date (YYYY-MM-DD).
 * A reading wins; otherwise the month default (USGS often drops water temp
 * in winter); otherwise unknown. Forecast days pass the latest observed
 * reading — water temperature moves slowly over a few days.
 */
export function resolveWater(tempF: number | null, dateIso: string): ResolvedWater {
  if (tempF !== null && Number.isFinite(tempF)) {
    return { band: waterBandForTemp(tempF), tempF, source: 'reading' };
  }
  const month = String(Number(dateIso.slice(5, 7)));
  const fallback = COLD_SEASON.monthDefaultBand[month];
  if (fallback) return { band: fallback, tempF: null, source: 'season' };
  return { band: null, tempF: null, source: 'none' };
}

export function ageClassFor(bucket: AgeBucket): AgeClass {
  return COLD_SEASON.ageClasses[bucket];
}

// ── Activity vocabulary ───────────────────────────────────────────────────────

const COLD_ACTIVITY_FOR_SLUG: Record<string, ColdActivity> = {
  'swim':                'swim',
  'swimming':            'swim',
  'snorkeling':          'snorkeling',
  'tubing':              'tubing',
  'wade':                'wade',
  'kayak-rapids':        'kayak',
  'kayaking-whitewater': 'kayak',
  'kayak-flatwater':     'kayak',
  'rock-hop':            'rock-hop',
  'rock-hopping':        'rock-hop',
  'fishing':             'fishing',
};

export function coldActivityFor(slug: string): ColdActivity | null {
  return COLD_ACTIVITY_FOR_SLUG[slug] ?? null;
}

const IMMERSION_SLUGS = new Set([
  'swim', 'swimming', 'wade', 'tubing', 'snorkeling',
  'kayak-rapids', 'kayaking-whitewater', 'kayak-flatwater',
]);
const WATER_EDGE_SLUGS = new Set(['rock-hop', 'rock-hopping', 'fishing', 'beach-access']);

/** Activities where you are (or may end up) in the water. */
export function isImmersionActivity(slug: string): boolean {
  return IMMERSION_SLUGS.has(slug);
}

/** Activities at the water's edge, where a slip means immersion. */
export function isWaterEdgeActivity(slug: string): boolean {
  return WATER_EDGE_SLUGS.has(slug);
}

// ── Verdicts ──────────────────────────────────────────────────────────────────

export interface ColdVerdict {
  status: ActivityStatus;
  reason: string;
}

/**
 * Whole degrees, except just under a band edge: 59.7°F rounds to "60°F",
 * which is the next band up and would read "Water 60°F — very cold". There
 * the value keeps one decimal so the number and the band agree.
 */
export function formatWaterTempF(tempF: number): string {
  const rounded = Math.round(tempF);
  const b = COLD_SEASON.waterBands;
  const edges = [b.warmMinF, b.coolMinF, b.coldMinF];
  if (rounded > tempF && edges.includes(rounded)) return `${(Math.floor(tempF * 10) / 10).toFixed(1)}°F`;
  return `${rounded}°F`;
}

function waterPhrase(water: ResolvedWater): string {
  if (water.source === 'reading' && water.tempF !== null) {
    return `Water ${formatWaterTempF(water.tempF)}`;
  }
  return `Water is ${water.band ? bandLabel(water.band) : 'cold'} this time of year`;
}

function reasonFor(
  activity: ColdActivity,
  band: Exclude<WaterBand, 'warm'>,
  status: ActivityStatus,
  ageClass: AgeClass,
  phrase: string,
  isReading: boolean,
): string | null {
  const kids = ageClass === 'young' || ageClass === 'child' || ageClass === 'preteen';
  // A season-fallback phrase already names the band ("Water is very cold this
  // time of year"), so only a measured reading gets the label repeated.
  const labelPrefix = isReading ? `${bandLabel(band)}; ` : '';
  switch (activity) {
    case 'swim':
    case 'snorkeling':
      if (status === 'caution') return `${phrase} — cold-shock risk; short dips only, never alone`;
      if (band === 'cool' && kids) return `${phrase} — too cold for kids to swim (cold-shock risk)`;
      return `${phrase} — ${labelPrefix}cold shock can overwhelm strong swimmers`;
    case 'tubing':
      return `${phrase} — too cold for tubing (long immersion)`;
    case 'wade':
      if (status === 'deny') {
        return band === 'frigid'
          ? `${phrase} — too cold for any water play`
          : `${phrase} — too cold for kids to wade`;
      }
      if (status === 'caution') {
        return band === 'cool'
          ? `${phrase} — brief, supervised ankle-deep play only`
          : `${phrase} — feet only, briefly; have dry clothes ready`;
      }
      return `${phrase} — keep wading brief and stay dry above the knees`;
    case 'kayak':
      if (status === 'deny') return `${phrase} — too cold to risk a capsize`;
      if (band === 'frigid') return `${phrase} — drysuit and cold-water skills only; never alone`;
      if (band === 'cold') return `${phrase} — wetsuit or drysuit required`;
      return `${phrase} — dress for immersion; no cotton`;
    case 'rock-hop':
      if (status === 'deny') return `${phrase} — a slip into water this cold is life-threatening`;
      if (status === 'caution') return `${phrase} — a slip means cold-shock immersion`;
      return null;
    case 'fishing':
      if (status === 'caution') {
        return ageClass === 'young' && band === 'cold'
          ? `${phrase} — keep little ones back from the edge`
          : `${phrase} — stay back from slick edges`;
      }
      return null;
  }
}

/**
 * The cold-water ceiling for one activity at one age. Returns null when the
 * activity isn't water-exposed, the band is warm/unknown, or the cell is
 * 'safe' with nothing worth saying. Callers combine this worst-of with the
 * gage / CSO / weather verdicts — it only ever restricts.
 */
export function coldWaterVerdict(
  slug: string,
  water: ResolvedWater,
  ageBucket: AgeBucket,
): ColdVerdict | null {
  const activity = coldActivityFor(slug);
  if (!activity || water.band === null || water.band === 'warm') return null;
  const ageClass = ageClassFor(ageBucket);
  const status = COLD_SEASON.matrix[activity][water.band][ageClass];
  const reason = reasonFor(
    activity, water.band, status, ageClass, waterPhrase(water), water.source === 'reading',
  );
  if (reason === null) return null;
  return { status, reason };
}

/**
 * Location-card reason for cold water. Cards are age-independent (age lives
 * in the activity chips), so this only says the water is too cold — the
 * chips say for whom.
 */
export function coldWaterCardReason(water: ResolvedWater): string | null {
  if (water.band === null || water.band === 'warm') return null;
  const phrase = waterPhrase(water);
  if (water.band === 'cool') return `${phrase} — cold-shock risk; swimming limited by age`;
  return water.source === 'reading'
    ? `${phrase} — ${bandLabel(water.band)}; stay out of the water`
    : `${phrase} — stay out of the water`;
}

// ── Cold air ──────────────────────────────────────────────────────────────────

export type ColdAirZone = 'none' | 'chilly' | 'freezing' | 'bitter' | 'dangerous';

/** Display zone for the feels-like tile (the cold-side mirror of heatStressZone). */
export function coldAirZone(apparentF: number | null): ColdAirZone {
  if (apparentF === null) return 'none';
  const e = COLD_SEASON.exposure;
  if (apparentF <= e.dangerousFeelsF) return 'dangerous';
  if (apparentF <= e.bitterFeelsF) return 'bitter';
  if (apparentF <= e.freezingF) return 'freezing';
  if (apparentF <= e.chillyFeelsF) return 'chilly';
  return 'none';
}

/** Largest applicable cold-side happiness penalty for a feels-like temperature. */
export function coldApparentPenalty(apparentF: number | null): number {
  if (apparentF === null) return 0;
  let worst = 0;
  for (const p of COLD_SEASON.happiness.coldApparentPenalties) {
    if (apparentF <= p.atOrBelowF) worst = Math.max(worst, p.penalty);
  }
  return worst;
}

export function isPavedLocation(slug: string): boolean {
  return COLD_SEASON.exposure.pavedLocations.includes(slug);
}
