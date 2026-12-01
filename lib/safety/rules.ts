/**
 * Deterministic safety rules engine.
 * Pure functions — no I/O, no AI, no side effects.
 * Single source of truth alongside lib/safety/thresholds.json.
 */

import thresholds from './thresholds.json';
import type { UpstreamCsoSignal } from './upstream-cso';
import type { AgeBucket } from '@/lib/url-state';
import { classifyAlert, advisoryAppliesTo } from './alerts';
import {
  coldWaterVerdict,
  coldWaterCardReason,
  isImmersionActivity,
  isWaterEdgeActivity,
  isPavedLocation,
  coldApparentPenalty,
  formatWaterTempF,
  COLD_SEASON,
  type ColdAirZone,
  type ResolvedWater,
  type WaterBand,
} from './cold-season';
import { combineVerdicts, reasonsAt, ACTIVITY_ORDER, LOCATION_ORDER, type Contribution } from './combine';
import { coldSignalForDay, type WeatherDaySummary } from './weather-days';

/**
 * SafetyStatus includes 'closed' for locations that are operationally
 * unavailable (bridge out, park closure, etc.).
 *
 * 'closed' is NOT a worse safety level than 'danger' — it's a categorical
 * state meaning "unavailable regardless of conditions." Color mapping:
 *   closed  → neutral gray with lock icon (not red)
 *   danger  → red
 *   caution → yellow
 *   safe    → green
 */
export type SafetyStatus = 'safe' | 'caution' | 'danger' | 'closed';


// ─── Individual rule functions ────────────────────────────────────────────────

/**
 * Converts a gage height to a metro-level status.
 * All thresholds key to USGS 02037500 (Westham upriver gauge).
 * Returns null if gageFt is null (no data available).
 */
export function gageHeightStatus(gageFt: number | null): SafetyStatus | 'unknown' {
  if (gageFt === null) return 'unknown';
  if (gageFt > thresholds.gage.high_max_ft) return 'danger';
  if (gageFt > thresholds.gage.elevated_max_ft) return 'caution';
  if (gageFt > thresholds.gage.normal_max_ft) return 'caution';
  return 'safe';
}

/**
 * Status based on rainfall in the last 24–48h.
 * Any rain above the trigger threshold → swim hold for 72h.
 */
export function postRainSwimStatus(rain48hIn: number | null | undefined): SafetyStatus {
  if (rain48hIn == null) return 'safe'; // no data = assume no rain
  return rain48hIn >= thresholds.swim.post_rain_trigger_in_24h ? 'caution' : 'safe';
}

/**
 * Status based on active CSO advisories.
 * Any active CSO advisory → swimming danger at all locations.
 */
export function csoAdvisoryStatus(
  advisories: Array<{ kind: string }>,
): SafetyStatus {
  const hasCSO = advisories.some((a) => a.kind === 'cso_overflow');
  return hasCSO ? 'danger' : 'safe';
}

/**
 * Status based on E. coli bacteria count (CFU/100 mL).
 */
export function bacterialStatus(
  latestCfu: number | null,
): SafetyStatus | 'unknown' {
  if (latestCfu === null) return 'unknown';
  if (latestCfu >= thresholds.swim.ecoli_unsafe_cfu_per_100ml) return 'danger';
  if (latestCfu >= thresholds.swim.ecoli_max_cfu_per_100ml) return 'caution';
  return 'safe';
}

// ─── Rapids class ────────────────────────────────────────────────────────────

export type RapidsClassValue = 'I-II' | 'II-III' | 'III-IV' | 'IV-V';

export interface RapidsClassResult {
  class:  RapidsClassValue;
  label:  string;
}

/**
 * Returns the whitewater rapids class for the Richmond urban reach
 * based on the upriver USGS gauge (02037500, arbitrary datum).
 */
export function rapidsClass(upriverGageFt: number): RapidsClassResult {
  for (const band of thresholds.rapidsClass.bands) {
    if (band.maxGageFt === null || upriverGageFt <= band.maxGageFt) {
      return { class: band.class as RapidsClassValue, label: band.label };
    }
  }
  // Fallback (should never reach — last band has maxGageFt: null)
  return { class: 'IV-V', label: 'Expert only / avoid' };
}

// ─── River-wide activity statuses ────────────────────────────────────────────

export type RiverwideActivitySlug =
  | 'swimming'
  | 'rock-hopping'
  | 'kayaking-whitewater'
  | 'hiking';

export interface RiverwideActivityStatus {
  slug:        RiverwideActivitySlug;
  status:      'safe' | 'caution' | 'deny';
  baseReason:  string; // deterministic reason; AI rewrites as a friendly note
}

export type ActivityVerdictStatus = 'safe' | 'caution' | 'deny';

/**
 * Near-river cold exposure tier (coldExposureStatus). 'watch' is banner-only
 * and never changes a verdict; 'chilly' is notes-only (Phase 2 data).
 */
export type ColdTier = 'none' | 'watch' | 'chilly' | 'frost' | 'icy' | 'severe';

/** What drove the cold tier: snow/ice, wind chill / bitter cold, or frost. */
export type ColdKind = 'winter' | 'cold' | 'frost' | null;

/**
 * Wording for the stay-home and stay-away tiers. "Winter warning" only when
 * the tier is about snow/ice; a bitter-cold day (an Extreme Cold Warning or a
 * forecast feels-like ≤ 10/20°F) says cold, not ice.
 */
function coldCopy(kind: ColdKind | undefined) {
  const cold = kind === 'cold';
  return {
    severeLabel:    cold ? 'Dangerous cold' : 'Winter warning',
    severeCard:     cold
      ? 'Dangerous cold — stay home and away from the river today'
      : 'Winter warning in effect — stay home and away from the river today',
    severeActivity: cold ? 'Dangerous cold — stay home today' : 'Winter warning in effect — stay home today',
    icyLabel:       cold ? 'Bitter cold' : 'Icy conditions',
    icyCard:        cold ? 'Bitter cold — stay away from the river area today' : 'Icy — stay away from the river area today',
    icyPaved:       cold ? 'Bitter cold — paved paths only, keep it short' : 'Icy patches — paved paths only, with care',
  };
}

/** How exposed a location is when it's icy: rocks/banks, unpaved trail, or paved walk. */
export type ExposureClass = 'river-edge' | 'trail' | 'paved';

/**
 * Everything an activity verdict depends on besides the gage. Shared by the
 * river-wide chips and every other activity so they can't disagree about the
 * same water, weather, or sewer conditions.
 */
export interface ActivityContext {
  /** Resolved water band (reading, else month fallback) — cold-water ceiling. */
  water:             ResolvedWater;
  /** Youngest family member — the cold-water matrix is age-aware. */
  ageBucket:         AgeBucket;
  rain48hIn:         number;
  /** Per-location: an active overflow UPSTREAM of this spot. */
  activeCSOAdvisory: boolean;
  /**
   * "No overflows upstream" can't be confirmed (failed read, or an upstream
   * outfall missed the latest check). Caps water contact at caution.
   */
  csoStatusUnavailable?: boolean;
  bacterialAdvisoryActive?: boolean;
  /** Off-season: no bacteria testing — water contact can't be called safe. */
  waterQualityUntested?: boolean;
  /**
   * Storm/flood/heat gate from severeWeatherStatus(). Storm tiers gate ALL
   * activities (warning → deny, watch → caution); 'heat' cautions only
   * exertion (hiking) — heat is not a reason to stay out of the water.
   */
  severeWeather:     SevereWeatherTier;
  /** Winter/cold gate from coldExposureStatus(). */
  cold:              ColdTier;
  /** What set the cold tier — picks the wording (icy vs bitter cold, warning vs forecast). */
  coldKind?:         ColdKind;
  /** Defaults to 'river-edge' (most conservative) when unknown. */
  exposureClass?:    ExposureClass;
}

export interface RiverwideInput extends ActivityContext {
  /** Westham gage height; null = unavailable (never substitute a default). */
  upriverGageFt: number | null;
}

/** Shown wherever the overflow check can't be confirmed. */
export const CSO_STATUS_UNAVAILABLE = 'Overflow status unavailable';

/** Shown wherever an in-water verdict can't use the river level. */
export const RIVER_LEVEL_UNAVAILABLE = 'River level unavailable — check the current before getting in';

