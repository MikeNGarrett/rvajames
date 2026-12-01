import { describe, it, expect } from 'vitest';
import {
  gageHeightStatus,
  postRainSwimStatus,
  csoAdvisoryStatus,
  bacterialStatus,
  combinedLocationStatus,
  coldExposureStatus,
  locationExposureClass,
  nonRiverwideActivityVerdict,
  type ColdTier,
  type OperationalStatusOverride,
  RIVER_LEVEL_UNAVAILABLE,
  CSO_STATUS_UNAVAILABLE,
  type NonRiverwideInput,
  HEADLINES,
  happinessAdvisorySeverity,
  rapidsClass,
  riverWideActivityStatuses,
  riverConditionSummary,
  type RiverConditionInput,
  swimToday,
  happinessIndex,
  headlineForRichmondConditions,
  severeWeatherStatus,
  nextHoursOutlook,
  type HourlyForecast,
} from './rules';
import { resolveWater } from './cold-season';
import type { WeatherDaySummary } from './weather-days';
import type { UpstreamCsoSignal } from './upstream-cso';

const SUMMER = '2026-07-15';
const water = (t: number | null, date = SUMMER) => resolveWater(t, date);

// ─── gageHeightStatus ─────────────────────────────────────────────────────────

describe('gageHeightStatus', () => {
  it('returns safe at normal gage (≤ 4.0 ft)', () => {
    expect(gageHeightStatus(2.5)).toBe('safe');
    expect(gageHeightStatus(3.69)).toBe('safe');
    expect(gageHeightStatus(4.0)).toBe('safe');
  });

  it('returns caution in elevated range (4.1–5.5 ft)', () => {
    expect(gageHeightStatus(4.1)).toBe('caution');
    expect(gageHeightStatus(5.0)).toBe('caution');
    expect(gageHeightStatus(5.5)).toBe('caution');
  });

  it('returns danger above high threshold (> 8.0 ft)', () => {
    expect(gageHeightStatus(8.1)).toBe('danger');
    expect(gageHeightStatus(12.0)).toBe('danger');
    expect(gageHeightStatus(25.0)).toBe('danger');
  });

  it('returns caution for elevated range (5.6–8.0 ft)', () => {
    expect(gageHeightStatus(6.0)).toBe('caution');
    expect(gageHeightStatus(7.5)).toBe('caution');
    expect(gageHeightStatus(8.0)).toBe('caution');
  });

  it('returns unknown for null gage', () => {
    expect(gageHeightStatus(null)).toBe('unknown');
  });
});

// ─── postRainSwimStatus ───────────────────────────────────────────────────────

describe('postRainSwimStatus', () => {
  it('returns safe with no rain', () => {
    expect(postRainSwimStatus(0)).toBe('safe');
    expect(postRainSwimStatus(0.1)).toBe('safe');
    expect(postRainSwimStatus(null)).toBe('safe');
  });

  it('returns caution at exactly the trigger threshold (0.5 in)', () => {
    expect(postRainSwimStatus(0.5)).toBe('caution');
  });

  it('returns caution above the trigger threshold', () => {
    expect(postRainSwimStatus(0.6)).toBe('caution');
    expect(postRainSwimStatus(1.5)).toBe('caution');
    expect(postRainSwimStatus(3.0)).toBe('caution');
  });
});

// ─── csoAdvisoryStatus ────────────────────────────────────────────────────────

describe('csoAdvisoryStatus', () => {
  it('returns safe with no advisories', () => {
    expect(csoAdvisoryStatus([])).toBe('safe');
  });

  it('returns safe with non-CSO advisories', () => {
    expect(
      csoAdvisoryStatus([{ kind: 'flood_watch' }, { kind: 'water_quality' }]),
    ).toBe('safe');
  });

  it('returns danger with an active CSO advisory', () => {
    expect(csoAdvisoryStatus([{ kind: 'cso_overflow' }])).toBe('danger');
  });

  it('returns danger with CSO among other advisories', () => {
    expect(
      csoAdvisoryStatus([{ kind: 'flood_watch' }, { kind: 'cso_overflow' }]),
    ).toBe('danger');
  });
});

// ─── bacterialStatus ─────────────────────────────────────────────────────────

describe('bacterialStatus', () => {
  it('returns safe below 235 CFU', () => {
    expect(bacterialStatus(0)).toBe('safe');
    expect(bacterialStatus(100)).toBe('safe');
    expect(bacterialStatus(234)).toBe('safe');
  });

  it('returns caution at the Virginia DEQ threshold (235 CFU)', () => {
    expect(bacterialStatus(235)).toBe('caution');
    expect(bacterialStatus(500)).toBe('caution');
    expect(bacterialStatus(999)).toBe('caution');
  });

  it('returns danger above 1000 CFU', () => {
    expect(bacterialStatus(1000)).toBe('danger');
    expect(bacterialStatus(5000)).toBe('danger');
  });

  it('returns unknown for null', () => {
    expect(bacterialStatus(null)).toBe('unknown');
  });
});

// ─── rapidsClass ──────────────────────────────────────────────────────────────

describe('rapidsClass', () => {
  // Band 1: ≤ 4.0 → I-II
  it('returns I-II at low-normal gage (2.5 ft)', () => {
    expect(rapidsClass(2.5)).toMatchObject({ class: 'I-II', label: 'Beginner friendly' });
  });
  it('returns I-II at exactly 4.0 ft (boundary)', () => {
    expect(rapidsClass(4.0).class).toBe('I-II');
  });
  it('returns II-III just above 4.0 ft (4.1)', () => {
    expect(rapidsClass(4.1).class).toBe('II-III');
  });

  // Band 2: 4.1–5.5 → II-III
  it('returns II-III at 5.0 ft (mid-elevated)', () => {
    expect(rapidsClass(5.0)).toMatchObject({ class: 'II-III', label: 'Intermediate' });
  });
  it('returns II-III at exactly 5.5 ft (boundary)', () => {
    expect(rapidsClass(5.5).class).toBe('II-III');
  });
  it('returns III-IV just above 5.5 ft (5.6)', () => {
    expect(rapidsClass(5.6).class).toBe('III-IV');
  });

  // Band 3: 5.6–8.0 → III-IV
  it('returns III-IV at 7.0 ft', () => {
    expect(rapidsClass(7.0)).toMatchObject({ class: 'III-IV', label: 'Experienced' });
  });
  it('returns III-IV at exactly 8.0 ft (boundary)', () => {
    expect(rapidsClass(8.0).class).toBe('III-IV');
  });
  it('returns IV-V just above 8.0 ft (8.1)', () => {
    expect(rapidsClass(8.1).class).toBe('IV-V');
  });

  // Band 4: > 8.0 → IV-V
  it('returns IV-V at 12 ft (flood stage)', () => {
    expect(rapidsClass(12.0)).toMatchObject({ class: 'IV-V', label: 'Expert only / avoid' });
  });
  it('returns IV-V at extreme flood (25 ft)', () => {
    expect(rapidsClass(25.0).class).toBe('IV-V');
  });
});

// ─── riverWideActivityStatuses ────────────────────────────────────────────────

const baseInput = {
  water: water(74),
  ageBucket: 'none' as const,
  rain48hIn: 0,
  activeCSOAdvisory: false,
  severeWeather: 'none' as const,
  cold: 'none' as ColdTier,
};
const rwFind = (r: ReturnType<typeof riverWideActivityStatuses>, slug: string) => r.find((v) => v.slug === slug);

