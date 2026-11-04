/**
 * Per-call message blocks shared by the location (Schema A) and metro
 * (Schema B) prompts: the winter/cold gate and the water band. Kept in one
 * place so the two prompts can't word the same safety fact differently.
 */

import type { ColdTier } from '@/lib/safety/rules';
import { bandLabel, type WaterBand } from '@/lib/safety/cold-season';

const COLD_DIRECTIVE: Partial<Record<ColdTier, string>> = {
  severe:
    'Lead with "stay home today". Recommend no outing and no best-bet locations.',
  icy:
    "Tell people to stay away from rocks, riverbanks, unpaved trails and the water's edge today. Paved walks only, with care.",
  frost:
    "Rocks, bridge decks and boardwalks stay slick until they warm up — keep off rocks at the water's edge, especially early.",
  watch:
    'Mention it briefly: conditions could turn icy — check before heading out.',
};

/** "--- WINTER / COLD ---" block, or nothing when there's no winter gate. */
export function coldGateLines(
  cold: { tier: ColdTier; message: string; detail?: string } | undefined,
): string[] {
  if (!cold) return [];
  const directive = COLD_DIRECTIVE[cold.tier];
  if (!directive) {
    // 'chilly' (midday feels ≤ 45°F): no gate, but the forecast shapes prep.
    return cold.tier === 'chilly' && cold.detail
      ? [`Day forecast: ${cold.detail} — chilly; suggest warm layers (no cotton).`, '']
      : [];
  }
  return [
    `--- WINTER / COLD (deterministic safety gate, tier: ${cold.tier}) ---`,
    cold.message,
    ...(cold.detail ? [`Day forecast: ${cold.detail}`] : []),
    'DIRECTIVE: Winter / cold / freeze conditions — NOT storm weather. Never mention lightning, ' +
      `thunderstorms, flash flooding or "seek shelter". ${directive}`,
    '',
  ];
}

/**
 * "Water band:" line when the water is below 70°F (reading or month default).
 * In forecast mode it's the only water-temperature statement allowed — band
 * words, never a number.
 */
export function waterBandLines(
  water: { band: WaterBand | null; source: 'reading' | 'season' | 'none' } | undefined,
  isForecast: boolean,
): string[] {
  if (!water || water.band === null || water.band === 'warm') return [];
  const label = bandLabel(water.band);
  const basis = water.source === 'reading'
    ? (isForecast ? 'latest reading carried forward' : 'measured')
    : 'no reading — typical for this month';
  return [
    `Water band: ${water.band} (${basis}) — describe the water as "${label}"` +
      (isForecast ? '; band words only, never a number.' : '.') +
      ' The cold-water table applies; the deterministic statuses already reflect it.',
  ];
}