/** Caution for an in-water activity when the gage is unknown. */
const riverUnknown = (): AC => ({ status: 'caution', source: 'river-unknown', reason: RIVER_LEVEL_UNAVAILABLE });

type AC = Contribution<ActivityVerdictStatus>;

/** Activities gated by bacteria / sewer / rain signals. */
const WATER_CONTACT_SLUGS = new Set(['swimming', 'swim', 'wade', 'tubing', 'snorkeling']);
const LAND_SLUGS = new Set([
  'hiking', 'hike', 'bird-watching', 'bridge-crossing', 'belle-isle-pedestrian', 'rock-climbing',
]);

function waterContactContributions(slug: string, ctx: ActivityContext): AC[] {
  if (!WATER_CONTACT_SLUGS.has(slug)) return [];
  const isSwim = slug === 'swimming' || slug === 'swim';
  const what = isSwim ? 'no swimming' : 'no water contact';
  const out: AC[] = [];
  if (ctx.activeCSOAdvisory) {
    out.push({ status: 'deny', source: 'water-quality', reason: `Sewer overflow upstream — ${what} for 72 h` });
  } else if (ctx.csoStatusUnavailable) {
    out.push({
      status: 'caution', source: 'cso-unknown',
      reason: isSwim
        ? `${CSO_STATUS_UNAVAILABLE} — skip swimming for 3 days after rain`
        : `${CSO_STATUS_UNAVAILABLE} — skip water play for 3 days after rain`,
    });
  }
  if (ctx.rain48hIn >= thresholds.riverWideActivities.swimming.rain48hTriggerIn) {
    out.push({
      status: 'deny', source: 'water-quality',
      reason: `${ctx.rain48hIn.toFixed(1)}" rain in 48 h — bacterial contamination risk`,
    });
  }
  if (ctx.bacterialAdvisoryActive) {
    out.push({ status: 'deny', source: 'water-quality', reason: 'Bacterial water-quality advisory in effect' });
  }
  if (ctx.waterQualityUntested) {
    out.push({
      status: 'caution', source: 'untested',
      reason: isSwim
        ? 'No bacteria testing until Memorial Day — skip swimming for 3 days after rain'
        : 'No bacteria testing until Memorial Day — skip water play for 3 days after rain',
    });
  }
  return out;
}

function coldWaterContributions(slug: string, ctx: ActivityContext): AC[] {
  const v = coldWaterVerdict(slug, ctx.water, ctx.ageBucket);
  return v ? [{ status: v.status, reason: v.reason, source: 'cold-water' }] : [];
}

function exposureContributions(slug: string, ctx: ActivityContext): AC[] {
  const cls = ctx.exposureClass ?? 'river-edge';
  const copy = coldCopy(ctx.coldKind);
  switch (ctx.cold) {
    case 'severe':
      return [{ status: 'deny', source: 'winter', reason: copy.severeActivity }];
    case 'icy':
      if (slug === 'rock-climbing') {
        return [{ status: 'deny', source: 'exposure', reason: ctx.coldKind === 'cold' ? 'Bitter cold — no climbing today' : 'Icy rock — no climbing today' }];
      }
      if (LAND_SLUGS.has(slug) && cls === 'paved') {
        return [{ status: 'caution', source: 'exposure', reason: copy.icyPaved }];
      }
      return [{ status: 'deny', source: 'exposure', reason: copy.icyCard }];
    case 'frost':
      if (slug === 'rock-hopping' || slug === 'rock-hop') {
        return [{ status: 'deny', source: 'exposure', reason: 'Frost — rocks stay slick until they warm up' }];
      }
      if (slug === 'rock-climbing') {
        return [{ status: 'caution', source: 'exposure', reason: 'Cold, slick rock early — wait for it to warm up' }];
      }
      if (slug === 'bridge-crossing' || slug === 'belle-isle-pedestrian') {
        return [{ status: 'caution', source: 'exposure', reason: 'Frosty bridge decks are slick early' }];
      }
      if ((slug === 'hiking' || slug === 'hike' || slug === 'bird-watching') && cls !== 'paved') {
        return [{ status: 'caution', source: 'exposure', reason: 'Frosty start — slick rocks, roots and boardwalks early' }];
      }
      if (slug === 'fishing' || slug === 'beach-access') {
        return [{ status: 'caution', source: 'exposure', reason: 'Frost — edges stay slick until they warm up' }];
      }
      return [];
    case 'chilly':
      // Notes only — no status change: the trail is fine, dress for it.
      if (LAND_SLUGS.has(slug) || slug === 'fishing') {
        return [{ status: 'safe', source: 'exposure', reason: 'Chilly — warm layers, no cotton' }];
      }
      return [];
    default:
      return [];
  }
}

function weatherContributions(slug: string, ctx: ActivityContext): AC[] {
  const out: AC[] = [];
  // warning: physical hazard (lightning, flash flooding) — everything denied.
  // watch:   conditions can turn fast — nothing better than caution.
  // heat:    exertion hazard only — hiking cautioned; water activities keep
  //          their water-quality/gage verdicts (a hot day is a river day).
  if (ctx.severeWeather === 'warning') {
    out.push({ status: 'deny', source: 'storm', reason: 'Severe weather warning — stay off the river and trails' });
  } else if (ctx.severeWeather === 'watch') {
    out.push({ status: 'caution', source: 'watch', reason: 'Severe weather watch — conditions can turn fast' });
  } else if (ctx.severeWeather === 'heat' && (slug === 'hiking' || slug === 'hike')) {
    out.push({ status: 'caution', source: 'heat', reason: 'Extreme heat — hydrate, go early or late' });
  }
  out.push(...exposureContributions(slug, ctx));
  return out;
}

/** All non-gage contributions for an activity, in one place for every producer. */
function contextContributions(slug: string, ctx: ActivityContext): AC[] {
  return [
    ...waterContactContributions(slug, ctx),
    ...coldWaterContributions(slug, ctx),
    ...weatherContributions(slug, ctx),
  ];
}

/** Swimming's gage rule — shared by the river-wide chip and the swim tile. */
function swimGageContributions(g: number | null): AC[] {
  if (g === null) return [riverUnknown()];
  const sw = thresholds.riverWideActivities.swimming;
  const out: AC[] = [{ status: 'safe', source: 'gage', reason: `Gage ${g} ft — normal range` }];
  if (g > sw.denyMinGageFt) {
    out.push({ status: 'deny', source: 'flood', reason: `Gage ${g} ft — above ${sw.denyMinGageFt} ft swim deny threshold` });
  } else if (g > sw.safeMaxGageFt) {
    out.push({ status: 'caution', source: 'gage', reason: `Gage ${g} ft — elevated, strong swimmers only` });
  }
  return out;
}

/**
 * Returns exactly 4 river-wide activity statuses in canonical order:
 * swimming → rock-hopping → kayaking-whitewater → hiking.
 *
 * Gage thresholds key to USGS 02037500 (Westham upriver gauge). Every rule
 * contributes {status, reason, source}; combineVerdicts picks the worst
 * status and explains it with the highest-precedence reason at that status.
 * The AI copies slug + status verbatim and writes a note; it never derives
 * them (and the serve-time override enforces that).
 */