describe('riverWideActivityStatuses', () => {
  it('returns exactly 4 entries in canonical order', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.1 });
    expect(result).toHaveLength(4);
    expect(result.map((r) => r.slug)).toEqual([
      'swimming', 'rock-hopping', 'kayaking-whitewater', 'hiking',
    ]);
  });

  // ── Swimming ──
  it('swimming: safe at normal gage with warm water', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.5 });
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('safe');
  });
  // ── Cold water (NCCWS bands × age) ──
  it('swimming: very cold water (55°F) denies swimming for every age', () => {
    for (const ageBucket of ['0-2', '6-9', '14+', 'none'] as const) {
      const r = riverWideActivityStatuses({ ...baseInput, ageBucket, upriverGageFt: 3.5, water: water(55) });
      expect(rwFind(r, 'swimming')?.status).toBe('deny');
    }
  });
  it('Nov 3 regression: 60.3°F at 6-9 → swim deny + kayak caution; adults-only → swim caution', () => {
    const nov3 = water(60.3, '2026-11-03');
    const kids = riverWideActivityStatuses({ ...baseInput, ageBucket: '6-9', upriverGageFt: 3.45, water: nov3 });
    expect(rwFind(kids, 'swimming')?.status).toBe('deny');
    expect(rwFind(kids, 'swimming')?.baseReason).toMatch(/too cold for kids to swim/);
    expect(rwFind(kids, 'kayaking-whitewater')?.status).toBe('caution');
    expect(rwFind(kids, 'kayaking-whitewater')?.baseReason).toMatch(/dress for immersion/);
    const adults = riverWideActivityStatuses({ ...baseInput, ageBucket: 'none', upriverGageFt: 3.45, water: nov3 });
    expect(rwFind(adults, 'swimming')?.status).toBe('caution');
    expect(rwFind(adults, 'hiking')?.status).toBe('safe');
  });
  it('no water reading in January falls back to frigid — no swimming, no rock-hopping', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, water: water(null, '2027-01-12') });
    expect(rwFind(r, 'swimming')?.status).toBe('deny');
    expect(rwFind(r, 'rock-hopping')?.status).toBe('deny');
    expect(rwFind(r, 'swimming')?.baseReason).not.toMatch(/°F/);
  });
  it('a gage caution can never shadow a cold-water deny', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 5.0, water: water(55) });
    expect(rwFind(r, 'swimming')?.status).toBe('deny');
    expect(rwFind(r, 'swimming')?.baseReason).toMatch(/55°F/);
  });
  it('storm warning + frigid water: the storm explains the deny', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, water: water(42), severeWeather: 'warning' });
    expect(rwFind(r, 'swimming')?.baseReason).toMatch(/severe weather warning/i);
  });
  it('CSO + cold water: the sewer overflow explains the deny', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, water: water(55), activeCSOAdvisory: true });
    expect(rwFind(r, 'swimming')?.baseReason).toMatch(/sewer overflow upstream/i);
  });
  it('off-season untested water caps warm-water swimming at caution', () => {
    const r = riverWideActivityStatuses({
      ...baseInput, upriverGageFt: 3.0, water: water(75, '2026-09-15'), waterQualityUntested: true,
    });
    expect(rwFind(r, 'swimming')?.status).toBe('caution');
    expect(rwFind(r, 'swimming')?.baseReason).toMatch(/no bacteria testing until memorial day/i);
  });

  // ── Near-river exposure ──
  it('frost: rock-hopping denied, hiking caution, swimming unaffected by the frost itself', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, cold: 'frost' });
    expect(rwFind(r, 'rock-hopping')?.status).toBe('deny');
    expect(rwFind(r, 'hiking')?.status).toBe('caution');
    expect(rwFind(r, 'swimming')?.status).toBe('safe');
  });
  it('icy: stay away from the river area — hiking denied at river-edge, caution on paved walks', () => {
    const edge = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, cold: 'icy' });
    expect(rwFind(edge, 'hiking')?.status).toBe('deny');
    expect(rwFind(edge, 'hiking')?.baseReason).toMatch(/stay away from the river area/i);
    const paved = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, cold: 'icy', exposureClass: 'paved' });
    expect(rwFind(paved, 'hiking')?.status).toBe('caution');
  });
  it('severe winter: everything denied with stay-home copy, never storm/lightning copy', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, cold: 'severe' });
    for (const v of r) {
      expect(v.status).toBe('deny');
      expect(v.baseReason).toMatch(/winter warning/i);
      expect(v.baseReason).not.toMatch(/lightning|severe weather/i);
    }
  });
  it('a winter watch changes no verdict (banner only)', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, cold: 'watch' });
    expect(r.every((v) => v.status === 'safe')).toBe(true);
  });
  it('swimming: caution at elevated gage (4.1–5.5 ft)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 5.0 });
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('caution');
  });
  it('swimming: deny above 5.5 ft', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 6.0 });
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('deny');
  });
  it('swimming: deny on active CSO advisory', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, activeCSOAdvisory: true });
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('deny');
  });
  it('swimming: deny after rain 0.5+ in 48h', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0, rain48hIn: 0.6 });
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('deny');
  });

  // ── Rock-hopping ──
  it('rock-hopping: safe at low gage (≤ 3.5 ft)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.0 });
    expect(result.find((r) => r.slug === 'rock-hopping')?.status).toBe('safe');
  });
  it('rock-hopping: caution between 3.5 and 4.5 ft', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 4.0 });
    expect(result.find((r) => r.slug === 'rock-hopping')?.status).toBe('caution');
  });
  it('rock-hopping: deny at 4.5 ft (rocks submerged)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 4.5 });
    expect(result.find((r) => r.slug === 'rock-hopping')?.status).toBe('deny');
  });

  // ── Kayaking ──
  it('kayaking: caution when gage < 3.0 ft (low flow)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 2.0 });
    expect(result.find((r) => r.slug === 'kayaking-whitewater')?.status).toBe('caution');
  });
  it('kayaking: safe at normal flow (3.0–5.5 ft)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 4.0 });
    expect(result.find((r) => r.slug === 'kayaking-whitewater')?.status).toBe('safe');
  });
  it('kayaking: caution at Class III range (5.6–8.0 ft)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 6.0 });
    expect(result.find((r) => r.slug === 'kayaking-whitewater')?.status).toBe('caution');
  });
  it('kayaking: deny above 8.0 ft', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 9.0 });
    expect(result.find((r) => r.slug === 'kayaking-whitewater')?.status).toBe('deny');
  });

  // ── Hiking ──
  it('hiking: safe at normal gage', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.5 });
    expect(result.find((r) => r.slug === 'hiking')?.status).toBe('safe');
  });
  it('hiking: caution under a heat alert (water activities untouched)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.5, severeWeather: 'heat' });
    expect(result.find((r) => r.slug === 'hiking')?.status).toBe('caution');
    expect(result.find((r) => r.slug === 'hiking')?.baseReason).toMatch(/heat/i);
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('safe');
    expect(result.find((r) => r.slug === 'kayaking-whitewater')?.status).toBe('safe');
  });

  // ── Severe-weather overlay ──
  it('storm warning: all four activities deny, chips can never contradict the banner', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3.5, severeWeather: 'warning' });
    for (const v of result) {
      expect(v.status).toBe('deny');
      expect(v.baseReason).toMatch(/severe weather/i);
    }
  });
  it('storm watch: safe statuses escalate to caution, existing denies keep their reason', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 6.0, severeWeather: 'watch' });
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('deny'); // gage deny preserved
    expect(result.find((r) => r.slug === 'hiking')?.status).toBe('caution'); // was safe → watch caution
  });
  it('hiking: deny above flood threshold (> 11 ft)', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 12.0 });
    expect(result.find((r) => r.slug === 'hiking')?.status).toBe('deny');
  });

  // ── Canonical smoke test ──
  it('gage 6.0: swimming deny, rock-hopping deny, kayaking caution, hiking safe', () => {
    const result = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 6.0 });
    expect(result.find((r) => r.slug === 'swimming')?.status).toBe('deny');
    expect(result.find((r) => r.slug === 'rock-hopping')?.status).toBe('deny');
    expect(result.find((r) => r.slug === 'kayaking-whitewater')?.status).toBe('caution');
    expect(result.find((r) => r.slug === 'hiking')?.status).toBe('safe');
  });
});

// ─── combinedLocationStatus ───────────────────────────────────────────────────

// Adapter for the pre-context-object call shape the original tests use.
const legacy = (
  metro: { gageFt: number | null; precip48hIn?: number | null },
  advisories: Array<{ kind: string; severity: string; headline: string }>,
  locationSlug: string,
  operationalStatus?: OperationalStatusOverride | null,
  upstreamCso?: UpstreamCsoSignal | null,
  tags?: string[],
) => combinedLocationStatus({
  metro, advisories, locationSlug, operationalStatus, upstreamCso,
  activitySlugs: tags?.includes('swimming') ? ['swim', 'hike'] : ['hike'],
  water: water(74),
});

