import { describe, it, expect } from 'vitest';
import { advisoryCoversDate } from './advisory-window';

describe('advisoryCoversDate (Richmond calendar days)', () => {
  // Freeze Warning issued Nov 19 afternoon; hazard 2 a.m. – 9 a.m. Nov 20 EST.
  const freeze = { effective_from: '2026-11-20T07:00:00Z', effective_to: '2026-11-20T14:00:00Z' };

  it('pins an alert to the day its hazard starts, not the day it was issued', () => {
    expect(advisoryCoversDate(freeze, '2026-11-19')).toBe(false);
    expect(advisoryCoversDate(freeze, '2026-11-20')).toBe(true);
    expect(advisoryCoversDate(freeze, '2026-11-21')).toBe(false);
  });

  it('a multi-day winter storm covers every day it spans', () => {
    const storm = { effective_from: '2027-01-24T23:00:00Z', effective_to: '2027-01-26T17:00:00Z' }; // Jan 24 6pm – Jan 26 noon EST
    expect(['2027-01-24', '2027-01-25', '2027-01-26'].map((d) => advisoryCoversDate(storm, d))).toEqual([true, true, true]);
    expect(advisoryCoversDate(storm, '2027-01-27')).toBe(false);
  });

  it('an alert ending exactly at midnight does not spill into the next day', () => {
    const a = { effective_from: '2026-11-20T12:00:00Z', effective_to: '2026-11-21T05:00:00Z' }; // ends 00:00 EST Nov 21
    expect(advisoryCoversDate(a, '2026-11-21')).toBe(false);
  });

  it('uses Eastern time across the DST change (Nov 1 2026)', () => {
    // 03:30Z Nov 2 = 22:30 EST Nov 1
    expect(advisoryCoversDate({ effective_from: '2026-11-02T03:30:00Z' }, '2026-11-01')).toBe(true);
  });

  it('missing bounds are open-ended (older rows behave as before)', () => {
    expect(advisoryCoversDate({}, '2026-11-20')).toBe(true);
    expect(advisoryCoversDate({ effective_to: null }, '2030-01-01')).toBe(true);
  });
});