export function riverWideActivityStatuses(input: RiverwideInput): RiverwideActivityStatus[] {
  const g = input.upriverGageFt;
  const rw = thresholds.riverWideActivities;

  // Unknown river level: in-water activities are caution (owner decision
  // 2026-11-30); hiking keeps its baseline. Never a substituted gage.
  const gage: Record<RiverwideActivitySlug, AC[]> = g === null
    ? {
        swimming: swimGageContributions(null),
        'rock-hopping': [riverUnknown()],
        'kayaking-whitewater': [riverUnknown()],
        hiking: [{ status: 'safe', source: 'gage', reason: 'River level unavailable — watch for high water on riverside trails' }],
      }
    : {
      swimming: swimGageContributions(g),
      'rock-hopping': [
        { status: 'safe', source: 'gage', reason: `Gage ${g} ft — rocks well exposed` },
        ...(g >= rw['rock-hopping'].denyMinGageFt
          ? [{ status: 'deny', source: 'flood', reason: `Gage ${g} ft — rocks submerged above ${rw['rock-hopping'].denyMinGageFt} ft` } as AC]
          : g > rw['rock-hopping'].safeMaxGageFt
            ? [{ status: 'caution', source: 'gage', reason: `Gage ${g} ft — reduced rock exposure, slippery surfaces` } as AC]
            : []),
      ],
      'kayaking-whitewater': [
        { status: 'safe', source: 'gage', reason: `Gage ${g} ft — Class ${rapidsClass(g).class} conditions` },
        ...(g > rw['kayaking-whitewater'].denyMinGageFt
          ? [{ status: 'deny', source: 'flood', reason: `Gage ${g} ft — Class IV–V, expert or avoid` } as AC]
          : g < rw['kayaking-whitewater'].safeMinGageFt
            ? [{ status: 'caution', source: 'gage', reason: `Gage ${g} ft — low flow, rocky hazards for paddlers` } as AC]
            : g > rw['kayaking-whitewater'].safeMaxGageFt
              ? [{ status: 'caution', source: 'gage', reason: `Gage ${g} ft — Class III–IV, experienced paddlers only` } as AC]
              : []),
      ],
      hiking: [
        { status: 'safe', source: 'gage', reason: 'All riverside trails open' },
        ...(g > rw.hiking.denyMinGageFt
          ? [{ status: 'deny', source: 'flood', reason: `Gage ${g} ft — flood stage, riverside trails closed` } as AC]
          : []),
      ],
    };

  const slugs: RiverwideActivitySlug[] = ['swimming', 'rock-hopping', 'kayaking-whitewater', 'hiking'];
  return slugs.map((slug) => {
    const v = combineVerdicts([...gage[slug], ...contextContributions(slug, input)], ACTIVITY_ORDER);
    return { slug, status: v.status, baseReason: v.reason };
  });
}

/**
 * Verdict for activity slugs not covered by riverWideActivityStatuses
 * (wade, tubing, snorkeling, fishing, kayak-flatwater, bridges, beach,
 * rock-climbing, bird-watching). Same context contributions as the
 * river-wide chips — the old stubs returned 'safe' regardless of cold
 * water, storms, or sewer overflows.
 */
export type NonRiverwideActivitySlug =
  | 'wade'
  | 'rock-climbing'
  | 'fishing'
  | 'snorkeling'
  | 'tubing'
  | 'bird-watching'
  | 'bridge-crossing'
  | 'belle-isle-pedestrian'
  | 'beach-access'
  | 'kayak-flatwater';

export interface NonRiverwideInput extends ActivityContext {
  /** Current Westham gauge reading in ft, or null when unavailable. */
  gageFt: number | null;
}

const CHECK_SITE = 'Conditions vary — check site before visiting';

function nonRiverwideGageContributions(slug: string, g: number | null): AC[] {
  switch (slug) {
    case 'bridge-crossing':
    case 'belle-isle-pedestrian': {
      // Both pedestrian bridges sit ~20 ft above the river. HEC-RAS says deck
      // overtopping at 25 ft, but the City closed Potterfield at ~13 ft
      // Westham during Hurricane Florence (2018) — the threshold is that
      // operational precedent, not the physical overtopping number.
      const out: AC[] = [{ status: 'safe', source: 'gage', reason: '' }];
      const denyAbove = thresholds.activities.bridge_crossing.gage_deny_above_ft;
      if (g !== null && g > denyAbove) {
        out.push({ status: 'deny', source: 'flood', reason: `Gage ${g} ft — bridge may be closed at this stage` });
      }
      return out;
    }
    case 'beach-access': {
      // Beach features (sand strips, low rocks, shore staging) submerge at
      // moderate-high flows.
      const out: AC[] = [{ status: 'safe', source: 'gage', reason: '' }];
      if (g !== null && g > thresholds.activities.beach_access.gage_deny_above_ft) {
        out.push({ status: 'deny', source: 'flood', reason: `Gage ${g} ft — beach access submerged` });
      }
      return out;
    }
    case 'kayak-flatwater': {
      // Calm-water paddling (Huguenot Flatwater, Chapel Island). Narrower
      // band than whitewater: caution above 4 ft, deny above 5.5 ft (debris,
      // current speed near the put-in).
      if (g === null) return [riverUnknown()];
      const kf = thresholds.activities.kayak_flatwater;
      if (g > kf.gage_deny_above_ft) {
        return [{ status: 'deny', source: 'flood', reason: `Gage ${g} ft — too high for calm-water paddling` }];
      }
      if (g > kf.gage_safe_max_ft) {
        return [{ status: 'caution', source: 'gage', reason: `Gage ${g} ft — paddle with experience, PFD required` }];
      }
      return [{ status: 'safe', source: 'gage', reason: `Gage ${g} ft — calm conditions, PFD required` }];
    }
    case 'wade':
    case 'tubing':
    case 'snorkeling': {
      // In-water activities share the swimming gage thresholds.
      if (g === null) return [riverUnknown()];
      const sw = thresholds.riverWideActivities.swimming;
      if (g > sw.denyMinGageFt) {
        return [{ status: 'deny', source: 'flood', reason: `Gage ${g} ft — current too strong for water play` }];
      }
      if (g > sw.safeMaxGageFt) {
        return [{ status: 'caution', source: 'gage', reason: `Gage ${g} ft — stronger current, stay in the shallows` }];
      }
      return [{ status: 'safe', source: 'gage', reason: `Gage ${g} ft — normal range` }];
    }
    case 'rock-climbing':
    case 'fishing':
    case 'bird-watching':
      return [{ status: 'safe', source: 'gage', reason: CHECK_SITE }];
    default:
      return [{ status: 'safe', source: 'gage', reason: '' }];
  }
}

export function nonRiverwideActivityVerdict(
  slug: string,
  input: NonRiverwideInput,
): { status: ActivityVerdictStatus; baseReason: string } {
  const v = combineVerdicts(
    [...nonRiverwideGageContributions(slug, input.gageFt), ...contextContributions(slug, input)],
    ACTIVITY_ORDER,
  );
  return { status: v.status, baseReason: v.reason };
}

// ─── Combined status ──────────────────────────────────────────────────────────

export interface CombinedStatus {
  status: SafetyStatus;
  /** Short human-readable explanation of the dominant rule that set the status */
  reason: string;
  /** 2–5 word label for the pill, e.g. "Normal flow" */
  label: string;
}

export interface MetroStateInput {
  gageFt: number | null;
  precip48hIn?: number | null;
}

/**
 * Operational closure/restriction status — overlaid on weather-based assessment.
 * Supplied by the location_status table (sub-goal 43).
 *
 * kind 'open' → no override
 * kind 'restricted' → worst(caution, weather) with combined reason
 * kind 'closed' | 'closed_indefinite' → status='closed' unconditionally
 */
export interface OperationalStatusOverride {
  kind: 'open' | 'restricted' | 'closed' | 'closed_indefinite';
  reason: string;
  affects: string | null;
}

export interface LocationStatusInput {
  metro:          MetroStateInput;
  /** Advisories with their scope; water-quality ones carry location_ids. */
  advisories:     Array<{ kind: string; severity: string; headline: string; location_ids?: string[] | null }>;
  locationId?:    string | null;
  locationSlug:   string;
  /** All activity slugs at this location (location_activities, not tags, not age-filtered). */
  activitySlugs:  string[];
  water:          ResolvedWater;
  cold?:          ColdTier;
  coldKind?:      ColdKind;
  operationalStatus?: OperationalStatusOverride | null;
  upstreamCso?:   UpstreamCsoSignal | null;
}

type LC = Contribution<SafetyStatus>;

const SWIM_SLUGS = new Set(['swim', 'tubing', 'snorkeling']);

/** Paved walks stay usable when it's icy; river-edge spots don't. */
export function locationExposureClass(slug: string, activitySlugs: string[]): ExposureClass {
  if (isPavedLocation(slug)) return 'paved';
  if (activitySlugs.some((s) => isImmersionActivity(s) || isWaterEdgeActivity(s))) return 'river-edge';
  return 'trail';
}

const DEFAULT_LABEL: Record<SafetyStatus, string> = {
  closed:  'Access closed',
  danger:  'Check advisories',
  caution: 'Use caution',
  safe:    'Good conditions',
};

/**
 * Location card status. Every rule contributes {status, reason, label,
 * source}; combineVerdicts takes the worst status and explains it with the
 * highest-precedence reason at that status, so the card's reason and label
 * always describe the status they sit next to.
 *
 * Cards are age-independent (age lives in the activity chips). Cold water
 * caps a card at caution, and only where people get in the water — red is
 * reserved for hazards to being there at all (flood, storm, winter).
 */