describe('combinedLocationStatus', () => {
  const noAdvisories: never[] = [];

  it('returns safe at normal gage with no advisories', () => {
    const result = legacy({ gageFt: 3.5 }, noAdvisories, 'belle-isle');
    expect(result.status).toBe('safe');
    expect(result.reason).toMatch(/normal range/i);
  });

  it('returns caution at elevated gage', () => {
    const result = legacy({ gageFt: 5.0 }, noAdvisories, 'pony-pasture');
    expect(result.status).toBe('caution');
  });

  it('returns danger at high gage', () => {
    const result = legacy({ gageFt: 9.0 }, noAdvisories, 'texas-beach');
    expect(result.status).toBe('danger');
  });

  it('still escalates Browns Island to danger at extreme high water via the global gage thresholds', () => {
    // Brown's Island's per-location `flood_close_ft: 10.0` threshold was
    // removed in 2026-06-02 after deep-research found no primary source for
    // it and confirmed the Potterfield Bridge (20 ft deck above the river)
    // remained open at the 2019 16 ft moderate-flood crest. At extreme high
    // water the global gage-band logic still escalates correctly — verify
    // that 12 ft (above the gage.high_max_ft 8.0 ft threshold) lands on
    // danger via the standard gage reason, not the synthesized location-
    // specific "closes this location" reason that no longer applies.
    const result = legacy({ gageFt: 12.0 }, noAdvisories, 'browns-island');
    expect(result.status).toBe('danger');
    expect(result.reason).toMatch(/above 8 ft high threshold/i);
  });

  it('closes Pony Pasture above 14 ft Westham (user-provided operational threshold)', () => {
    // Per thresholds.json — user-provided 2026-06-03. Below 14 ft we still
    // expect gage-band logic to apply normally.
    expect(
      legacy({ gageFt: 14.5 }, noAdvisories, 'pony-pasture').status,
    ).toBe('danger');
    expect(
      legacy({ gageFt: 14.5 }, noAdvisories, 'pony-pasture').reason,
    ).toMatch(/14 ft closes this location/i);
    // Just below the threshold: should NOT trigger the flood_close branch.
    // 13 ft is above the global high_max_ft 8 ft so still danger, but with
    // the global gage reason rather than the location-specific closure reason.
    const justBelow = legacy({ gageFt: 13.5 }, noAdvisories, 'pony-pasture');
    expect(justBelow.reason).not.toMatch(/closes this location/i);
  });

  it('closes Shiplock Trail above 16 ft Westham (user-provided operational threshold)', () => {
    // Per thresholds.json — user-provided 2026-06-03. Shiplock sits outside
    // the Westham FIM model coverage; 16 ft is the practical Canal Walk
    // access cutoff from local knowledge.
    expect(
      legacy({ gageFt: 16.5 }, noAdvisories, 'shiplock-trail').status,
    ).toBe('danger');
    expect(
      legacy({ gageFt: 16.5 }, noAdvisories, 'shiplock-trail').reason,
    ).toMatch(/16 ft closes this location/i);
    // 15.5 ft is above the gage.very_high_max_ft 10.0 so global danger,
    // but should not synthesize the location-specific closure reason yet.
    const justBelow = legacy({ gageFt: 15.5 }, noAdvisories, 'shiplock-trail');
    expect(justBelow.reason).not.toMatch(/closes this location/i);
  });

  it('closes Tredegar Rope Swing above 5 ft Westham (informal-site safety lever, migration 0017)', () => {
    // The rope swing has a 4-incident drowning record. Per user decision
    // 2026-06-05 the location is published but flood_close_ft = 5 ft —
    // the same threshold at which JRPS requires PFDs across the river.
    // Above 5 ft, the location escalates to danger; the activity card
    // becomes inactionable. This is the safety lever for an informal
    // site with no lifeguards.
    expect(
      legacy({ gageFt: 5.5 }, noAdvisories, 'tredegar-rope-swing').status,
    ).toBe('danger');
    expect(
      legacy({ gageFt: 5.5 }, noAdvisories, 'tredegar-rope-swing').reason,
    ).toMatch(/5 ft closes this location/i);
    // Just below: should still be caution (gauge above elevated threshold
    // 5.5 ft? — 4.5 ft is below elevated; 4.0 is normal-max). At 4.5 it
    // crosses the global elevated band to caution, but should NOT trigger
    // the close-this-location reason.
    const justBelow = legacy({ gageFt: 4.5 }, noAdvisories, 'tredegar-rope-swing');
    expect(justBelow.reason).not.toMatch(/closes this location/i);
  });

  it('closes Dock Street Park above 12 ft Westham (outside-floodwall conservative flag)', () => {
    expect(
      legacy({ gageFt: 12.5 }, noAdvisories, 'dock-street-park').reason,
    ).toMatch(/12 ft closes this location/i);
  });

  it('closes Chapel Island above 12 ft Westham (outside-floodwall conservative flag)', () => {
    expect(
      legacy({ gageFt: 12.5 }, noAdvisories, 'chapel-island').reason,
    ).toMatch(/12 ft closes this location/i);
  });

  it('a metro CSO advisory alone does NOT flag a location — only an upstream overflow does', () => {
    // CSO is per-location now (it flows downstream); the metro-wide CsoBanner
    // carries the blanket warning. With no upstream overflow, gage governs.
    const result = legacy(
      { gageFt: 2.5 },
      [{ kind: 'cso_overflow', severity: 'high', headline: 'CSO active' }],
      'belle-isle',
      null,
      { count: 0, mostRecentAt: null, outfalls: [], statusUnavailable: false },
      ['swimming'],
    );
    expect(result.status).toBe('safe');
  });

  it('flood warning → danger; flood watch → caution (tier-driven, matches the chips)', () => {
    expect(legacy(
      { gageFt: 3.0 },
      [{ kind: 'flood_warning', severity: 'high', headline: 'Flash Flood Warning' }],
      'pony-pasture',
    ).status).toBe('danger');
    const watch = legacy(
      { gageFt: 3.0 },
      [{ kind: 'flood_watch', severity: 'high', headline: 'Flood watch in effect' }],
      'pony-pasture',
    );
    expect(watch.status).toBe('caution');
    expect(watch.reason).toBe('Flood watch in effect');
  });

  it('a Severe Thunderstorm WATCH is caution, not red (chips say caution too)', () => {
    expect(legacy(
      { gageFt: 3.0 },
      [{ kind: 'general', severity: 'high', headline: 'Severe Thunderstorm Watch issued' }],
      'belle-isle',
    ).status).toBe('caution');
  });

  it('a Freeze Warning never makes a card danger or storm-labelled', () => {
    const r = legacy(
      { gageFt: 3.0 },
      [{ kind: 'general', severity: 'high', headline: 'Freeze Warning issued Oct 28 at 2:10PM EDT' }],
      'belle-isle',
    );
    expect(r.status).toBe('safe');
    expect(r.label).not.toMatch(/severe/i);
  });

  it('a heat alert does NOT turn location cards red (heat is not a river hazard)', () => {
    // Live incident 2026-07-02: an Extreme Heat Warning (general/high) painted
    // every card danger with storm framing. Heat surfaces via the metro banner
    // + hiking caution instead.
    const result = legacy(
      { gageFt: 3.0 },
      [{ kind: 'general', severity: 'high', headline: 'Extreme Heat Warning issued July 2 until July 3 8:00PM EDT' }],
      'pony-pasture',
    );
    expect(result.status).toBe('safe');
  });

  it('returns caution after significant rainfall at a swim spot', () => {
    const result = legacy(
      { gageFt: 3.0, precip48hIn: 0.8 },
      noAdvisories,
      'texas-beach',
      null, null, ['swimming'],
    );
    expect(result.status).toBe('caution');
    expect(result.label).toBe('Recent rain');
    expect(result.reason).toMatch(/0\.8" recent rain/);
  });

  it('a hike-only location has no swim hold after rain (#51)', () => {
    const result = legacy(
      { gageFt: 3.0, precip48hIn: 0.8 },
      noAdvisories,
      'belle-isle',
    );
    expect(result.status).toBe('safe');
  });

  // ── Operational status overrides (sub-goal 43) ─────────────────────────────

  it('closed kind → status=closed, overrides good weather', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'belle-isle',
      { kind: 'closed', reason: 'Bridge washed out', affects: null },
    );
    expect(result.status).toBe('closed');
    expect(result.label).toBe('Access closed');
    expect(result.reason).toContain('Bridge washed out');
  });

  it('closed_indefinite kind → status=closed, includes affects scope', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'texas-beach',
      { kind: 'closed_indefinite', reason: 'RVA.gov advisory 2026-05-22', affects: 'Pedestrian bridge' },
    );
    expect(result.status).toBe('closed');
    expect(result.reason).toContain('Pedestrian bridge');
    expect(result.reason).toContain('RVA.gov advisory 2026-05-22');
  });

  it('closed kind → overrides danger weather status', () => {
    const result = legacy(
      { gageFt: 9.5 },   // above flood_close threshold for most locations
      noAdvisories,
      'belle-isle',
      { kind: 'closed', reason: 'Maintenance closure', affects: null },
    );
    expect(result.status).toBe('closed');
  });

  it('restricted kind → caution or worse, reason includes restriction note', () => {
    const result = legacy(
      { gageFt: 3.5 },   // normal conditions
      noAdvisories,
      'pony-pasture',
      { kind: 'restricted', reason: 'Trail section closed', affects: 'South trail' },
    );
    expect(result.status).toBe('caution');
    expect(result.reason).toContain('South trail');
    expect(result.reason).toContain('restricted');
  });

  it('restricted kind with danger weather → still danger', () => {
    const result = legacy(
      { gageFt: 9.5 },
      noAdvisories,
      'pony-pasture',
      { kind: 'restricted', reason: 'Partial closure', affects: null },
    );
    expect(result.status).toBe('danger');
  });

  it('open kind → no override, passes through weather status', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'belle-isle',
      { kind: 'open', reason: 'All clear', affects: null },
    );
    expect(result.status).toBe('safe');
  });

  it('expired/null operationalStatus → no override', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'belle-isle',
      null,
    );
    expect(result.status).toBe('safe');
  });

  // ── Upstream CSO override (sub-goal 83) ───────────────────────────────────

  const csoSignal = {
    count: 2,
    mostRecentAt: '2026-05-28T10:00:00Z',
    outfalls: [
      { name: 'Manchester CSO', csoOccurredAt: '2026-05-28T10:00:00Z', hoursAgo: 2 },
    ],
    statusUnavailable: false,
  };

  it('swimming location + upstreamCso.count > 0 → danger (no swimming)', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'pony-pasture',
      null,
      csoSignal,
      ['swimming', 'tubing'],
    );
    expect(result.status).toBe('danger');
    expect(result.reason).toMatch(/sewer overflow upstream — no swimming/i);
  });

  it('swimming location + upstreamCso null → no override (safe)', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'pony-pasture',
      null,
      null,
      ['swimming'],
    );
    expect(result.status).toBe('safe');
  });

  it('non-swimming location (trail) + upstreamCso.count > 0 → caution (avoid water contact)', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'northbank-trail',
      null,
      csoSignal,
      ['hiking', 'trail'],
    );
    expect(result.status).toBe('caution');
    expect(result.reason).toMatch(/avoid water contact/i);
  });

  it('closed location + upstreamCso.count > 0 → still closed (closures win)', () => {
    const result = legacy(
      { gageFt: 3.5 },
      noAdvisories,
      'pony-pasture',
      { kind: 'closed', reason: 'Park closure', affects: null },
      csoSignal,
      ['swimming'],
    );
    expect(result.status).toBe('closed');
  });

  it('swimming location with danger gage + upstreamCso.count > 0 → still danger (CSO cannot downgrade)', () => {
    const result = legacy(
      { gageFt: 9.5 },
      noAdvisories,
      'pony-pasture',
      null,
      csoSignal,
      ['swimming'],
    );
    expect(result.status).toBe('danger');
  });
});

// ─── riverConditionSummary (sub-goal 37) ─────────────────────────────────────

const baseRiverInput: RiverConditionInput = {
  currentGageFt:          3.69,
  dischargeNormal:        { p25: 2800, p50: 5500, p75: 9800, unit: 'cfs' },
  currentDischargeCfs:    5200,
  rapidsClass:            'I-II',
  activeAdvisorySeverity: null,
  ageBucket:              null,
};

