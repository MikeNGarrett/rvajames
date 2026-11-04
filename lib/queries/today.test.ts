import { describe, it, expect } from 'vitest';
import { buildAdvisoryDateFilter, computeWaterQualityBadge } from './today';
import { waterQualityState } from '@/lib/safety/water-quality-season';

// ── buildAdvisoryDateFilter ───────────────────────────────────────────────────
//
// Covers the "observed-mode (today)", "forecast-within-window (+1/+2 day)", and
// "month-boundary rollover" cases specified in sub-goal 94.
//
// The filter ensures:
//   effective_from < ET-midnight-of-next-day
//   effective_to   > ET-midnight-of-selected-day
//
// Bounds are UTC strings anchored to Eastern Time midnight, NOT UTC midnight.
// Richmond uses EDT (UTC-4) from the 2nd Sunday of March to the 1st Sunday of
// November (2026: Mar 8 – Nov 1), EST (UTC-5) otherwise.

describe('buildAdvisoryDateFilter', () => {
  it('observed today (2026-05-30): EDT → bounds at T04:00:00Z', () => {
    const f = buildAdvisoryDateFilter('2026-05-30');
    expect(f.fromLt).toBe('2026-05-31T04:00:00Z');
    expect(f.toGt).toBe('2026-05-30T04:00:00Z');
  });

  it('forecast day +1 (2026-05-31): EDT → T04:00:00Z', () => {
    const f = buildAdvisoryDateFilter('2026-05-31');
    expect(f.fromLt).toBe('2026-06-01T04:00:00Z');
    expect(f.toGt).toBe('2026-05-31T04:00:00Z');
  });

  it('forecast day +2 (2026-06-01): EDT → T04:00:00Z', () => {
    const f = buildAdvisoryDateFilter('2026-06-01');
    expect(f.fromLt).toBe('2026-06-02T04:00:00Z');
    expect(f.toGt).toBe('2026-06-01T04:00:00Z');
  });

  it('handles year-end rollover (2026-12-31): EST → T05:00:00Z', () => {
    const f = buildAdvisoryDateFilter('2026-12-31');
    expect(f.fromLt).toBe('2027-01-01T05:00:00Z');
    expect(f.toGt).toBe('2026-12-31T05:00:00Z');
  });

  it('handles leap-year day (2028-02-28): EST → T05:00:00Z, next day = 2028-02-29', () => {
    const f = buildAdvisoryDateFilter('2028-02-28');
    expect(f.fromLt).toBe('2028-02-29T05:00:00Z');
    expect(f.toGt).toBe('2028-02-28T05:00:00Z');
  });

  it('fromLt is exactly one ET-day ahead of toGt (non-DST-transition dates)', () => {
    // DST transition days (2026: Mar 8 = 23h, Nov 1 = 25h) are tested separately below.
    const dates = ['2026-01-01', '2026-03-14', '2026-09-30', '2026-11-03', '2026-11-15'];
    for (const d of dates) {
      const f = buildAdvisoryDateFilter(d);
      const toLt = new Date(f.fromLt).getTime();
      const toGt = new Date(f.toGt).getTime();
      expect(toLt - toGt).toBe(86_400_000); // exactly 24h
    }
  });

  it('DST fall-back day (2026-11-01): ET day is 25h — toGt uses EDT+4, fromLt uses EST+5', () => {
    // DST ended at 2:00 on Sun Nov 1 2026, so its midnight is EDT and Nov 2's is
    // EST. The filter spans the full 25-hour ET day.
    const f = buildAdvisoryDateFilter('2026-11-01');
    expect(f.toGt).toBe('2026-11-01T04:00:00Z');   // EDT midnight start
    expect(f.fromLt).toBe('2026-11-02T05:00:00Z');  // EST midnight start (25h later)
    const diff = new Date(f.fromLt).getTime() - new Date(f.toGt).getTime();
    expect(diff).toBe(90_000_000); // 25 hours in ms
  });

  it('the week after the 2026 fall back (Nov 2–7) is EST → T05:00:00Z on both bounds', () => {
    // Regression: the old "Mar 14 – Nov 7" approximation returned EDT (T04) here.
    for (const [d, next] of [['2026-11-03', '2026-11-04'], ['2026-11-07', '2026-11-08']]) {
      const f = buildAdvisoryDateFilter(d);
      expect(f.toGt).toBe(`${d}T05:00:00Z`);
      expect(f.fromLt).toBe(`${next}T05:00:00Z`);
    }
  });

  it('DST spring-forward day (2026-03-08): ET day is 23h — toGt uses EST+5, fromLt uses EDT+4', () => {
    const f = buildAdvisoryDateFilter('2026-03-08');
    expect(f.toGt).toBe('2026-03-08T05:00:00Z');   // EST midnight start
    expect(f.fromLt).toBe('2026-03-09T04:00:00Z');  // EDT midnight start (23h later)
    const diff = new Date(f.fromLt).getTime() - new Date(f.toGt).getTime();
    expect(diff).toBe(82_800_000); // 23 hours in ms
  });

  it('the week after the 2026 spring forward (Mar 9–13) is EDT → T04:00:00Z', () => {
    // Regression: the old approximation returned EST (T05) until Mar 14.
    const f = buildAdvisoryDateFilter('2026-03-10');
    expect(f.toGt).toBe('2026-03-10T04:00:00Z');
    expect(f.fromLt).toBe('2026-03-11T04:00:00Z');
  });
});

// ── computeWaterQualityBadge (bacteria season, cold-season plan P1.7) ────────

describe('computeWaterQualityBadge', () => {
  const reading = (daysOld: number, ecoli: number) => ({
    stationName: 'Pony Pasture', stationCode: 'J23', organization: 'JRA',
    collectedAt: new Date('2026-09-03T14:00:00Z'), daysOld,
    ecoliCfuPer100ml: ecoli, enterococciCfuPer100ml: null,
    ecoliAverage: null, enterococciAverage: null, waterTempF: null, airTempF: null,
    turbidity: null, salinity: null, siteConditions: null,
  });
  const badge = (r: ReturnType<typeof reading> | null, date: string, contact = true) =>
    computeWaterQualityBadge(r, waterQualityState(r ? { daysOld: r.daysOld } : null, date), contact);

  it('current sample → safe / caution as before', () => {
    expect(badge(reading(3, 80), '2026-07-15')?.status).toBe('safe');
    expect(badge(reading(3, 400), '2026-07-15')?.status).toBe('caution');
  });

  it('off-season, nothing current, water-contact location → untested (no old value)', () => {
    expect(badge(reading(61, 2419.6), '2026-11-03')).toEqual({ status: 'untested', ecoliCfuPer100ml: null });
    expect(badge(null, '2026-11-03')?.status).toBe('untested');
  });

  it('off-season at a trail-only location → no badge', () => {
    expect(badge(reading(61, 80), '2026-11-03', false)).toBeNull();
  });

  it('in season but late → no badge (not "untested")', () => {
    expect(badge(reading(20, 80), '2026-07-15')).toBeNull();
  });
});