export function combinedLocationStatus(input: LocationStatusInput): CombinedStatus {
  const { metro, operationalStatus, activitySlugs, locationSlug } = input;

  // ── Operational closure takes precedence over everything ──────────────────
  if (
    operationalStatus &&
    (operationalStatus.kind === 'closed' || operationalStatus.kind === 'closed_indefinite')
  ) {
    const scopeLabel = operationalStatus.affects ? `${operationalStatus.affects}: ` : '';
    return {
      status: 'closed',
      reason: `${scopeLabel}${operationalStatus.reason}`,
      label:  'Access closed',
    };
  }

  const loc = thresholds.locations[locationSlug as keyof typeof thresholds.locations];
  const immersion = activitySlugs.some(isImmersionActivity);
  const hasSwim = activitySlugs.some((s) => SWIM_SLUGS.has(s));
  const c: LC[] = [];
  const g = metro.gageFt;

  // 1. Flood closure (location-specific). Pushed FIRST: it ties the global
  //    high-water danger on status and source, and combineVerdicts keeps the
  //    earliest of equal contributions — the specific "closes this location"
  //    reason should win over the generic gage threshold.
  if (
    g !== null && loc && 'flood_close_ft' in loc &&
    typeof loc.flood_close_ft === 'number' && g >= loc.flood_close_ft
  ) {
    c.push({ status: 'danger', source: 'flood', reason: `Gage ${g} ft — ${loc.flood_close_ft} ft closes this location`, label: 'High water' });
  }

  // 2. Gage height (baseline + primary signal)
  if (g === null) {
    c.push({ status: 'caution', source: 'river-unknown', reason: 'River level unavailable — check conditions before visiting', label: 'Level unavailable' });
  } else if (g > thresholds.gage.high_max_ft) {
    c.push({ status: 'danger', source: 'flood', reason: `Gage ${g} ft — above ${thresholds.gage.high_max_ft} ft high threshold`, label: 'High water' });
  } else if (g > thresholds.gage.elevated_max_ft) {
    c.push({ status: 'caution', source: 'gage', reason: `Gage ${g} ft — above ${thresholds.gage.elevated_max_ft} ft elevated threshold`, label: 'Elevated flow' });
  } else if (g > thresholds.gage.normal_max_ft) {
    c.push({ status: 'caution', source: 'gage', reason: `Gage ${g} ft — slightly elevated, use caution`, label: 'Elevated flow' });
  } else {
    c.push({ status: 'safe', source: 'gage', reason: `Gage ${g} ft — normal range`, label: 'Good conditions' });
  }

  // 3. Advisories, by classified family (not raw CAP severity).
  //    Storm/flood: warning → danger, watch/advisory → caution (matches the
  //    chips' overlay). Water quality: only at its own locations. Heat and
  //    winter/cold/frost go through their own gates; CSO via step 4.
  for (const a of input.advisories) {
    if (!advisoryAppliesTo(a, input.locationId)) continue;
    const cls = classifyAlert(a);
    if (cls.family === 'storm' || cls.family === 'flood') {
      const isWarning = cls.level === 'warning' || a.severity === 'extreme';
      c.push(isWarning
        ? { status: 'danger', source: 'storm', reason: a.headline, label: 'Severe weather' }
        : { status: 'caution', source: 'watch', reason: a.headline, label: 'Weather watch' });
    } else if (cls.family === 'water-quality') {
      if (a.severity === 'high' || a.severity === 'extreme') {
        c.push(immersion
          ? { status: 'danger', source: 'water-quality', reason: 'Bacteria above the safe limit — no water contact', label: 'Water quality' }
          : { status: 'caution', source: 'water-quality', reason: 'Bacteria elevated — avoid water contact', label: 'Water quality' });
      } else if (a.severity === 'moderate' && immersion) {
        c.push({ status: 'caution', source: 'water-quality', reason: 'Bacteria elevated — avoid water contact', label: 'Water quality' });
      }
    }
  }

  // 4. CSO — per-location via the upstream signal (contamination flows
  //    downstream). Swim spots → no swimming (danger); everywhere else →
  //    avoid water contact (caution). Swim spots come from real activities.
  //    Unknown status (failed read / an upstream outfall missed the last
  //    check) caps water-contact spots at caution — never "no overflows".
  if ((input.upstreamCso?.count ?? 0) > 0) {
    c.push(hasSwim
      ? { status: 'danger', source: 'water-quality', reason: 'Sewer overflow upstream — no swimming for 72 h', label: 'Sewer overflow' }
      : { status: 'caution', source: 'water-quality', reason: 'Sewer overflow upstream — avoid water contact for 72 h', label: 'Sewer overflow' });
  } else if (input.upstreamCso?.statusUnavailable && activitySlugs.some((s) => WATER_CONTACT_SLUGS.has(s))) {
    c.push({
      status: 'caution', source: 'cso-unknown',
      reason: `${CSO_STATUS_UNAVAILABLE} — skip water contact for 3 days after rain`,
      label: 'Overflow data unavailable',
    });
  }

  // 5. Post-rain swim hold — only where people get in the water (a hike-only
  //    trail has no "swim hold"); the chips deny, the card caps at caution,
  //    the same split as cold water below.
  if (immersion && postRainSwimStatus(metro.precip48hIn) === 'caution') {
    c.push({
      status: 'caution', source: 'water-quality',
      reason: `${(metro.precip48hIn ?? 0).toFixed(1)}" recent rain — 72 h swim hold`, label: 'Recent rain',
    });
  }

  // 6. Cold water — only where people get in the water; capped at caution.
  const coldReason = immersion ? coldWaterCardReason(input.water) : null;
  if (coldReason) {
    c.push({ status: 'caution', source: 'cold-water', reason: coldReason, label: 'Cold water' });
  }

  // 7. Near-river exposure (winter/cold/frost)
  const exposure = locationExposureClass(locationSlug, activitySlugs);
  const copy = coldCopy(input.coldKind);
  switch (input.cold ?? 'none') {
    case 'severe':
      c.push({ status: 'danger', source: 'winter', reason: copy.severeCard, label: copy.severeLabel });
      break;
    case 'icy':
      c.push(exposure === 'paved'
        ? { status: 'caution', source: 'exposure', reason: copy.icyPaved, label: copy.icyLabel }
        : { status: 'danger', source: 'exposure', reason: copy.icyCard, label: copy.icyLabel });
      break;
    case 'frost':
      if (exposure === 'river-edge') {
        c.push({ status: 'caution', source: 'exposure', reason: 'Frost — rocks and edges slick until they warm up', label: 'Frost' });
      } else if (exposure === 'trail') {
        c.push({ status: 'caution', source: 'exposure', reason: 'Frosty start — slick spots early', label: 'Frost' });
      }
      break;
    default:
      break;
  }

  const win = combineVerdicts(c, LOCATION_ORDER);
  let status = win.status;
  let reason = win.reason;
  let label = win.label ?? DEFAULT_LABEL[status];

  // ── Restricted operational status: escalate to caution, prepend note ────
  if (operationalStatus?.kind === 'restricted') {
    if (status === 'safe') status = 'caution';
    const scope = operationalStatus.affects ? `${operationalStatus.affects} restricted` : 'Restricted access';
    reason = `${scope}; ${reason}`;
    if (status === 'caution') label = 'Restricted access';
  }

  return { status, reason, label };
}

// ─── River condition summary (sub-goal 37) ───────────────────────────────────

export type RiverBand = 'low' | 'normal' | 'elevated' | 'high' | 'flood' | 'unavailable';

export interface RiverConditionSummary {
  band:        RiverBand;
  /** 2–5 word qualitative headline, e.g. "Calm & Normal". */
  headline:    string;
  /** e.g. "0.4 ft above seasonal median" or null when no percentile data */
  deltaLabel:  string | null;
  status:      SafetyStatus;
  /** ≤18-word plain-language translation of conditions. */
  translation: string;
}

/** Discharge (CFS) context — uses seasonal discharge percentiles when available. */
interface DischargeNormal {
  p25: number;
  p50: number;
  p75: number;
  unit: 'cfs';
}