describe('riverConditionSummary', () => {
  // ── Band detection ──────────────────────────────────────────────────────────

  it('gage 2.0 → band low', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 2.0 });
    expect(r.band).toBe('low');
    expect(r.headline).toBe('Low & Slow');
    expect(r.status).toBe('safe');
  });

  it('gage 2.5 → band low (boundary)', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 2.5 });
    expect(r.band).toBe('low');
  });

  it('gage 2.6 → band normal (just above low threshold)', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 2.6 });
    expect(r.band).toBe('normal');
  });

  it('gage 3.69 → band normal', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 3.69 });
    expect(r.band).toBe('normal');
    expect(r.headline).toBe('Calm & Normal');
    expect(r.status).toBe('safe');
  });

  it('gage 4.0 → band normal (boundary)', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 4.0 });
    expect(r.band).toBe('normal');
  });

  it('gage 4.1 → band elevated', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 4.1 });
    expect(r.band).toBe('elevated');
    expect(r.status).toBe('caution');
  });

  it('gage 5.5 → band elevated (boundary)', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 5.5 });
    expect(r.band).toBe('elevated');
  });

  it('gage 5.6 → band high', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 5.6 });
    expect(r.band).toBe('high');
    expect(r.status).toBe('caution');
  });

  it('gage 8.0 → band high (boundary)', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 8.0 });
    expect(r.band).toBe('high');
  });

  it('gage 8.1 → band flood', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 8.1 });
    expect(r.band).toBe('flood');
    expect(r.status).toBe('danger');
  });

  it('gage 25.0 → band flood (extreme)', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 25 });
    expect(r.band).toBe('flood');
    expect(r.status).toBe('danger');
  });

  // ── Delta label ─────────────────────────────────────────────────────────────

  it('discharge near median → deltaLabel "near seasonal median flow"', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentDischargeCfs: 5500, // exactly p50
    });
    expect(r.deltaLabel).toBe('near seasonal median flow');
  });

  it('discharge above median → deltaLabel shows above', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentDischargeCfs: 8000, // 2,500 above p50=5500
    });
    expect(r.deltaLabel).toMatch(/above seasonal median/);
  });

  it('discharge below median → deltaLabel shows below', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentDischargeCfs: 3000, // 2,500 below p50=5500
    });
    expect(r.deltaLabel).toMatch(/below seasonal median/);
  });

  it('no discharge data → deltaLabel is null', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      dischargeNormal:     null,
      currentDischargeCfs: null,
    });
    expect(r.deltaLabel).toBeNull();
  });

  it('discharge present but currentDischargeCfs null → deltaLabel is null', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentDischargeCfs: null,
    });
    expect(r.deltaLabel).toBeNull();
  });

  // ── Advisory override ────────────────────────────────────────────────────────

  it('high-severity advisory elevates status to danger regardless of band', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentGageFt:          3.5,
      activeAdvisorySeverity: 'high',
    });
    expect(r.band).toBe('normal');     // band stays normal
    expect(r.status).toBe('danger');   // but status is overridden
  });

  it('extreme advisory elevates status to danger', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentGageFt:          2.0,
      activeAdvisorySeverity: 'extreme',
    });
    expect(r.status).toBe('danger');
  });

  it('low advisory does not override status', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentGageFt:          3.5,
      activeAdvisorySeverity: 'low',
    });
    expect(r.status).toBe('safe');
  });

  // ── Child-friendly translations ──────────────────────────────────────────────

  it('ageBucket 0-2 produces child-friendly translation', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentGageFt: 3.5,
      ageBucket:     '0-2',
    });
    expect(r.translation).toMatch(/famil|gentle|wading/i);
  });

  it('ageBucket 6-9 produces child-friendly translation', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentGageFt: 6.0,
      ageBucket:     '6-9',
    });
    expect(r.translation).toMatch(/adult|shore/i);
  });

  it('ageBucket adult produces adult translation', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentGageFt: 3.5,
      ageBucket:     '18+',
    });
    expect(r.translation).toMatch(/access points|rapids|season/i);
  });

  it('null ageBucket produces adult translation', () => {
    const r = riverConditionSummary({
      ...baseRiverInput,
      currentGageFt: 3.5,
      ageBucket:     null,
    });
    expect(r.translation).toMatch(/access points|rapids|season/i);
  });

  // ── Translation content ──────────────────────────────────────────────────────

  it('flood translation warns to keep clear', () => {
    const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: 10.0 });
    expect(r.translation).toMatch(/flood/i);
  });

  it('returns a translation string of ≤18 words for every band', () => {
    const gages: [number, string][] = [
      [2.0, 'low'], [3.5, 'normal'], [5.0, 'elevated'],
      [7.0, 'high'], [9.0, 'flood'],
    ];
    for (const [gage] of gages) {
      const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: gage });
      const wordCount = r.translation.split(/\s+/).length;
      expect(wordCount, `band ${r.band} translation too long (${wordCount} words)`).toBeLessThanOrEqual(18);
    }
  });
});

// ─── Richmond Conditions — sub-goal 87 ───────────────────────────────────────


describe('swimToday (derived from the swim + wade verdicts)', () => {
  const tile = (over: Partial<NonRiverwideInput> = {}): NonRiverwideInput => ({
    gageFt:            3.0,
    water:             water(75),
    ageBucket:         '6-9',
    rain48hIn:         0,
    activeCSOAdvisory: false,
    severeWeather:     'none',
    cold:              'none',
    ...over,
  });

  it('returns recommended when water is warm and nothing else blocks it', () => {
    const r = swimToday(tile());
    expect(r.status).toBe('recommended');
    expect(r.primaryReason).toContain('75°F');
  });

  it('Nov 3 regression: 60.3°F water at ages 6–9 → wade only, never "comfortable"', () => {
    const r = swimToday(tile({ water: water(60.3, '2026-11-03') }));
    expect(r.status).toBe('wade');
    expect(r.primaryReason).toMatch(/too cold for kids to swim/);
    expect(r.contributingReasons.join(' ')).not.toMatch(/comfortable/i);
    // The wade note says how to wade in cold water.
    expect(r.contributingReasons.join(' ')).toMatch(/brief/);
  });

  it('agrees with the swim chip at every age (60.3°F, Nov 3)', () => {
    for (const ageBucket of ['0-2', '3-5', '6-9', '10-13', '14+', 'none'] as const) {
      const ctx = tile({ water: water(60.3, '2026-11-03'), ageBucket });
      const chip = rwFind(riverWideActivityStatuses({ ...ctx, upriverGageFt: 3.0 }), 'swimming')!;
      const r = swimToday(ctx);
      // The tile is "recommended" exactly when the swim chip is safe.
      expect(r.status === 'recommended', ageBucket).toBe(chip.status === 'safe');
      expect(chip.status, ageBucket).not.toBe('safe');
    }
  });

  it('cool water for teens/adults: swim caution → wade only, with the cold-shock reason first', () => {
    const r = swimToday(tile({ water: water(65), ageBucket: '14+' }));
    expect(r.status).toBe('wade');
    expect(r.primaryReason).toMatch(/cold-shock/);
  });

  it('frigid water (42°F) → avoid: wading is denied too', () => {
    const r = swimToday(tile({ water: water(42, '2027-01-10') }));
    expect(r.status).toBe('avoid');
    expect(r.primaryReason).toContain('42°F');
  });

  it('January with no reading uses the season band (frigid) → avoid', () => {
    const r = swimToday(tile({ water: water(null, '2027-01-10') }));
    expect(r.status).toBe('avoid');
    expect(r.primaryReason).toMatch(/this time of year/);
  });

  it('summer with no reading falls through to the gage verdict (no invented cold)', () => {
    const r = swimToday(tile({ water: water(null) }));
    expect(r.status).toBe('recommended');
    expect(r.primaryReason).toMatch(/normal range/);
  });

  it('returns avoid for an active bacterial advisory regardless of temp', () => {
    const r = swimToday(tile({ water: water(80), bacterialAdvisoryActive: true }));
    expect(r.status).toBe('avoid');
    expect(r.primaryReason.toLowerCase()).toContain('bacterial');
  });

  it('returns avoid for a CSO window regardless of temp', () => {
    const r = swimToday(tile({ water: water(80), activeCSOAdvisory: true }));
    expect(r.status).toBe('avoid');
    expect(r.primaryReason.toLowerCase()).toContain('sewer');
  });

  it('returns avoid when the gage is above the swim-deny threshold', () => {
    const r = swimToday(tile({ water: water(80), gageFt: 9.5 }));
    expect(r.status).toBe('avoid');
    expect(r.primaryReason).toContain('9.5');
  });

  it('elevated gage (swim caution) → wade only, matching the chip', () => {
    const r = swimToday(tile({ water: water(78), gageFt: 4.8 }));
    expect(r.status).toBe('wade');
    expect(r.primaryReason).toMatch(/elevated/);
  });

  it('cool water + untested (adults, November): the cold-shock reason leads', () => {
    const r = swimToday(tile({ water: water(65, '2026-11-03'), ageBucket: 'none', waterQualityUntested: true }));
    expect(r.status).toBe('wade');
    expect(r.primaryReason).toMatch(/cold-shock/);
    expect(r.contributingReasons.join(' ')).toMatch(/No bacteria testing/);
  });

  it('untested water off-season (warm September) caps at wade only', () => {
    const r = swimToday(tile({ water: water(74, '2026-09-15'), waterQualityUntested: true }));
    expect(r.status).toBe('wade');
    expect(r.primaryReason).toMatch(/No bacteria testing/);
  });

  it('a storm warning → avoid with the storm reason', () => {
    const r = swimToday(tile({ severeWeather: 'warning' }));
    expect(r.status).toBe('avoid');
    expect(r.primaryReason).toMatch(/Severe weather warning/);
  });

  it('lists every deny reason, highest precedence first', () => {
    const r = swimToday(tile({
      water: water(50, '2026-11-20'),
      bacterialAdvisoryActive: true,
      activeCSOAdvisory: true,
      gageFt: 12.0,
    }));
    expect(r.status).toBe('avoid');
    // Gage deny (flood source) outranks water quality and cold water.
    expect(r.primaryReason).toContain('12');
    const all = r.contributingReasons.join(' | ');
    expect(all).toMatch(/Sewer overflow/);
    expect(all).toMatch(/Bacterial/);
    expect(all).toMatch(/50°F/);
    expect(new Set(r.contributingReasons).size).toBe(r.contributingReasons.length);
  });
});

