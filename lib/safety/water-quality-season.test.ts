import { describe, it, expect } from 'vitest';
import {
  memorialDay,
  laborDay,
  samplingSeason,
  waterQualityState,
  hasCurrentWaterQuality,
  formatSeasonDate,
  metroWaterQualityStatus,
} from './water-quality-season';

describe('season boundaries', () => {
  it.each([
    [2026, '2026-05-25', '2026-09-07'],
    [2027, '2027-05-31', '2027-09-06'], // May 31 is itself a Monday
    [2025, '2025-05-26', '2025-09-01'], // Sep 1 is itself a Monday
    [2028, '2028-05-29', '2028-09-04'],
  ])('%i: Memorial Day %s, Labor Day %s', (y, md, ld) => {
    expect(memorialDay(y)).toBe(md);
    expect(laborDay(y)).toBe(ld);
  });
});

describe('samplingSeason', () => {
  it('in season between the holidays, inclusive', () => {
    expect(samplingSeason('2026-05-25').inSeason).toBe(true);
    expect(samplingSeason('2026-07-04').inSeason).toBe(true);
    expect(samplingSeason('2026-09-07').inSeason).toBe(true);
  });
  it('off season outside them, pointing at next Memorial Day', () => {
    expect(samplingSeason('2026-09-08')).toMatchObject({ inSeason: false, nextSeasonStart: '2027-05-31', lastSeasonEnd: '2026-09-07' });
    expect(samplingSeason('2026-11-03').nextSeasonStart).toBe('2027-05-31');
    expect(samplingSeason('2027-03-01')).toMatchObject({ inSeason: false, nextSeasonStart: '2027-05-31', lastSeasonEnd: '2026-09-07' });
    expect(samplingSeason('2026-05-24').inSeason).toBe(false);
  });
});

describe('waterQualityState', () => {
  it('a sample 4 days after Labor Day still counts as fresh (late-trailing data is real)', () => {
    const s = waterQualityState({ daysOld: 0 }, '2026-09-11');
    expect(s.kind).toBe('fresh');
    expect(hasCurrentWaterQuality(s)).toBe(true);
  });
  it('8–14 days is recent', () => {
    expect(waterQualityState({ daysOld: 10 }, '2026-07-10').kind).toBe('recent');
  });
  it('stale in season → stale-in-season; stale off season → off-season', () => {
    expect(waterQualityState({ daysOld: 21 }, '2026-07-20').kind).toBe('stale-in-season');
    const off = waterQualityState({ daysOld: 61 }, '2026-11-03');
    expect(off.kind).toBe('off-season');
    expect(off.nextSeasonStart).toBe('2027-05-31');
    expect(hasCurrentWaterQuality(off)).toBe(false);
  });
  it('no sample at all', () => {
    expect(waterQualityState(null, '2026-06-01').kind).toBe('stale-in-season');
    expect(waterQualityState(null, '2026-12-01').kind).toBe('off-season');
  });
});

describe('formatSeasonDate', () => {
  it('formats without time-zone drift', () => {
    expect(formatSeasonDate('2027-05-31')).toBe('May 31, 2027');
  });
});

describe('metroWaterQualityStatus (Richmond "Quality" strip)', () => {
  const sample = (daysOld: number, ecoli: number | null) => ({ daysOld, ecoli, entero: null });

  it('caution when any current sample exceeds the VDH max', () => {
    expect(metroWaterQualityStatus([sample(3, 80), sample(3, 400)], '2026-07-15'))
      .toEqual({ status: 'caution', hasCurrent: true });
  });

  it('safe when current samples are all within the max', () => {
    expect(metroWaterQualityStatus([sample(3, 80), sample(10, 120)], '2026-07-15').status).toBe('safe');
  });

  it('off-season with nothing current → untested (not silence)', () => {
    expect(metroWaterQualityStatus([sample(61, 2419.6)], '2026-11-03'))
      .toEqual({ status: 'untested', hasCurrent: false });
  });

  it('in season with late results → null (say nothing rather than guess)', () => {
    expect(metroWaterQualityStatus([sample(20, 80)], '2026-07-15').status).toBeNull();
  });

  it('a late sample 4 days after Labor Day still counts', () => {
    expect(metroWaterQualityStatus([sample(4, 2419.6)], '2026-09-15').status).toBe('caution');
  });
});
