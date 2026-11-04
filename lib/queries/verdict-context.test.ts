import { describe, it, expect } from 'vitest';
import { advisoriesForDate, buildMetroVerdictContext, activityContextFor } from './verdict-context';
import type { WeatherDaySummary } from '@/lib/safety/weather-days';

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