describe('happinessIndex', () => {
  const ideal = {
    waterTempF:    78,
    apparentTempF: 75,
    wetBulbF:      72,      // normal zone
    precip4hChance: 0,
    uv:            5,
    advisorySeverity: 'none' as const,
    closuresAtTopLocations: 0,
  };

  it('returns excellent band for ideal conditions (score 80–100)', () => {
    const r = happinessIndex(ideal);
    expect(r.band).toBe('excellent');
    expect(r.score).toBeGreaterThanOrEqual(80);
    expect(r.bandLabel).toMatch(/excellent/i);
  });

  it('null water temp does not penalise', () => {
    const r = happinessIndex({ ...ideal, waterTempF: null });
    expect(r.band).toBe('excellent');
  });

  it('cold water alone caps at -25 — and the headline then points at the trails, not the water', () => {
    // A warm spring afternoon with 40°F water is still a nice day to be AT
    // the river (score 75, good) — but never "good for wading".
    const r = happinessIndex({ ...ideal, waterTempF: 40 });
    expect(r.score).toBe(75);
    expect(r.band).toBe('good');
    expect(headlineForRichmondConditions(r.band, 'avoid', 'normal', 'none', { waterBand: 'frigid' }))
      .toBe(HEADLINES.goodColdWater);
  });

  it('no water reading in January: the month-default band is penalised, not treated as ideal', () => {
    expect(happinessIndex({ ...ideal, waterTempF: null, waterBand: 'frigid' }).score).toBe(75);
    expect(happinessIndex({ ...ideal, waterTempF: null, waterBand: 'cool' }).score).toBe(85);
    // Summer (no default band) — unknown is not bad.
    expect(happinessIndex({ ...ideal, waterTempF: null, waterBand: null }).score).toBe(100);
  });

  it('null feels-like takes no air penalty (no invented 75°F)', () => {
    expect(happinessIndex({ ...ideal, apparentTempF: null }).score).toBe(100);
  });

  it('cold feels-like pushes winter days down the bands (the old -45 cap stopped at fair)', () => {
    const winter = { ...ideal, waterTempF: 42 }; // -25 water
    // 50°F: -20 air only → 55 fair
    expect(happinessIndex({ ...winter, apparentTempF: 50 }).band).toBe('fair');
    // 30°F: -20 air, -15 freezing → 40 fair (headline: "Cold day — bundle up")
    expect(happinessIndex({ ...winter, apparentTempF: 30 }).score).toBe(40);
    // 18°F: -20, -25 → 30 poor
    expect(happinessIndex({ ...winter, apparentTempF: 18 }).band).toBe('poor');
    // 5°F wind chill: -20, -40 → 15 avoid ("Stay home today")
    expect(happinessIndex({ ...winter, apparentTempF: 5 }).band).toBe('avoid');
  });

  it('cold exposure tiers: frost -10, icy -30, severe -60', () => {
    expect(happinessIndex({ ...ideal, coldTier: 'watch' }).score).toBe(100);
    expect(happinessIndex({ ...ideal, coldTier: 'frost' }).score).toBe(90);
    expect(happinessIndex({ ...ideal, coldTier: 'icy' }).score).toBe(70);
    expect(happinessIndex({ ...ideal, coldTier: 'severe' }).score).toBe(40);
  });

  it('very hot apparent temp pushes to fair via wet-bulb caution + apparent off-ideal', () => {
    const r = happinessIndex({
      ...ideal,
      apparentTempF: 95,    // -20 cap (apparent off by 13)
      wetBulbF:      82,    // caution zone -10
    });
    expect(r.score).toBe(70); // 100 - 20 - 10
    expect(r.band).toBe('good');
  });

  it('wet bulb in extreme zone (-25)', () => {
    const r = happinessIndex({ ...ideal, wetBulbF: 86 });
    expect(r.score).toBe(75);
    expect(r.band).toBe('good');
  });

  it('wet bulb in avoid zone tanks the score into poor', () => {
    const r = happinessIndex({ ...ideal, wetBulbF: 91 });
    expect(r.score).toBe(40);
    expect(r.band).toBe('fair');
  });

  it('precip penalty maxes at 30 (100% chance)', () => {
    const r = happinessIndex({ ...ideal, precip4hChance: 100 });
    expect(r.score).toBe(70);
  });

  it('UV penalty kicks in at 8, stronger at 10+', () => {
    expect(happinessIndex({ ...ideal, uv: 7 }).score).toBe(100);
    expect(happinessIndex({ ...ideal, uv: 8 }).score).toBe(90);
    expect(happinessIndex({ ...ideal, uv: 10 }).score).toBe(85);
  });

  it('high-severity advisory drops the score by 30', () => {
    const r = happinessIndex({ ...ideal, advisorySeverity: 'high' });
    expect(r.score).toBe(70);
  });

  it('extreme advisory drops the score by 45', () => {
    const r = happinessIndex({ ...ideal, advisorySeverity: 'extreme' });
    expect(r.score).toBe(55);
    expect(r.band).toBe('fair');
  });

  it('closures penalty caps at 15 (max 5 closures matter)', () => {
    expect(happinessIndex({ ...ideal, closuresAtTopLocations: 5 }).score).toBe(85);
    expect(happinessIndex({ ...ideal, closuresAtTopLocations: 9 }).score).toBe(85);
  });

  it('stacked penalties land in avoid band', () => {
    const r = happinessIndex({
      waterTempF:    50,    // -25 cap
      apparentTempF: 100,   // -20 cap (off by 18)
      wetBulbF:      91,    // -60 avoid zone
      precip4hChance: 90,   // -27
      uv:            10,    // -15
      advisorySeverity: 'high', // -30
      closuresAtTopLocations: 5, // -15
    });
    // 100 - 25 - 20 - 60 - 27 - 15 - 30 - 15 → way negative, clamped to 0
    expect(r.score).toBe(0);
    expect(r.band).toBe('avoid');
  });
});

describe('happinessAdvisorySeverity', () => {
  const adv = (headline: string, severity: string, kind = 'general') => ({ kind, severity, headline });

  it('skips winter / cold / frost alerts (scored via the cold tier instead)', () => {
    expect(happinessAdvisorySeverity([
      adv('Freeze Warning issued November 3 at 2:10PM EST', 'high'),
      adv('Winter Storm Warning issued January 5', 'high'),
      adv('Cold Weather Advisory issued January 20', 'moderate'),
    ])).toBe('none');
  });

  it('keeps storm, heat and water-quality severities', () => {
    expect(happinessAdvisorySeverity([
      adv('Freeze Warning issued November 3', 'high'),
      adv('Heat Advisory issued July 20', 'moderate'),
    ])).toBe('moderate');
    expect(happinessAdvisorySeverity([adv('Severe Thunderstorm Warning', 'high')])).toBe('high');
    expect(happinessAdvisorySeverity([adv('E. coli exceedance at Pony Pasture', 'high', 'water_quality')])).toBe('high');
  });
});

describe('severeWeatherStatus', () => {
  const cso = { kind: 'cso_overflow', severity: 'high', headline: 'CSO discharge at CSO 7' };
  const wq  = { kind: 'water_quality', severity: 'high', headline: 'Bacteria elevated' };

  it('returns none for non-weather advisories (CSO / water quality never count)', () => {
    expect(severeWeatherStatus([cso, wq]).tier).toBe('none');
    expect(severeWeatherStatus([]).tier).toBe('none');
  });

  it('flood watch → watch tier with a watch message', () => {
    const r = severeWeatherStatus([{ kind: 'flood_watch', severity: 'high', headline: 'Flood Watch in effect until 4 PM' }]);
    expect(r.tier).toBe('watch');
    expect(r.message.toLowerCase()).toContain('watch');
  });

  it('flood warning → warning tier', () => {
    expect(severeWeatherStatus([{ kind: 'flood_warning', severity: 'high', headline: 'Flood Warning' }]).tier).toBe('warning');
  });

  it('severe thunderstorm watch (general/high) → watch tier', () => {
    expect(severeWeatherStatus([{ kind: 'general', severity: 'high', headline: 'Severe Thunderstorm Watch until 8 PM EDT' }]).tier).toBe('watch');
  });

  it('severe thunderstorm warning (general/high, "Warning" in headline) → warning tier', () => {
    expect(severeWeatherStatus([{ kind: 'general', severity: 'high', headline: 'Severe Thunderstorm Warning issued' }]).tier).toBe('warning');
  });

  it('extreme severity (e.g. tornado warning) → warning tier', () => {
    expect(severeWeatherStatus([{ kind: 'general', severity: 'extreme', headline: 'Tornado Warning' }]).tier).toBe('warning');
  });

  // ── Heat alerts (live incident 2026-07-02: heat drove the storm gate) ──
  it('Extreme Heat Warning → heat tier, NOT the storm warning gate', () => {
    const r = severeWeatherStatus([
      { kind: 'general', severity: 'high', headline: 'Extreme Heat Warning issued July 2 at 2:31AM EDT until July 3 at 8:00PM EDT by NWS Wakefield VA' },
    ]);
    expect(r.tier).toBe('heat');
    expect(r.message.toLowerCase()).toContain('heat');
    expect(r.message.toLowerCase()).not.toContain('shelter');
  });
  it('Heat Advisory → heat tier', () => {
    expect(severeWeatherStatus([{ kind: 'general', severity: 'high', headline: 'Heat Advisory until 8 PM EDT' }]).tier).toBe('heat');
  });
  it('heat + storm both active → storm gate wins', () => {
    const r = severeWeatherStatus([
      { kind: 'general', severity: 'high', headline: 'Extreme Heat Warning until 8 PM' },
      { kind: 'general', severity: 'high', headline: 'Severe Thunderstorm Warning issued' },
    ]);
    expect(r.tier).toBe('warning');
  });

  it('warning outranks watch when both are active', () => {
    const r = severeWeatherStatus([
      { kind: 'flood_watch',   severity: 'high', headline: 'Flood Watch' },
      { kind: 'flood_warning', severity: 'high', headline: 'Flood Warning' },
    ]);
    expect(r.tier).toBe('warning');
    expect(r.headlines).toContain('Flood Warning');
  });

  it('moderate-severity general statement does NOT trigger', () => {
    expect(severeWeatherStatus([{ kind: 'general', severity: 'moderate', headline: 'Special Weather Statement' }]).tier).toBe('none');
  });
});

