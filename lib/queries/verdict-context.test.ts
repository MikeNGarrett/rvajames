import { describe, it, expect } from 'vitest';
import { advisoriesForDate, buildMetroVerdictContext, activityContextFor } from './verdict-context';
import type { WeatherDaySummary } from '@/lib/safety/weather-days';
import type { RainHour } from '@/lib/safety/rainfall';
import {
  combinedLocationStatus,
  riverWideActivityStatuses,
  swimToday,
} from '@/lib/safety/rules';
import { computeLocationActivities } from '@/lib/safety/location-activities';
import { metroActivityBaseline, type MetroSummaryInput } from '@/lib/ai/prompts/summarize-metro';
import { computeLocationHashForTest, computeMetroHashForTest } from '@/lib/ai/get-or-generate';
import type { InterpretLocationInput } from '@/lib/ai/prompts/interpret-location';

const day = (date: string, over: Partial<WeatherDaySummary> = {}): WeatherDaySummary => ({
  date, lowF: 45, highF: 60, feelsMinF: 42, feelsMaxF: 59,
  snowfallIn: 0, weatherCode: 3, freezingPrecip: false, snow: false, ...over,
});

describe('buildMetroVerdictContext — Phase 2', () => {
  const days = [day('2026-11-19'), day('2026-11-20', { lowF: 26, highF: 47 })];

  it("uses the selected date's forecast: frost tomorrow, nothing today", () => {
    expect(buildMetroVerdictContext({ date: '2026-11-19', waterTempF: 52, advisories: [], weatherDays: days }).cold.tier).toBe('none');
    const tomorrow = buildMetroVerdictContext({ date: '2026-11-20', waterTempF: 52, advisories: [], weatherDays: days });
    expect(tomorrow.cold).toMatchObject({ tier: 'frost', kind: 'frost' });
    expect(tomorrow.day?.lowF).toBe(26);
  });

  it('passes the cold kind through to activity verdict inputs', () => {
    const metro = buildMetroVerdictContext({
      date: '2027-01-20', waterTempF: 40, advisories: [],
      weatherDays: [day('2027-01-20', { lowF: 12, highF: 30, feelsMaxF: 18 })],
    });
    const ctx = activityContextFor(metro, {
      ageBucket: '6-9', gageFt: 3, locationSlug: 'pony-pasture', activitySlugs: ['swim'], activeCSOAdvisory: false,
    });
    expect(ctx).toMatchObject({ cold: 'icy', coldKind: 'winter' });
  });
});

describe('advisoriesForDate', () => {
  it("keeps tonight's freeze warning off today and on tomorrow", () => {
    const rows = [
      { id: 'freeze', effective_from: '2026-11-20T07:00:00Z', effective_to: '2026-11-20T14:00:00Z' },
      { id: 'wq', effective_from: '2026-11-15T14:00:00Z', effective_to: '2026-11-22T14:00:00Z' },
    ];
    expect(advisoriesForDate(rows, '2026-11-19').map((r) => r.id)).toEqual(['wq']);
    expect(advisoriesForDate(rows, '2026-11-20').map((r) => r.id)).toEqual(['freeze', 'wq']);
  });
});


// ─── Measured rain → the post-rain hold, end to end (backlog #51) ─────────────