/** Full input for riverConditionSummary. */
export interface RiverConditionInput {
  /** Westham gage height; null = unavailable → the 'unavailable' band, never "low". */
  currentGageFt:           number | null;
  /** Discharge percentile data for the current day-of-year. May be null. */
  dischargeNormal:         DischargeNormal | null;
  /** Current discharge (CFS) for comparing to percentiles. */
  currentDischargeCfs:     number | null;
  rapidsClass:             RapidsClassValue;
  activeAdvisorySeverity:  'low' | 'medium' | 'high' | 'extreme' | null;
  /** Age bucket for child-friendly variant. */
  ageBucket?:              string | null;
  /**
   * Water band. The child copy talks about wading ("great for wading"), which
   * is wrong in cold water — cold bands swap in season-correct copy.
   */
  waterBand?:              WaterBand | null;
}

type BandConfig = {
  name:        string;
  maxGageFt:   number | null;
  label:       string;
  statusClass: string;
};

function getBand(gageFt: number): { band: RiverBand; config: BandConfig } {
  for (const b of thresholds.riverState.bands as BandConfig[]) {
    if (b.maxGageFt === null || gageFt <= b.maxGageFt) {
      return { band: b.name as RiverBand, config: b };
    }
  }
  const last = thresholds.riverState.bands[thresholds.riverState.bands.length - 1] as BandConfig;
  return { band: 'flood', config: last };
}

const TRANSLATIONS: Record<RiverBand, { adult: string; child: string }> = {
  unavailable: {
    adult: "The Westham gauge isn't reporting — check the current yourself before getting in.",
    child: "The river gauge isn't reporting — check the current yourself before anyone gets in.",
  },
  low: {
    adult: 'River is low and slow — rocks exposed at Belle Isle, calm rapids.',
    child: 'River is low and gentle — great for wading, lots of rocks to explore.',
  },
  normal: {
    adult: 'River is running normal for the season — typical conditions across access points.',
    child: 'River is running normally — good conditions for families at most spots.',
  },
  elevated: {
    adult: 'River is running above seasonal average — faster current, some shoreline rocks underwater.',
    child: 'River is a bit higher than usual — stay close to shore, stronger currents.',
  },
  high: {
    adult: 'River is high and moving fast — many rocks submerged, rapids more challenging.',
    child: 'River is high and fast — wade only in very calm, shallow areas with an adult.',
  },
  flood: {
    adult: 'River is at or above flood stage — keep clear of the riverbanks.',
    child: 'River is flooding — stay away from the water entirely.',
  },
};

/** Child copy when the water is cold — no wading suggestions. */
const COLD_CHILD_TRANSLATIONS: Record<'cool' | 'cold', Partial<Record<RiverBand, string>>> = {
  cool: {
    low:      "River is low and gentle — the water's cold, so keep any wading brief.",
    normal:   "River is running normally — the water's cold, so keep any wading brief.",
    elevated: "River is a bit higher than usual and the water's cold — stay back from the edge.",
    high:     "River is high and fast, and the water's cold — stay back from the edge.",
  },
  cold: {
    low:      "River is low and calm — the water's too cold for wading, so stay on dry land.",
    normal:   "River is running normally — the water's too cold for play, but the trails are good.",
    elevated: "River is a bit higher than usual and the water's too cold — stay back from the edge.",
    high:     "River is high and fast, and the water's too cold — stay away from the edge.",
  },
};

const CHILD_BUCKETS = new Set(['0-2', '3-5', '6-9']);

function isChildBucket(ageBucket: string | null | undefined): boolean {
  return Boolean(ageBucket && CHILD_BUCKETS.has(ageBucket));
}

/**
 * Deterministic river condition summary combining band, status, and a
 * plain-language translation sentence. Pure function — no I/O.
 */
export function riverConditionSummary(input: RiverConditionInput): RiverConditionSummary {
  // No reading: say so. A missing gage used to arrive here as 0 ft and read
  // "Low & Slow — great for wading" next to a "No reading" label.
  if (input.currentGageFt === null) {
    const tpl = TRANSLATIONS.unavailable;
    return {
      band:        'unavailable',
      headline:    'River level unavailable',
      deltaLabel:  null,
      status:      'caution',
      translation: isChildBucket(input.ageBucket) ? tpl.child : tpl.adult,
    };
  }
  const { band, config } = getBand(input.currentGageFt);

  // Status from band config
  const status: SafetyStatus =
    config.statusClass === 'danger'
      ? 'danger'
      : config.statusClass === 'caution'
        ? 'caution'
        : 'safe';

  // Override to danger if active high/extreme advisory
  const finalStatus: SafetyStatus =
    input.activeAdvisorySeverity === 'high' || input.activeAdvisorySeverity === 'extreme'
      ? 'danger'
      : status;

  // Delta label from discharge percentiles
  let deltaLabel: string | null = null;
  if (
    input.dischargeNormal &&
    input.currentDischargeCfs !== null
  ) {
    const { p50 } = input.dischargeNormal;
    const diff = input.currentDischargeCfs - p50;
    const absDiff = Math.abs(diff);
    if (absDiff < p50 * 0.05) {
      deltaLabel = 'near seasonal median flow';
    } else {
      const k = absDiff >= 1000
        ? `${(absDiff / 1000).toFixed(1)}k`
        : `${Math.round(absDiff).toLocaleString()}`;
      deltaLabel =
        diff > 0
          ? `${k} cfs above seasonal median`
          : `${k} cfs below seasonal median`;
    }
  }

  // Translation
  const useChild = isChildBucket(input.ageBucket);
  const tpl = TRANSLATIONS[band];
  const coldKey =
    input.waterBand === 'cool' ? 'cool'
    : input.waterBand === 'cold' || input.waterBand === 'frigid' ? 'cold'
    : null;
  const translation = useChild
    ? (coldKey ? COLD_CHILD_TRANSLATIONS[coldKey][band] : undefined) ?? tpl.child
    : tpl.adult;

  return {
    band,
    headline:   config.label,
    deltaLabel,
    status:     finalStatus,
    translation,
  };
}

// ─── Richmond Conditions — sub-goal 87 ────────────────────────────────────────
//
// Functions powering the Richmond Conditions section above the homepage's
// river panel. All deterministic; AI consumes none of these — it narrates
// alongside via the `richmond_microcopy` field (sub-goal 89).
//
// Reads scoring/band config from `thresholds.json` → `richmondConditions`.

import { type HeatStressZone } from '@/lib/utils/wet-bulb';

const RC = thresholds.richmondConditions;

// ── Swim Today ────────────────────────────────────────────────────────────────

export type SwimStatus = 'recommended' | 'wade' | 'avoid';

/**
 * The metro-wide context (Westham gage, latest water temp or season band,
 * CSO, bacteria, storm and cold gates) at the family's youngest age.
 */
export type SwimTodayInput = NonRiverwideInput;

export interface SwimTodayResult {
  status: SwimStatus;
  /** Single-line reason surfaced under the badge. */
  primaryReason: string;
  /** Additional reasons revealed on tap / tooltip. Always includes primaryReason. */
  contributingReasons: string[];
}

/**
 * The swim tile, DERIVED from the same swim and wade verdicts as the
 * activity chips — so the tile can never say "Recommended" while the swim
 * chip says no (the 2026-11-03 bug: 60°F water, tile "Wade only — comfortable
 * for wading", chip "safe").
 *
 *   swim safe                → recommended
 *   swim not safe, wade OK   → wade   (wade safe or caution)
 *   wade denied too          → avoid
 *
 * The primary reason is always the one that blocked swimming (highest
 * precedence at the swim verdict's status); "avoid" lists every deny reason.
 */
export function swimToday(input: SwimTodayInput): SwimTodayResult {
  const g = input.gageFt;
  const swimC: AC[] = [
    ...swimGageContributions(g),
    ...contextContributions('swimming', input),
  ];
  const wadeC: AC[] = [
    ...nonRiverwideGageContributions('wade', g),
    ...contextContributions('wade', input),
  ];
  const swim = combineVerdicts(swimC, ACTIVITY_ORDER);
  const wade = combineVerdicts(wadeC, ACTIVITY_ORDER);

  if (swim.status === 'safe') {
    const reason = input.water.source === 'reading' && input.water.tempF !== null
      ? `Water ${formatWaterTempF(input.water.tempF)} — comfortable for swimming`
      : swim.reason;
    return { status: 'recommended', primaryReason: reason, contributingReasons: [reason] };
  }

  if (wade.status !== 'deny') {
    const reasons = [...reasonsAt(swimC, swim.status)];
    if (wade.reason && !reasons.includes(wade.reason)) reasons.push(wade.reason);
    return { status: 'wade', primaryReason: reasons[0], contributingReasons: reasons };
  }

  const primary = swim.status === 'deny' ? swim.reason : wade.reason;
  const others = reasonsAt([...swimC, ...wadeC], 'deny').filter((r) => r !== primary);
  return { status: 'avoid', primaryReason: primary, contributingReasons: [primary, ...others] };
}