describe('headlineForRichmondConditions', () => {
  // ── Highest-severity gates ─────────────────────────────────────────────
  it('avoid band → "Stay home today"', () => {
    expect(headlineForRichmondConditions('avoid', 'avoid', 'avoid')).toBe('Stay home today');
  });

  it('severe-weather warning overrides even an excellent day', () => {
    expect(headlineForRichmondConditions('excellent', 'recommended', 'normal', 'warning'))
      .toBe('Severe weather — seek shelter now');
  });

  it('severe-weather watch overrides a good day', () => {
    expect(headlineForRichmondConditions('good', 'recommended', 'normal', 'watch'))
      .toBe('Severe weather watch — skip the river');
  });

  it('danger/avoid heat zone → "Heat alert — water and shade today"', () => {
    expect(headlineForRichmondConditions('good', 'wade', 'danger'))
      .toBe('Heat alert — water and shade today');
    expect(headlineForRichmondConditions('excellent', 'recommended', 'avoid'))
      .toBe('Heat alert — water and shade today');
  });

  it('poor + extreme heat → "Hot day — pack water, find shade"', () => {
    expect(headlineForRichmondConditions('poor', 'avoid', 'extreme'))
      .toBe('Hot day — pack water, find shade');
  });

  it('poor band → "Tough conditions today"', () => {
    expect(headlineForRichmondConditions('poor', 'wade', 'normal'))
      .toBe('Tough conditions today');
  });

  // ── Fair band ──────────────────────────────────────────────────────────
  it('fair + caution heat → "OK day — pack water"', () => {
    expect(headlineForRichmondConditions('fair', 'wade', 'caution')).toBe('OK day — pack water');
  });

  it('fair + normal heat → "Fair day to be out"', () => {
    expect(headlineForRichmondConditions('fair', 'recommended', 'normal'))
      .toBe('Fair day to be out');
  });

  // ── Good band — modulated by swim status ───────────────────────────────
  it('good + swim wade → "Decent day — good for wading"', () => {
    expect(headlineForRichmondConditions('good', 'wade', 'normal'))
      .toBe('Decent day — good for wading');
  });

  it('good + swim avoid → "Decent day, but swimming not recommended"', () => {
    expect(headlineForRichmondConditions('good', 'avoid', 'normal'))
      .toBe('Decent day, but swimming not recommended');
  });

  it('good + swim recommended → "Solid day for the river"', () => {
    expect(headlineForRichmondConditions('good', 'recommended', 'normal'))
      .toBe('Solid day for the river');
  });

  // ── Excellent band ─────────────────────────────────────────────────────
  it('excellent + swim recommended + caution heat → "Good day — pack water, take shade breaks"', () => {
    expect(headlineForRichmondConditions('excellent', 'recommended', 'caution'))
      .toBe('Good day — pack water, take shade breaks');
  });

  it('excellent + swim wade → "Great day — good for wading"', () => {
    expect(headlineForRichmondConditions('excellent', 'wade', 'normal'))
      .toBe('Great day — good for wading');
  });

  it('excellent + swim avoid → "Great day, but swimming not recommended"', () => {
    expect(headlineForRichmondConditions('excellent', 'avoid', 'normal'))
      .toBe('Great day, but swimming not recommended');
  });

  it('excellent + swim recommended + normal heat → "Great day to head out"', () => {
    expect(headlineForRichmondConditions('excellent', 'recommended', 'normal'))
      .toBe('Great day to head out');
  });

  // ── Editorial principle: no directional language anywhere ──────────────
  it('headlines contain no directional/seasonal words ("warming", "cooling")', () => {
    for (const h of Object.values(HEADLINES)) {
      expect(h.toLowerCase(), h).not.toMatch(/warming|cooling|getting (warmer|cooler)/);
    }
  });

  // ── Cold season (2026-11-03) ───────────────────────────────────────────
  it('Nov 3 regression: cold water never reads "Solid day" or "good for wading"', () => {
    for (const band of ['excellent', 'good', 'fair'] as const) {
      for (const swim of ['wade', 'avoid'] as const) {
        for (const waterBand of ['cool', 'cold', 'frigid'] as const) {
          const h = headlineForRichmondConditions(band, swim, 'normal', 'none', { waterBand });
          expect(h, `${band}/${swim}/${waterBand}`).not.toMatch(/Solid day|good for wading/);
        }
      }
    }
    expect(headlineForRichmondConditions('good', 'wade', 'normal', 'none', { waterBand: 'cool' }))
      .toBe(HEADLINES.goodColdWater);
    expect(headlineForRichmondConditions('excellent', 'wade', 'normal', 'none', { waterBand: 'cool' }))
      .toBe(HEADLINES.excellentColdWater);
  });

  it('winter stay-home outranks everything except a storm warning', () => {
    const severeWinter = { cold: { tier: 'severe' as const, kind: 'winter' as const } };
    expect(headlineForRichmondConditions('excellent', 'recommended', 'normal', 'none', severeWinter))
      .toBe(HEADLINES.winterStorm);
    expect(headlineForRichmondConditions('fair', 'avoid', 'normal', 'watch', severeWinter))
      .toBe(HEADLINES.winterStorm);
    expect(headlineForRichmondConditions('fair', 'avoid', 'normal', 'warning', severeWinter))
      .toBe(HEADLINES.stormWarning);
    expect(headlineForRichmondConditions('fair', 'avoid', 'normal', 'none', { cold: { tier: 'severe', kind: 'cold' } }))
      .toBe(HEADLINES.dangerousCold);
  });

  it('icy → stay away from the river (never storm wording)', () => {
    const h = headlineForRichmondConditions('good', 'avoid', 'normal', 'none', { cold: { tier: 'icy', kind: 'winter' } });
    expect(h).toBe(HEADLINES.icy);
    expect(h).not.toMatch(/shelter|storm/i);
    expect(headlineForRichmondConditions('good', 'avoid', 'normal', 'none', { cold: { tier: 'icy', kind: 'cold' } }))
      .toBe(HEADLINES.bitterColdAlert);
  });

  it('frost and cold air pick cold wording ahead of the band', () => {
    expect(headlineForRichmondConditions('good', 'avoid', 'normal', 'none', { cold: { tier: 'frost', kind: 'frost' } }))
      .toBe(HEADLINES.frost);
    expect(headlineForRichmondConditions('fair', 'avoid', 'normal', 'none', { airZone: 'freezing' }))
      .toBe(HEADLINES.freezingAir);
    expect(headlineForRichmondConditions('poor', 'avoid', 'normal', 'none', { airZone: 'bitter' }))
      .toBe(HEADLINES.bitterAir);
    expect(headlineForRichmondConditions('good', 'avoid', 'normal', 'none', { airZone: 'chilly', waterBand: 'cold' }))
      .toBe(HEADLINES.chillyAir);
    // The "avoid" band still wins over cold-air wording.
    expect(headlineForRichmondConditions('avoid', 'avoid', 'normal', 'none', { airZone: 'dangerous' }))
      .toBe(HEADLINES.avoid);
  });

  it('a winter watch is banner-only — the headline is unchanged', () => {
    expect(headlineForRichmondConditions('good', 'recommended', 'normal', 'none', { cold: { tier: 'watch', kind: null } }))
      .toBe(HEADLINES.good);
  });
});

describe('nextHoursOutlook', () => {
  const makeHour = (i: number, overrides: Partial<HourlyForecast> = {}): HourlyForecast => ({
    startTimeIso:    `2026-06-01T${String(10 + i).padStart(2, '0')}:00:00`,
    ambientF:        78,
    apparentF:       80,
    precipChancePct: 10,
    shortForecast:   'Mostly Sunny',
    ...overrides,
  });

  it('handles empty input gracefully', () => {
    const r = nextHoursOutlook([], 4);
    expect(r.series).toHaveLength(0);
    expect(r.precipitationChance).toBe(0);
    expect(r.precipitationSummary).toBe('No data');
  });

  it('captures max precipitation chance within the window', () => {
    const hours = [
      makeHour(0, { precipChancePct: 10 }),
      makeHour(1, { precipChancePct: 30 }),
      makeHour(2, { precipChancePct: 70 }),
      makeHour(3, { precipChancePct: 50 }),
    ];
    expect(nextHoursOutlook(hours).precipitationChance).toBe(70);
  });

  it('rising temperature trend', () => {
    const hours = [
      makeHour(0, { ambientF: 72, apparentF: 74 }),
      makeHour(1, { ambientF: 75, apparentF: 77 }),
      makeHour(2, { ambientF: 78, apparentF: 80 }),
      makeHour(3, { ambientF: 80, apparentF: 82 }),
    ];
    const r = nextHoursOutlook(hours);
    expect(r.temperatureTrend).toBe('rising');
    expect(r.apparentTempTrend).toBe('rising');
  });

  it('steady when delta is small', () => {
    const hours = [
      makeHour(0, { ambientF: 78 }),
      makeHour(1, { ambientF: 79 }),
      makeHour(2, { ambientF: 78 }),
      makeHour(3, { ambientF: 79 }),
    ];
    expect(nextHoursOutlook(hours).temperatureTrend).toBe('steady');
  });

  it('detects sky cover from shortForecast keywords', () => {
    const clear     = [makeHour(0, { shortForecast: 'Sunny' })];
    const partly    = [makeHour(0, { shortForecast: 'Partly Sunny' })];
    const cloudy    = [makeHour(0, { shortForecast: 'Mostly Cloudy' })];
    const overcast  = [makeHour(0, { shortForecast: 'Overcast' })];
    expect(nextHoursOutlook(clear).skyCover).toBe('clear');
    expect(nextHoursOutlook(partly).skyCover).toBe('partly');
    expect(nextHoursOutlook(cloudy).skyCover).toBe('mostly cloudy');
    expect(nextHoursOutlook(overcast).skyCover).toBe('overcast');
  });

  it('precipitation summary escalates with forecast keywords', () => {
    const sunny      = [makeHour(0, { shortForecast: 'Sunny', precipChancePct: 5 })];
    const lowChance  = [makeHour(0, { shortForecast: 'Mostly Sunny', precipChancePct: 35 })];
    const showers    = [makeHour(0, { shortForecast: 'Showers Likely', precipChancePct: 75 })];
    const thunder    = [makeHour(0, { shortForecast: 'Thunderstorms Likely', precipChancePct: 85 })];

    expect(nextHoursOutlook(sunny).precipitationSummary).toBe('No rain expected');
    expect(nextHoursOutlook(lowChance).precipitationSummary).toBe('Chance of precipitation');
    expect(nextHoursOutlook(showers).precipitationSummary).toMatch(/rain likely|showers/i);
    expect(nextHoursOutlook(thunder).precipitationSummary).toMatch(/thunder/i);
  });

  it('winter precipitation: freezing rain, wintry mix and snow are named, not "rain"', () => {
    const w = (shortForecast: string, precipChancePct = 70) =>
      [0, 1, 2, 3].map((i) => makeHour(i, { shortForecast, precipChancePct }));
    expect(nextHoursOutlook(w('Freezing Rain')).precipitationSummary).toBe('Freezing rain — icy surfaces');
    expect(nextHoursOutlook(w('Chance Freezing Drizzle', 30)).precipitationSummary).toBe('Freezing rain — icy surfaces');
    expect(nextHoursOutlook(w('Rain And Snow Likely')).precipitationSummary).toBe('Wintry mix likely');
    expect(nextHoursOutlook(w('Chance Sleet', 30)).precipitationSummary).toBe('Wintry mix possible');
    expect(nextHoursOutlook(w('Snow Likely')).precipitationSummary).toBe('Snow likely');
    expect(nextHoursOutlook(w('Chance Snow Showers', 40)).precipitationSummary).toBe('Snow possible');
    expect(nextHoursOutlook(w('Heavy Snow')).precipitationSummary).toBe('Heavy snow');
    expect(nextHoursOutlook(w('Flurries', 20)).precipitationSummary).toBe('Flurries possible');
    // Thunder still wins (thundersnow is a thunderstorm hazard).
    expect(nextHoursOutlook(w('Thunderstorms And Snow')).precipitationSummary).toBe('Thunderstorms possible');
  });

  it('respects the hours parameter (default 4, override possible)', () => {
    const hours = Array.from({ length: 6 }, (_, i) => makeHour(i));
    expect(nextHoursOutlook(hours).series).toHaveLength(4);
    expect(nextHoursOutlook(hours, 2).series).toHaveLength(2);
    expect(nextHoursOutlook(hours, 6).series).toHaveLength(6);
  });
});