describe('measured rain reaches every verdict producer', () => {
  // Wed 2026-07-15 10:00 EDT, warm water, in bacteria season — so the ONLY
  // thing that can move a swim verdict here is the rain hold.
  const NOW = new Date('2026-07-15T14:00:00Z');
  const DATE = '2026-07-15';
  const soaking: RainHour[] = [{ time: '2026-07-14T18:00', inches: 0.6 }];
  const dry: RainHour[] = [];

  const ctxFor = (rainHours: RainHour[], date = DATE) =>
    buildMetroVerdictContext({ date, waterTempF: 76, advisories: [], rainHours, now: NOW });
  const activityCtx = (rainHours: RainHour[], slugs = ['swim', 'wade', 'hike']) =>
    activityContextFor(ctxFor(rainHours), {
      ageBucket: 'none', gageFt: 3.0, locationSlug: 'pony-pasture', activitySlugs: slugs,
      activeCSOAdvisory: false, hasCurrentWaterQuality: true,
    });

  it('the context carries the measured total; activityContextFor passes it to the engine', () => {
    expect(ctxFor(soaking).rain48hIn).toBe(0.6);
    expect(activityCtx(soaking).rain48hIn).toBe(0.6);
    expect(activityCtx(dry).rain48hIn).toBe(0);
  });

  it('missing rain data reads as 0 (the pre-#51 behaviour), not a hold', () => {
    expect(ctxFor([]).rain48hIn).toBe(0);
  });

  it('chips: swim and wade flip to deny with the rain reason; hiking is untouched', () => {
    const dryV = riverWideActivityStatuses({ ...activityCtx(dry), upriverGageFt: 3.0 });
    const wetV = riverWideActivityStatuses({ ...activityCtx(soaking), upriverGageFt: 3.0 });
    const by = (v: typeof dryV, slug: string) => v.find((a) => a.slug === slug);
    expect(by(dryV, 'swimming')?.status).toBe('safe');
    expect(by(wetV, 'swimming')).toMatchObject({ status: 'deny' });
    expect(by(wetV, 'swimming')?.baseReason).toMatch(/0\.6" rain in 48 h/);
    expect(by(wetV, 'hiking')?.status).toBe(by(dryV, 'hiking')?.status);
  });

  it('location cards: the per-location activity list shows the hold', () => {
    const acts = (rain: RainHour[]) => {
      const context = activityCtx(rain);
      return computeLocationActivities({
        locationActivities: [{ min_age_override: null, activity: { slug: 'swim', name: 'Swimming', min_age: 0 } }],
        ageBucket: 'none',
        context,
        riverwideVerdicts: riverWideActivityStatuses({ ...context, upriverGageFt: 3.0 }),
      });
    };
    expect(acts(dry)[0].status).toBe('safe');
    expect(acts(soaking)[0]).toMatchObject({ status: 'deny' });
    expect(acts(soaking)[0].note).toMatch(/rain in 48 h/);
  });

  it('card status: a swim spot reads "Recent rain" caution; a hike-only spot does not', () => {
    const status = (rain: RainHour[], slugs: string[]) => {
      const m = ctxFor(rain);
      return combinedLocationStatus({
        metro: { gageFt: 3.0, precip48hIn: m.rain48hIn },
        advisories: [], locationId: 'x', locationSlug: 'pony-pasture',
        activitySlugs: slugs, water: m.water, cold: m.cold.tier, coldKind: m.cold.kind,
      });
    };
    expect(status(dry, ['swim', 'hike']).status).toBe('safe');
    expect(status(soaking, ['swim', 'hike'])).toMatchObject({ status: 'caution', label: 'Recent rain' });
    expect(status(soaking, ['hike']).status).toBe('safe');
  });

  it('swim tile: "recommended" when dry, "avoid" after a soaking (swim and wade both held)', () => {
    expect(swimToday(activityContextFor(ctxFor(dry), {
      ageBucket: 'none', gageFt: 3.0, locationSlug: '', activitySlugs: ['swim', 'wade'],
      activeCSOAdvisory: false, hasCurrentWaterQuality: true,
    })).status).toBe('recommended');
    const wet = swimToday(activityContextFor(ctxFor(soaking), {
      ageBucket: 'none', gageFt: 3.0, locationSlug: '', activitySlugs: ['swim', 'wade'],
      activeCSOAdvisory: false, hasCurrentWaterQuality: true,
    }));
    expect(wet.status).toBe('avoid');
    expect(wet.primaryReason).toMatch(/rain in 48 h/);
  });

  it('forecast day: tomorrow keeps the hold, day +3 does not (measured rain ages out)', () => {
    expect(ctxFor(soaking, '2026-07-16').rain48hIn).toBe(0.6);
    expect(ctxFor(soaking, '2026-07-18').rain48hIn).toBe(0);
  });

  it('metro AI baseline + hashes: the hold flips the verdict signature and the cache key', () => {
    const base = {
      date: DATE, ageBucket: 'none',
      metroState: {
        upriver: { gageFt: 3.0, dischargeCfs: 1100, waterTempF: 76, fetchedAt: null },
        downriver: { gageFt: 0.4, dischargeCfs: null, waterTempF: null, fetchedAt: null },
        lastUpdatedAt: null,
      },
      activeAdvisoryHeadlines: [], airTempF: 80, mode: 'observed', forecastConfidence: null, daysOut: 0,
      activeCSOAdvisory: false, activeClosures: [],
    } as unknown as MetroSummaryInput;
    const dryIn = { ...base, rain48hIn: ctxFor(dry).rain48hIn };
    const wetIn = { ...base, rain48hIn: ctxFor(soaking).rain48hIn };
    expect(metroActivityBaseline(dryIn).find((a) => a.slug === 'swimming')?.status).toBe('safe');
    expect(metroActivityBaseline(wetIn).find((a) => a.slug === 'swimming')?.status).toBe('deny');
    expect(computeMetroHashForTest(dryIn)).not.toBe(computeMetroHashForTest(wetIn));

    // Crossing the 0.5" trigger inside ONE quantization bucket (0.49 vs 0.50 both round to 0.5)
    // must still bust the cache — the verdict signature, not the quantized rain, carries it.
    expect(computeMetroHashForTest({ ...base, rain48hIn: 0.49 }))
      .not.toBe(computeMetroHashForTest({ ...base, rain48hIn: 0.5 }));
  });

  it('location AI hash: the statuses the narrative was written under include the rain hold', () => {
    const verdicts = (rain: RainHour[]) => {
      const context = activityCtx(rain);
      return computeLocationActivities({
        locationActivities: [{ min_age_override: null, activity: { slug: 'swim', name: 'Swimming', min_age: 0 } }],
        ageBucket: 'none', context,
        riverwideVerdicts: riverWideActivityStatuses({ ...context, upriverGageFt: 3.0 }),
      }).map((a) => ({ slug: a.slug, status: a.status, baseReason: a.note }));
    };
    const input = (rain: RainHour[]) => ({
      date: DATE, mode: 'observed', daysOut: 0, locationSlug: 'pony-pasture', ageBucket: 'none',
      gageFt: 3.0, dischargeCfs: 1100, waterTempF: 76, airTempF: 80, precip24hIn: 0,
      activeAdvisoryHeadlines: [], deterministicActivities: verdicts(rain),
    }) as unknown as InterpretLocationInput;
    expect(computeLocationHashForTest(input(dry))).not.toBe(computeLocationHashForTest(input(soaking)));
  });
});