// ── Happiness Index ───────────────────────────────────────────────────────────

export type HappinessBand = 'excellent' | 'good' | 'fair' | 'poor' | 'avoid';

export interface HappinessIndexInput {
  waterTempF:    number | null;
  /**
   * Resolved water band. Used only when waterTempF is null and the band came
   * from the month default — USGS often drops winter water temp, and "no
   * reading" must not read as "ideal water" in January.
   */
  waterBand?:    WaterBand | null;
  /** Feels-like °F. Null when there's no air temperature at all (no penalty). */
  apparentTempF: number | null;
  wetBulbF:      number;
  /** Max precipitation probability in the next 4 hours, 0–100. */
  precip4hChance: number;
  uv:            number;
  /**
   * Worst NON-winter advisory severity. Winter / cold / frost alerts are
   * scored through `coldTier` instead, so they aren't counted twice.
   */
  advisorySeverity: 'none' | 'low' | 'moderate' | 'high' | 'extreme';
  closuresAtTopLocations: number;
  /** Near-river cold exposure tier (coldExposureStatus). */
  coldTier?:     ColdTier;
}

export interface HappinessIndexResult {
  score: number;
  band: HappinessBand;
  bandLabel: string;
}

/**
 * Compute holistic happiness score (0–100) for "is this a nice day to be at
 * the river overall?" Starts at 100 and subtracts penalties.
 *
 * Penalty table (each capped, see code for the cap values):
 *   water temp out of [72, 84]°F   : -2 per °F off, cap -25
 *     (no reading: month-default band → coldSeason.happiness.seasonWaterPenalty)
 *   apparent temp out of [68, 82]°F: -2 per °F off, cap -20
 *   cold feels-like (≤32/≤20/≤10°F): -15 / -25 / -40 on top (largest applies)
 *   wet bulb zone                  : 0 / -10 / -25 / -40 / -60
 *   precip 4h chance               : -0.3 per pct, cap -30
 *   UV                             : 0 (<8), -10 (8-9), -15 (≥10)
 *   advisory severity              : 0 / -5 / -15 / -30 / -45
 *   cold exposure tier             : frost -10, icy -30, severe -60
 *   closures at top locations      : -3 per, cap -15
 *
 * The capped apparent-temp deviation alone can't move a freezing day below
 * "fair" — the cold penalties are what take a 20°F day to "poor" and a
 * single-digit wind chill to "avoid".
 */
export function happinessIndex(input: HappinessIndexInput): HappinessIndexResult {
  const cfg = RC.happinessIndex;
  const cold = COLD_SEASON.happiness;
  let score = 100;

  // Water temp deviation from the ideal band
  if (input.waterTempF !== null) {
    const wOff =
      input.waterTempF < cfg.ideal_water_min_f
        ? cfg.ideal_water_min_f - input.waterTempF
        : input.waterTempF > cfg.ideal_water_max_f
          ? input.waterTempF - cfg.ideal_water_max_f
          : 0;
    score -= Math.min(25, wOff * 2);
  } else if (input.waterBand && input.waterBand !== 'warm') {
    score -= cold.seasonWaterPenalty[input.waterBand];
  }

  // Apparent temp deviation + cold-side penalty
  if (input.apparentTempF !== null) {
    const aOff =
      input.apparentTempF < cfg.ideal_apparent_min_f
        ? cfg.ideal_apparent_min_f - input.apparentTempF
        : input.apparentTempF > cfg.ideal_apparent_max_f
          ? input.apparentTempF - cfg.ideal_apparent_max_f
          : 0;
    score -= Math.min(20, aOff * 2);
    score -= coldApparentPenalty(input.apparentTempF);
  }

  // Wet bulb zone — map via heatStressZone thresholds (same as wet-bulb.ts)
  const zone: HeatStressZone =
    input.wetBulbF >= 90 ? 'avoid'
    : input.wetBulbF >= 88 ? 'danger'
    : input.wetBulbF >= 85 ? 'extreme'
    : input.wetBulbF >= 80 ? 'caution'
    : 'normal';
  score -= { normal: 0, caution: 10, extreme: 25, danger: 40, avoid: 60 }[zone];

  // Precipitation
  score -= Math.min(30, input.precip4hChance * 0.3);

  // UV (only at high values; mild UV doesn't move the needle)
  if      (input.uv >= 10) score -= 15;
  else if (input.uv >=  8) score -= 10;

  // Advisories
  score -= { none: 0, low: 5, moderate: 15, high: 30, extreme: 45 }[input.advisorySeverity];

  // Cold exposure tier (frost / icy / severe)
  const tier = input.coldTier ?? 'none';
  if (tier === 'frost' || tier === 'icy' || tier === 'severe') score -= cold.tierPenalty[tier];

  // Closures
  score -= Math.min(15, input.closuresAtTopLocations * 3);

  // Clamp + map to band
  score = Math.max(0, Math.min(100, Math.round(score)));
  const band = cfg.bands.find((b) => score >= b.min_score) ?? cfg.bands[cfg.bands.length - 1];

  return {
    score,
    band:      band.name as HappinessBand,
    bandLabel: band.label,
  };
}

/**
 * Worst advisory severity for the happiness penalty, excluding winter / cold /
 * frost alerts (scored via the cold tier) — a Freeze Warning is CAP "Severe"
 * and would otherwise cost 30 points on top of its tier penalty.
 */
export function happinessAdvisorySeverity(
  advisories: SevereWeatherAdvisoryInput[],
): HappinessIndexInput['advisorySeverity'] {
  const order = ['extreme', 'high', 'moderate', 'low'] as const;
  const counted = advisories.filter((a) => {
    const fam = classifyAlert(a).family;
    return fam !== 'winter' && fam !== 'cold' && fam !== 'frost';
  });
  return order.find((s) => counted.some((a) => a.severity === s)) ?? 'none';
}

// ── Headline (deterministic, paired with AI microcopy) ────────────────────────

// ── Severe weather (NWS watches / warnings) ─────────────────────────────────

export type SevereWeatherTier = 'none' | 'heat' | 'watch' | 'warning';

export interface SevereWeatherAdvisoryInput {
  kind: string;
  severity: string;
  headline: string;
}

export interface SevereWeatherResult {
  tier: SevereWeatherTier;
  /** Headlines of the alerts that drove the tier (warnings first). */
  headlines: string[];
  /** Family-facing single line for the banner. Empty when tier === 'none'. */
  message: string;
}

/**
 * Heat-type NWS alerts (Extreme/Excessive Heat Warning/Watch, Heat Advisory).
 * Not storm weather: the hazard is heat illness, and a hot day is when people
 * head TO the river. Classified by event name, so a Moderate Heat Advisory
 * counts too (21 were missed in summer 2026 when this keyed on severity).
 */
export function isHeatAlert(headline: string): boolean {
  return classifyAlert({ kind: 'general', severity: 'moderate', headline }).family === 'heat';
}

/**
 * Deterministic storm/flood/heat gate from active NWS alerts. Like every
 * other verdict here, the AI never decides this — it narrates around it.
 *
 *   'warning' — a storm/flood *warning* product or any extreme-severity one.
 *   'watch'   — storm/flood watch or flood advisory.
 *   'heat'    — heat alerts only.
 *
 * Winter, cold and frost alerts are NOT storm weather — they go through
 * coldExposureStatus (so a Freeze Warning never says "seek shelter" or
 * talks about lightning). Classification is by event name (lib/safety/alerts).
 */