// ─── Cold season: location cards (context object) ────────────────────────────

describe('combinedLocationStatus — cold season, scoping, coherence', () => {
  const base = {
    metro: { gageFt: 3.0 },
    advisories: [] as Array<{ kind: string; severity: string; headline: string; location_ids?: string[] }>,
    locationId: 'loc-belle',
    locationSlug: 'belle-isle',
    activitySlugs: ['swim', 'wade', 'rock-hop', 'hike'],
    water: water(74),
  };

  it('cold water at a swim spot caps the card at caution with a cold-water reason', () => {
    for (const t of [65, 55, 42]) {
      const r = combinedLocationStatus({ ...base, water: water(t, '2026-11-03') });
      expect(r.status).toBe('caution');
      expect(r.label).toBe('Cold water');
      expect(r.reason).toMatch(new RegExp(`${t}°F`));
    }
  });

  it('a trail-only location at 42°F stays safe (no more red "no swimming" on paved walks)', () => {
    const r = combinedLocationStatus({
      ...base, locationSlug: 'canal-walk', activitySlugs: ['hike', 'bird-watching'], water: water(42, '2027-01-10'),
    });
    expect(r.status).toBe('safe');
  });

  it('frost → river-edge caution; icy → river-edge danger, paved caution; severe → danger everywhere', () => {
    expect(combinedLocationStatus({ ...base, cold: 'frost' })).toMatchObject({ status: 'caution', label: 'Frost' });
    expect(combinedLocationStatus({ ...base, cold: 'icy' })).toMatchObject({ status: 'danger', label: 'Icy conditions' });
    const paved = { ...base, locationSlug: 'canal-walk', activitySlugs: ['hike'] };
    expect(combinedLocationStatus({ ...paved, cold: 'icy' }).status).toBe('caution');
    expect(combinedLocationStatus({ ...paved, cold: 'severe' })).toMatchObject({ status: 'danger', label: 'Winter warning' });
  });

  it('a water-quality advisory only affects its own locations', () => {
    const wq = { kind: 'water_quality', severity: 'high', headline: 'E. coli above limit at J23', location_ids: ['loc-pony'] };
    expect(combinedLocationStatus({ ...base, advisories: [wq] }).status).toBe('safe');
    const here = combinedLocationStatus({ ...base, advisories: [{ ...wq, location_ids: ['loc-belle'] }] });
    expect(here.status).toBe('danger');
    expect(here.label).toBe('Water quality');
  });

  it('CSO uses real activities: Pump House (hike only) gets caution, not "no swimming"', () => {
    const cso = { count: 1, mostRecentAt: '2026-11-02T10:00:00Z', outfalls: [], statusUnavailable: false };
    const pump = combinedLocationStatus({
      ...base, locationSlug: 'pump-house', activitySlugs: ['hike'], upstreamCso: cso,
    });
    expect(pump.status).toBe('caution');
    expect(pump.reason).toMatch(/avoid water contact/);
    const ropeSwing = combinedLocationStatus({
      ...base, locationSlug: 'tredegar-rope-swing', activitySlugs: ['swim'], upstreamCso: cso,
    });
    expect(ropeSwing.status).toBe('danger');
  });

  it('coherence: a non-safe card never explains itself with the normal-range baseline', () => {
    const grid: Array<Partial<typeof base> & { cold?: ColdTier }> = [];
    for (const gageFt of [3.0, 5.0, 9.0]) {
      for (const t of [74, 65, 55, 42]) {
        for (const cold of ['none', 'frost', 'icy'] as ColdTier[]) {
          for (const activitySlugs of [['swim', 'hike'], ['hike']]) {
            grid.push({ metro: { gageFt }, water: water(t, '2026-11-03'), cold, activitySlugs });
          }
        }
      }
    }
    for (const g of grid) {
      const r = combinedLocationStatus({ ...base, ...g });
      if (r.status === 'safe') expect(r.reason).toMatch(/normal range/);
      else expect(r.reason).not.toMatch(/normal range/);
    }
  });
});

describe('locationExposureClass', () => {
  it('paved list, then river-edge by activities, else trail', () => {
    expect(locationExposureClass('canal-walk', ['hike'])).toBe('paved');
    expect(locationExposureClass('belle-isle', ['hike', 'rock-hop'])).toBe('river-edge');
    expect(locationExposureClass('buttermilk-trail', ['hike'])).toBe('trail');
  });
});

// ─── Cold season: non-riverwide activities (no more always-"safe" stubs) ─────

describe('nonRiverwideActivityVerdict — shared context', () => {
  const ctx = { ...baseInput, gageFt: 3.0 };

  it('wade follows the cold matrix: 65°F fine for 6-9, caution under 6; 42°F denied for all', () => {
    expect(nonRiverwideActivityVerdict('wade', { ...ctx, ageBucket: '6-9', water: water(65) }).status).toBe('safe');
    expect(nonRiverwideActivityVerdict('wade', { ...ctx, ageBucket: '3-5', water: water(65) }).status).toBe('caution');
    expect(nonRiverwideActivityVerdict('wade', { ...ctx, water: water(42) }).status).toBe('deny');
  });
  it('tubing is denied in any cold band', () => {
    expect(nonRiverwideActivityVerdict('tubing', { ...ctx, water: water(66) }).status).toBe('deny');
  });
  it('sewer overflow upstream denies wading too', () => {
    const v = nonRiverwideActivityVerdict('wade', { ...ctx, activeCSOAdvisory: true });
    expect(v.status).toBe('deny');
    expect(v.baseReason).toMatch(/no water contact/);
  });
  it('a storm warning denies even bird-watching (chips can never contradict the banner)', () => {
    expect(nonRiverwideActivityVerdict('bird-watching', { ...ctx, severeWeather: 'warning' }).status).toBe('deny');
  });
  it('wade at high gage is denied with the swim thresholds', () => {
    expect(nonRiverwideActivityVerdict('wade', { ...ctx, gageFt: 6.0 }).status).toBe('deny');
  });
});

// ─── Cold season: weather gates ───────────────────────────────────────────────

describe('severeWeatherStatus — winter alerts are not storms', () => {
  const g = (headline: string, severity = 'high') => ({ kind: 'general', severity, headline });
  it.each([
    'Freeze Warning issued Oct 28',
    'Winter Storm Warning issued Jan 5',
    'Extreme Cold Warning issued Jan 20',
    'Ice Storm Warning issued Feb 1',
  ])('%s never reaches the storm gate', (h) => {
    expect(severeWeatherStatus([g(h)]).tier).toBe('none');
  });
  it('a Moderate Heat Advisory reaches the heat tier', () => {
    expect(severeWeatherStatus([g('Heat Advisory issued July 14', 'moderate')]).tier).toBe('heat');
  });
});

describe('coldExposureStatus', () => {
  const g = (headline: string, severity = 'high') => ({ kind: 'general', severity, headline });
  it('winter storm warning → severe/winter, stay-home copy, no lightning', () => {
    const r = coldExposureStatus([g('Winter Storm Warning issued Jan 5')]);
    expect(r).toMatchObject({ tier: 'severe', kind: 'winter' });
    expect(r.message).toMatch(/stay home/i);
    expect(r.message).not.toMatch(/lightning|thunder|flash flood/i);
  });
  it('extreme cold warning → severe/cold', () => {
    expect(coldExposureStatus([g('Extreme Cold Warning issued Jan 20')])).toMatchObject({ tier: 'severe', kind: 'cold' });
  });
  it('winter weather / cold weather advisory → icy (stay away)', () => {
    expect(coldExposureStatus([g('Winter Weather Advisory issued Jan 5', 'moderate')]).tier).toBe('icy');
    expect(coldExposureStatus([g('Cold Weather Advisory issued Jan 20', 'moderate')]).tier).toBe('icy');
  });
  it('freeze warning / frost advisory → frost', () => {
    expect(coldExposureStatus([g('Freeze Warning issued Oct 28')]).tier).toBe('frost');
    expect(coldExposureStatus([g('Frost Advisory issued Oct 20', 'low')]).tier).toBe('frost');
  });
  it('watches are banner-only', () => {
    expect(coldExposureStatus([g('Winter Storm Watch issued Jan 4')]).tier).toBe('watch');
  });
  it('severe outranks icy outranks frost', () => {
    const r = coldExposureStatus([g('Frost Advisory', 'low'), g('Winter Weather Advisory', 'moderate'), g('Winter Storm Warning')]);
    expect(r.tier).toBe('severe');
    expect(r.headlines[0]).toBe('Winter Storm Warning');
  });
  it('no winter alerts → none', () => {
    expect(coldExposureStatus([g('Severe Thunderstorm Warning')]).tier).toBe('none');
  });
});

describe('riverConditionSummary — season-correct child copy', () => {
  it('cold water: no wading suggestions for kids', () => {
    const r = riverConditionSummary({
      currentGageFt: 2.0, dischargeNormal: null, currentDischargeCfs: null,
      rapidsClass: 'I-II', activeAdvisorySeverity: null, ageBucket: '6-9', waterBand: 'cold',
    });
    expect(r.translation).not.toMatch(/great for wading/);
    expect(r.translation).toMatch(/too cold/);
  });
  it('warm water keeps the original child copy', () => {
    const r = riverConditionSummary({
      currentGageFt: 2.0, dischargeNormal: null, currentDischargeCfs: null,
      rapidsClass: 'I-II', activeAdvisorySeverity: null, ageBucket: '6-9', waterBand: 'warm',
    });
    expect(r.translation).toMatch(/great for wading/);
  });
});

