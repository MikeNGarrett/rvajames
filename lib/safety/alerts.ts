/**
 * One classifier for every advisory-reading code path.
 *
 * NWS events all arrive as advisories kind 'general' (only floods have their
 * own kinds), and CAP severity doesn't separate hazard types: a Freeze
 * Warning and a Severe Thunderstorm Warning are both "Severe", while a Heat
 * Advisory is "Moderate". Every consumer that read raw severity drifted:
 * Freeze/Winter Storm alerts got storm "seek shelter / lightning" copy, and
 * 21 Heat Advisories in summer 2026 never reached the heat tier. So the
 * family is decided by the EVENT NAME, and consumers branch on the family.
 *
 * NWS renamed its cold alerts in Oct 2024 (Wind Chill Advisory → Cold Weather
 * Advisory; Wind Chill Watch/Warning → Extreme Cold Watch/Warning; Hard
 * Freeze folded into Freeze Watch/Warning). Legacy names still classify.
 */

export type AlertFamily =
  | 'storm' | 'flood' | 'heat' | 'winter' | 'cold' | 'frost'
  | 'water-quality' | 'cso' | 'other';
export type AlertLevel = 'warning' | 'watch' | 'advisory' | 'statement';

export interface AlertInput {
  kind: string;
  severity: string;
  headline: string;
}

export interface AlertClass {
  family: AlertFamily;
  level:  AlertLevel;
}

const FLOOD_LEVEL: Record<string, AlertLevel> = {
  flood_warning:  'warning',
  flood_watch:    'watch',
  flood_advisory: 'advisory',
};

const HEAT_RE   = /\b(?:extreme heat|excessive heat|heat advisory)\b/;
const FROST_RE  = /\b(?:frost advisory|freeze warning|freeze watch|hard freeze)\b/;
const COLD_RE   = /\b(?:extreme cold|wind chill|cold weather advisory)\b/;
const WINTER_RE =
  /\b(?:winter storm|winter weather|ice storm|blizzard|snow squall|lake effect snow|heavy snow|freezing fog|freezing rain|freezing spray)\b/;
const STORM_RE  =
  /\b(?:thunderstorm|tornado|hurricane|tropical storm|storm surge|extreme wind|high wind|dust storm)\b/;

function levelOf(headline: string): AlertLevel {
  if (/\bwarning\b/.test(headline)) return 'warning';
  if (/\bwatch\b/.test(headline)) return 'watch';
  if (/\badvisory\b/.test(headline)) return 'advisory';
  return 'statement';
}

export function classifyAlert(a: AlertInput): AlertClass {
  if (a.kind === 'cso_overflow') return { family: 'cso', level: 'advisory' };
  if (a.kind === 'water_quality') return { family: 'water-quality', level: 'advisory' };
  if (a.kind in FLOOD_LEVEL) return { family: 'flood', level: FLOOD_LEVEL[a.kind] };

  const h = a.headline.toLowerCase();
  const level = levelOf(h);
  if (HEAT_RE.test(h))   return { family: 'heat', level };
  if (FROST_RE.test(h))  return { family: 'frost', level };
  if (COLD_RE.test(h))   return { family: 'cold', level };
  if (WINTER_RE.test(h)) return { family: 'winter', level };
  if (STORM_RE.test(h))  return { family: 'storm', level };

  // Unknown general alert at Severe/Extreme: keep the conservative storm
  // fallback (pre-classifier behavior) so a novel dangerous event still gates.
  if (a.kind === 'general' && (a.severity === 'high' || a.severity === 'extreme')) {
    return { family: 'storm', level: a.severity === 'extreme' ? 'warning' : level };
  }
  return { family: 'other', level };
}

/**
 * Whether an advisory applies to a given location. NWS alerts carry empty
 * location_ids (metro-wide); JRA water-quality advisories carry the stations'
 * locations and must not bleed onto every card.
 */
export function advisoryAppliesTo(
  a: { location_ids?: string[] | null },
  locationId: string | null | undefined,
): boolean {
  const ids = a.location_ids ?? [];
  if (ids.length === 0) return true;
  return locationId != null && ids.includes(locationId);
}