export function severeWeatherStatus(
  advisories: SevereWeatherAdvisoryInput[],
): SevereWeatherResult {
  const warnings: string[] = [];
  const watches: string[] = [];
  const heat: string[] = [];

  for (const a of advisories) {
    const cls = classifyAlert(a);
    if (cls.family === 'heat') {
      heat.push(a.headline);
      continue;
    }
    if (cls.family !== 'storm' && cls.family !== 'flood') continue;
    const isWarning = cls.level === 'warning' || a.severity === 'extreme';
    (isWarning ? warnings : watches).push(a.headline);
  }

  if (warnings.length > 0) {
    return {
      tier: 'warning',
      headlines: [...warnings, ...watches],
      message: 'Severe weather warning in effect — seek shelter, stay off the river.',
    };
  }
  if (watches.length > 0) {
    return {
      tier: 'watch',
      headlines: watches,
      message:
        'Severe weather watch in effect — conditions can turn dangerous fast. Not a good day for the river.',
    };
  }
  if (heat.length > 0) {
    return {
      tier: 'heat',
      headlines: heat,
      message:
        'Extreme heat today — hydrate, take shade breaks, and watch for heat illness. Water activities follow the normal water-quality guidance below.',
    };
  }
  return { tier: 'none', headlines: [], message: '' };
}

export interface ColdExposureResult {
  tier:      ColdTier;
  /** What drove the tier: winter (snow/ice), cold (wind chill), or frost. */
  kind:      'winter' | 'cold' | 'frost' | null;
  /**
   * Headlines of the alerts behind the tier, most severe first. When the
   * forecast (not an alert) set the tier, its forecast line leads.
   */
  headlines: string[];
  /** Family-facing single line for the banner. Empty when tier === 'none'. */
  message:   string;
  /** Forecast line for the day ("Forecast low 27°F · high 48°F …"), '' without a day summary. */
  detail?:   string;
}

const COLD_TIER_RANK: Record<ColdTier, number> = {
  none: 0, chilly: 1, watch: 2, frost: 3, icy: 4, severe: 5,
};

/**
 * Near-river winter/cold gate: the worse of the NWS winter / cold / frost
 * alerts covering the day and the day's forecast (lib/safety/weather-days:
 * overnight low, midday feels-like, snow, freezing rain).
 *
 *   severe — Winter Storm / Ice Storm / Blizzard / Snow Squall / Extreme
 *            Cold Warning: stay home, every location.
 *   icy    — Winter Weather / Cold Weather / Freezing Fog Advisory: stay away
 *            from the river area (paved walks only, with care).
 *   frost  — Freeze / Frost alerts: rocks and decks slick until they warm up.
 *   watch  — Winter Storm / Extreme Cold Watch: banner only.
 */
export function coldExposureStatus(
  advisories: SevereWeatherAdvisoryInput[],
  day?: WeatherDaySummary | null,
): ColdExposureResult {
  const fromAlerts = coldExposureFromAlerts(advisories);
  const signal = coldSignalForDay(day ?? null);
  if (!signal) return fromAlerts;
  // An alert at the same tier wins (official wording); the forecast line
  // rides along as detail.
  if (COLD_TIER_RANK[signal.tier] <= COLD_TIER_RANK[fromAlerts.tier]) {
    return { ...fromAlerts, detail: signal.detail };
  }
  return {
    tier:      signal.tier,
    kind:      signal.kind,
    headlines: [...(signal.detail ? [signal.detail] : []), ...fromAlerts.headlines],
    message:   signal.message,
    detail:    signal.detail,
  };
}

/**
 * Tier from NWS winter / cold / frost alerts alone (Phase 1). Phase 2 adds
 * the day's forecast in coldExposureStatus — NWS issues no alert for an
 * ordinary hard frost or a below-freezing day.
 */
function coldExposureFromAlerts(advisories: SevereWeatherAdvisoryInput[]): ColdExposureResult {
  const severe: { headline: string; kind: 'winter' | 'cold' }[] = [];
  const icy: { headline: string; kind: 'winter' | 'cold' }[] = [];
  const frost: string[] = [];
  const watch: string[] = [];

  for (const a of advisories) {
    const cls = classifyAlert(a);
    if (cls.family === 'winter' || cls.family === 'cold') {
      if (cls.level === 'warning') severe.push({ headline: a.headline, kind: cls.family });
      else if (cls.level === 'watch') watch.push(a.headline);
      else icy.push({ headline: a.headline, kind: cls.family });
    } else if (cls.family === 'frost') {
      frost.push(a.headline);
    }
  }

  if (severe.length > 0) {
    const kind = severe.some((x) => x.kind === 'winter') ? 'winter' : 'cold';
    return {
      tier: 'severe',
      kind,
      headlines: [...severe.map((x) => x.headline), ...icy.map((x) => x.headline), ...frost, ...watch],
      message: kind === 'winter'
        ? 'Winter storm warning — trails, rocks and riverbanks will be icy. Stay home and away from the river today.'
        : 'Dangerous cold — stay home and away from the river today.',
    };
  }
  if (icy.length > 0) {
    const kind = icy.some((x) => x.kind === 'winter') ? 'winter' : 'cold';
    return {
      tier: 'icy',
      kind,
      headlines: [...icy.map((x) => x.headline), ...frost, ...watch],
      message: kind === 'winter'
        ? "Snow or ice today — stay off rocks, riverbanks and the water's edge. Paved paths only, with care."
        : "Bitterly cold today — limit time outside and stay away from rocks and the water's edge.",
    };
  }
  if (frost.length > 0) {
    return {
      tier: 'frost',
      kind: 'frost',
      headlines: [...frost, ...watch],
      message:
        "Freezing temperatures — rocks, bridges and boardwalks stay slick until they warm up. Keep off rocks at the water's edge.",
    };
  }
  if (watch.length > 0) {
    return {
      tier: 'watch',
      kind: null,
      headlines: watch,
      message: 'Winter weather watch — conditions could turn icy. Check before you head out.',
    };
  }
  return { tier: 'none', kind: null, headlines: [], message: '' };
}

/**
 * Every headline the Richmond Conditions section can show. One constant so
 * the AI system prompt can list them verbatim (it's told never to contradict
 * the headline) and tests can assert on the vocabulary.
 */
export const HEADLINES = {
  stormWarning:       'Severe weather — seek shelter now',
  winterStorm:        'Winter storm — stay home today',
  dangerousCold:      'Dangerous cold — stay home today',
  stormWatch:         'Severe weather watch — skip the river',
  icy:                'Icy today — stay away from the river',
  bitterColdAlert:    'Bitter cold — keep away from the water',
  avoid:              'Stay home today',
  heatAlert:          'Heat alert — water and shade today',
  hotPoor:            'Hot day — pack water, find shade',
  frost:              'Frosty start — stay off slick rocks',
  bitterAir:          'Bitter cold — keep visits short',
  freezingAir:        'Cold day — bundle up, keep it short',
  poor:               'Tough conditions today',
  chillyAir:          'Chilly day — dress warm, stay dry',
  fairHeat:           'OK day — pack water',
  fair:               'Fair day to be out',
  goodColdWater:      "Good day for the trails — water's cold",
  goodWade:           'Decent day — good for wading',
  goodAvoid:          'Decent day, but swimming not recommended',
  good:               'Solid day for the river',
  excellentHeat:      'Good day — pack water, take shade breaks',
  excellentColdWater: "Great day for the trails — water's cold",
  excellentWade:      'Great day — good for wading',
  excellentAvoid:     'Great day, but swimming not recommended',
  excellent:          'Great day to head out',
  fallback:           'Check conditions before heading out',
} as const;

export type HeadlineKey = keyof typeof HEADLINES;

export interface HeadlineColdContext {
  /** Near-river cold exposure (coldExposureStatus). */
  cold?:      { tier: ColdTier; kind?: ColdExposureResult['kind'] };
  /** Resolved water band — anything below warm drops the wading/swim framing. */
  waterBand?: WaterBand | null;
  /** Feels-like zone (coldAirZone). */
  airZone?:   ColdAirZone;
}