// ─── Cold season Phase 2: the day's forecast joins the alerts ───────────────

describe('coldExposureStatus — alerts + day forecast', () => {
  const g2 = (headline: string, severity = 'high') => ({ kind: 'general', severity, headline });
  const day = (over: Partial<WeatherDaySummary> = {}): WeatherDaySummary => ({
    date: '2026-11-20', lowF: 40, highF: 55, feelsMinF: 36, feelsMaxF: 54,
    snowfallIn: 0, weatherCode: 3, freezingPrecip: false, snow: false, ...over,
  });

  it('a hard frost with NO alert now reaches the frost tier (NWS issues none for routine frost)', () => {
    const r = coldExposureStatus([], day({ lowF: 26, highF: 47 }));
    expect(r).toMatchObject({ tier: 'frost', kind: 'frost' });
    expect(r.headlines[0]).toMatch(/Forecast low 26°F/);
    expect(r.message).not.toMatch(/storm|shelter|lightning/i);
  });

  it('an alert at the same tier keeps its official wording; the forecast rides along as detail', () => {
    const r = coldExposureStatus([g2('Freeze Warning issued November 19')], day({ lowF: 27, highF: 46 }));
    expect(r.tier).toBe('frost');
    expect(r.headlines[0]).toMatch(/Freeze Warning/);
    expect(r.detail).toMatch(/low 27°F/);
  });

  it('the worse of the two wins: below-freezing day beats a frost advisory', () => {
    const r = coldExposureStatus([g2('Frost Advisory issued Jan 11', 'low')], day({ lowF: 18, highF: 30, feelsMaxF: 24 }));
    expect(r).toMatchObject({ tier: 'icy', kind: 'winter' });
    expect(r.headlines).toEqual([expect.stringMatching(/Forecast low 18°F/), 'Frost Advisory issued Jan 11']);
  });

  it('a winter storm warning still beats a merely frosty forecast', () => {
    expect(coldExposureStatus([g2('Winter Storm Warning issued Jan 24')], day({ lowF: 28, highF: 40 })).tier).toBe('severe');
  });

  it('chilly is notes-only: tier chilly, no banner message', () => {
    expect(coldExposureStatus([], day({ lowF: 36, highF: 44, feelsMaxF: 41 }))).toMatchObject({ tier: 'chilly', message: '' });
  });

  it('no day summary → alerts only (Phase 1 behavior)', () => {
    expect(coldExposureStatus([], null).tier).toBe('none');
  });
});

describe('cold wording by kind (cards + chips)', () => {
  const base = {
    metro: { gageFt: 3 }, advisories: [], locationId: 'x', locationSlug: 'pony-pasture',
    activitySlugs: ['swim', 'hike', 'rock-hop'], water: water(40, '2027-01-20'),
  };

  it('bitter-cold icy day reads "Bitter cold", not "Icy"', () => {
    expect(combinedLocationStatus({ ...base, cold: 'icy', coldKind: 'cold' }))
      .toMatchObject({ status: 'danger', label: 'Bitter cold' });
  });

  it('forecast-driven dangerous cold never claims a "Winter warning"', () => {
    const r = combinedLocationStatus({ ...base, cold: 'severe', coldKind: 'cold' });
    expect(r).toMatchObject({ status: 'danger', label: 'Dangerous cold' });
    expect(r.reason).not.toMatch(/warning/i);
  });

  it('snow / ice keeps the icy wording', () => {
    expect(combinedLocationStatus({ ...base, cold: 'icy', coldKind: 'winter' }).label).toBe('Icy conditions');
  });

  it('chilly adds a dress-warm note to trail chips without changing the status', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: 3, cold: 'chilly' });
    expect(rwFind(r, 'hiking')).toMatchObject({ status: 'safe', baseReason: 'Chilly — warm layers, no cotton' });
  });
});

// ─── River level unavailable (2026-11-30): never 0 ft, never "normal" ───────

describe('missing Westham gage → "river level unavailable", never low/normal', () => {
  it('riverConditionSummary: unavailable band, caution, no "low and slow" or wading copy', () => {
    for (const ageBucket of ['6-9', 'none'] as const) {
      const r = riverConditionSummary({ ...baseRiverInput, currentGageFt: null, ageBucket });
      expect(r).toMatchObject({ band: 'unavailable', headline: 'River level unavailable', status: 'caution', deltaLabel: null });
      expect(r.translation).not.toMatch(/low|slow|wading|calm/i);
      expect(r.translation).toMatch(/isn't reporting/);
    }
  });

  it('river-wide chips: in-water activities caution with the unavailable reason; hiking stays safe', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: null });
    for (const slug of ['swimming', 'rock-hopping', 'kayaking-whitewater']) {
      expect(rwFind(r, slug), slug).toMatchObject({ status: 'caution', baseReason: RIVER_LEVEL_UNAVAILABLE });
    }
    expect(rwFind(r, 'hiking')?.status).toBe('safe');
  });

  it('the unknown level explains a caution ahead of a cold-water caution', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: null, water: water(65, '2026-10-10'), ageBucket: 'none' });
    expect(rwFind(r, 'swimming')).toMatchObject({ status: 'caution', baseReason: RIVER_LEVEL_UNAVAILABLE });
  });

  it('a real deny still wins (cold water too cold for kids)', () => {
    const r = riverWideActivityStatuses({ ...baseInput, upriverGageFt: null, water: water(42, '2027-01-10'), ageBucket: '6-9' });
    expect(rwFind(r, 'swimming')?.status).toBe('deny');
  });

  it('other in-water activities: wading, tubing, flatwater kayak caution; bridges and beach unchanged', () => {
    const ctx: NonRiverwideInput = { ...baseInput, gageFt: null };
    for (const slug of ['wade', 'tubing', 'snorkeling', 'kayak-flatwater']) {
      expect(nonRiverwideActivityVerdict(slug, ctx), slug).toEqual({ status: 'caution', baseReason: RIVER_LEVEL_UNAVAILABLE });
    }
    expect(nonRiverwideActivityVerdict('bridge-crossing', ctx).status).toBe('safe');
  });

  it('swim tile: a summer day with no gage is "Wade only" with the reason, not "Recommended"', () => {
    const r = swimToday({ ...baseInput, gageFt: null, water: water(78) });
    expect(r.status).toBe('wade');
    expect(r.primaryReason).toBe(RIVER_LEVEL_UNAVAILABLE);
  });

  it('location card: caution, labelled "Level unavailable"', () => {
    const r = combinedLocationStatus({
      metro: { gageFt: null }, advisories: [], locationId: 'x', locationSlug: 'pony-pasture',
      activitySlugs: ['swim', 'wade'], water: water(78),
    });
    expect(r).toMatchObject({ status: 'caution', label: 'Level unavailable' });
    expect(r.reason).toMatch(/River level unavailable/);
  });
});

// ─── Overflow status unavailable (2026-11-30): never a silent "no overflows" ─

describe('overflow status unavailable → caution, never "no overflows upstream"', () => {
  const unknown = { count: 0, mostRecentAt: null, outfalls: [], statusUnavailable: true };
  const card = {
    metro: { gageFt: 3.0 },
    advisories: [] as Array<{ kind: string; severity: string; headline: string; location_ids?: string[] }>,
    locationId: 'loc-belle',
    locationSlug: 'belle-isle',
    activitySlugs: ['swim', 'wade', 'rock-hop', 'hike'],
    water: water(78),
  };

  it('swim spot card: caution, labelled, instead of "Good conditions"', () => {
    const r = combinedLocationStatus({ ...card, upstreamCso: unknown });
    expect(r).toMatchObject({ status: 'caution', label: 'Overflow data unavailable' });
    expect(r.reason).toContain(CSO_STATUS_UNAVAILABLE);
  });

  it('hike-only card is unaffected (no water contact there)', () => {
    const r = combinedLocationStatus({ ...card, locationSlug: 'pump-house', activitySlugs: ['hike'], upstreamCso: unknown });
    expect(r.status).toBe('safe');
  });

  it('a known overflow still wins: danger, "no swimming"', () => {
    const r = combinedLocationStatus({ ...card, upstreamCso: { ...unknown, count: 1, mostRecentAt: '2026-07-01T10:00:00Z' } });
    expect(r).toMatchObject({ status: 'danger', label: 'Sewer overflow' });
  });

  it('chips: swimming and wading capped at caution with the reason; hiking untouched', () => {
    const ctx = { ...baseInput, csoStatusUnavailable: true };
    const sw = rwFind(riverWideActivityStatuses({ ...ctx, upriverGageFt: 3.0 }), 'swimming');
    expect(sw?.status).toBe('caution');
    expect(sw?.baseReason).toMatch(/^Overflow status unavailable — skip swimming/);
    expect(rwFind(riverWideActivityStatuses({ ...ctx, upriverGageFt: 3.0 }), 'hiking')?.status).toBe('safe');
    const wade = nonRiverwideActivityVerdict('wade', { ...ctx, gageFt: 3.0 });
    expect(wade.status).toBe('caution');
    expect(wade.baseReason).toMatch(/^Overflow status unavailable — skip water play/);
  });

  it('a known overflow overrides the unknown-status caution (deny)', () => {
    const r = riverWideActivityStatuses({ ...baseInput, activeCSOAdvisory: true, csoStatusUnavailable: true, upriverGageFt: 3.0 });
    expect(rwFind(r, 'swimming')).toMatchObject({ status: 'deny', baseReason: expect.stringMatching(/Sewer overflow upstream/) });
  });

  it('cold water still explains winter: swim deny keeps its cold-water reason', () => {
    const r = riverWideActivityStatuses({
      ...baseInput, water: water(42, '2027-01-10'), csoStatusUnavailable: true, upriverGageFt: 3.0,
    });
    expect(rwFind(r, 'swimming')?.status).toBe('deny');
    expect(rwFind(r, 'swimming')?.baseReason).not.toContain(CSO_STATUS_UNAVAILABLE);
  });
});
