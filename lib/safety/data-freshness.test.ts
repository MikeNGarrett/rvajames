import { describe, it, expect } from 'vitest';
import { isFresh, currentGaugeValues } from './data-freshness';

const NOW = new Date('2026-12-01T15:00:00Z');
const row = (fetched_at: string) => ({ gage_ft: 3.4, discharge_cfs: 1200, water_temp_f: 48.2, fetched_at });

describe('isFresh', () => {
  it('within / past the window; missing or garbage timestamps are not fresh', () => {
    expect(isFresh('2026-12-01T13:00:00Z', 3, NOW)).toBe(true);
    expect(isFresh('2026-12-01T11:59:00Z', 3, NOW)).toBe(false);
    expect(isFresh(null, 3, NOW)).toBe(false);
    expect(isFresh('not a date', 3, NOW)).toBe(false);
  });
});

describe('currentGaugeValues', () => {
  it('a recent row passes through', () => {
    expect(currentGaugeValues(row('2026-12-01T14:45:00Z'), NOW)).toEqual({ gageFt: 3.4, dischargeCfs: 1200, waterTempF: 48.2 });
  });

  it('a row older than 3 h: level and flow unavailable; temperature kept until 12 h', () => {
    expect(currentGaugeValues(row('2026-12-01T10:00:00Z'), NOW)).toEqual({ gageFt: null, dischargeCfs: null, waterTempF: 48.2 });
    expect(currentGaugeValues(row('2026-11-30T20:00:00Z'), NOW)).toEqual({ gageFt: null, dischargeCfs: null, waterTempF: null });
  });

  it('no row at all → all unavailable (never 0)', () => {
    expect(currentGaugeValues(null, NOW)).toEqual({ gageFt: null, dischargeCfs: null, waterTempF: null });
  });
});