/**
 * Returns a 3–7 word headline for the section, keyed into HEADLINES.
 *
 * Precedence (worst first):
 *   storm warning → winter stay-home → storm watch → icy stay-away →
 *   happiness "avoid" → heat → frost → cold air → band × swim × water.
 *
 * Editorial principles (per user review 2026-06-02, extended 2026-11-03):
 *   1. No directional language ("water still warming"). State conditions,
 *      not trajectory.
 *   2. Heat warnings always include "water" + "shade" guidance.
 *   3. Swim status surfaced when meaningful — but never "good for wading"
 *      or "Solid day for the river" when the water is below 70°F: cold
 *      water days point families at the trails instead.
 *   4. Winter alerts never use storm / "seek shelter" wording.
 *
 * Why pair this with AI microcopy: the headline is the LCP-eligible
 * deterministic text (paints from initial HTML); the AI sentence below
 * adds situational context that varies day to day.
 */
export function headlineKeyForRichmondConditions(
  band: HappinessBand,
  swim: SwimStatus,
  heatZone: HeatStressZone,
  severeWeather: SevereWeatherTier = 'none',
  ctx: HeadlineColdContext = {},
): HeadlineKey {
  const coldTier = ctx.cold?.tier ?? 'none';
  const coldKind = ctx.cold?.kind ?? null;
  const air = ctx.airZone ?? 'none';
  const coldWater = ctx.waterBand != null && ctx.waterBand !== 'warm';

  // ── Physical-safety overrides ───────────────────────────────────────────
  if (severeWeather === 'warning') return 'stormWarning';
  if (coldTier === 'severe')       return coldKind === 'cold' ? 'dangerousCold' : 'winterStorm';
  if (severeWeather === 'watch')   return 'stormWatch';
  if (coldTier === 'icy')          return coldKind === 'cold' ? 'bitterColdAlert' : 'icy';

  // ── Highest-severity gates ──────────────────────────────────────────────
  if (band === 'avoid')                                  return 'avoid';
  if (heatZone === 'avoid' || heatZone === 'danger')     return 'heatAlert';
  if (band === 'poor' && heatZone === 'extreme')         return 'hotPoor';
  if (coldTier === 'frost')                              return 'frost';
  if (air === 'bitter' || air === 'dangerous')           return 'bitterAir';
  if (air === 'freezing')                                return 'freezingAir';
  if (band === 'poor')                                   return 'poor';
  if (air === 'chilly')                                  return 'chillyAir';

  // ── Fair band ───────────────────────────────────────────────────────────
  if (band === 'fair' && heatZone === 'caution')         return 'fairHeat';
  if (band === 'fair')                                   return 'fair';

  // ── Good band (modulated by swim status) ────────────────────────────────
  if (band === 'good' && coldWater)                      return 'goodColdWater';
  if (band === 'good' && swim === 'wade')                return 'goodWade';
  if (band === 'good' && swim === 'avoid')               return 'goodAvoid';
  if (band === 'good')                                   return 'good'; // swim recommended

  // ── Excellent band (heat caution still gets water+shade) ────────────────
  if (band === 'excellent' && swim === 'recommended' && heatZone === 'caution') return 'excellentHeat';
  if (band === 'excellent' && coldWater)                 return 'excellentColdWater';
  if (band === 'excellent' && swim === 'wade')           return 'excellentWade';
  if (band === 'excellent' && swim === 'avoid')          return 'excellentAvoid';
  if (band === 'excellent')                              return 'excellent';

  return 'fallback'; // unreachable
}

export function headlineForRichmondConditions(
  band: HappinessBand,
  swim: SwimStatus,
  heatZone: HeatStressZone,
  severeWeather: SevereWeatherTier = 'none',
  ctx: HeadlineColdContext = {},
): string {
  return HEADLINES[headlineKeyForRichmondConditions(band, swim, heatZone, severeWeather, ctx)];
}

// ── Next Hours Outlook ────────────────────────────────────────────────────────

export interface HourlyForecast {
  /** Period start time, ISO string. Used only for relative ordering. */
  startTimeIso:    string;
  /** Ambient air temperature in °F. */
  ambientF:        number;
  /** Apparent temperature in °F (caller pre-computes via apparentTemperatureF). */
  apparentF:       number;
  /** Precipitation probability, 0–100. */
  precipChancePct: number;
  /** NWS-style short forecast string e.g. "Mostly Sunny", "Showers Likely". */
  shortForecast:   string;
}

export type SkyCover = 'clear' | 'partly' | 'mostly cloudy' | 'overcast';
export type Trend    = 'rising' | 'falling' | 'steady';

export interface NextHoursOutlook {
  precipitationChance:  number;
  precipitationSummary: string;
  skyCover:             SkyCover;
  temperatureTrend:     Trend;
  apparentTempTrend:    Trend;
  series: Array<{
    hourIso:         string;
    ambientF:        number;
    apparentF:       number;
    precipChancePct: number;
  }>;
}

/**
 * Derives the next-N-hours outlook from an NWS-style hourly forecast.
 * Caller is responsible for slicing/aligning the input array to "from now"
 * — we just take the first N entries.
 *
 * shortForecast strings drive both the precipitation summary (when rain is
 * implied) and the sky cover bucket. The matching is intentionally loose to
 * absorb NWS phrasing variants ("Showers Likely" vs "Chance Showers" etc.).
 */
export function nextHoursOutlook(
  hourly: HourlyForecast[],
  hours: number = 4,
): NextHoursOutlook {
  const window = hourly.slice(0, hours);

  if (window.length === 0) {
    return {
      precipitationChance:  0,
      precipitationSummary: 'No data',
      skyCover:             'partly',
      temperatureTrend:     'steady',
      apparentTempTrend:    'steady',
      series:               [],
    };
  }

  const precipitationChance = Math.max(...window.map((p) => p.precipChancePct));

  // Sky cover bucket — vote across the window via keyword presence.
  // First match wins per priority: overcast > mostly cloudy > partly > clear.
  const forecastBlob = window.map((p) => p.shortForecast.toLowerCase()).join(' ');
  const skyCover: SkyCover =
      forecastBlob.includes('overcast')                                 ? 'overcast'
    : forecastBlob.includes('cloudy') || forecastBlob.includes('mostly')? 'mostly cloudy'
    : forecastBlob.includes('partly') || forecastBlob.includes('few')   ? 'partly'
    : 'clear';

  // Precipitation summary — derive from the worst forecast term in the
  // window. Priority: thunder > freezing rain/drizzle (glaze ice) > sleet /
  // wintry mix > snow > heavy rain > rain. Snow is checked before "heavy" so
  // "Heavy Snow" never reads as "Heavy rain", and freezing rain before rain
  // so it never reads as plain "Rain likely".
  const likely = precipitationChance >= 60;
  const precipitationSummary = (() => {
    if (forecastBlob.includes('thunder')) return 'Thunderstorms possible';
    if (forecastBlob.includes('freezing rain') || forecastBlob.includes('freezing drizzle')) {
      return 'Freezing rain — icy surfaces';
    }
    if (
      forecastBlob.includes('sleet') || forecastBlob.includes('wintry mix')
      || forecastBlob.includes('ice pellets') || forecastBlob.includes('rain and snow')
    ) {
      return likely ? 'Wintry mix likely' : 'Wintry mix possible';
    }
    if (forecastBlob.includes('blizzard')) return 'Blizzard conditions';
    if (forecastBlob.includes('snow')) {
      if (forecastBlob.includes('heavy snow')) return 'Heavy snow';
      return likely ? 'Snow likely' : 'Snow possible';
    }
    if (forecastBlob.includes('flurries')) return 'Flurries possible';
    if (forecastBlob.includes('heavy'))   return 'Heavy rain';
    if (forecastBlob.includes('rain') || forecastBlob.includes('showers') || forecastBlob.includes('drizzle')) {
      return likely ? 'Rain likely' : 'Showers possible';
    }
    if (precipitationChance >= 30) return 'Chance of precipitation';
    return 'No rain expected';
  })();

  const trend = (start: number, end: number): Trend => {
    const delta = end - start;
    if (delta >=  2) return 'rising';
    if (delta <= -2) return 'falling';
    return 'steady';
  };

  const temperatureTrend  = trend(window[0].ambientF,  window[window.length - 1].ambientF);
  const apparentTempTrend = trend(window[0].apparentF, window[window.length - 1].apparentF);

  return {
    precipitationChance,
    precipitationSummary,
    skyCover,
    temperatureTrend,
    apparentTempTrend,
    series: window.map((p) => ({
      hourIso:         p.startTimeIso,
      ambientF:        p.ambientF,
      apparentF:       p.apparentF,
      precipChancePct: p.precipChancePct,
    })),
  };
}
