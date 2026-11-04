import { describe, it, expect } from 'vitest';
import { combineVerdicts, ACTIVITY_ORDER, type Contribution } from './combine';

type A = (typeof ACTIVITY_ORDER)[number];
const c = (status: A, source: Contribution<A>['source'], reason = `${source}:${status}`): Contribution<A> =>
  ({ status, source, reason });

describe('combineVerdicts', () => {
  it('worst status wins regardless of order', () => {
    const r = combineVerdicts([c('safe', 'gage'), c('deny', 'cold-water'), c('caution', 'water-quality')], ACTIVITY_ORDER);
    expect(r.status).toBe('deny');
    expect(r.reason).toBe('cold-water:deny');
  });

  it('at equal status the higher-precedence source supplies the reason', () => {
    // storm + frigid water: both deny — the storm explains it
    expect(combineVerdicts([c('deny', 'cold-water'), c('deny', 'storm')], ACTIVITY_ORDER).reason).toBe('storm:deny');
    // CSO + cold water: both deny — the CSO explains it
    expect(combineVerdicts([c('deny', 'cold-water'), c('deny', 'water-quality')], ACTIVITY_ORDER).reason).toBe('water-quality:deny');
  });

  it('a caution can never shadow a deny (the old else-if bug)', () => {
    const r = combineVerdicts([c('safe', 'gage'), c('caution', 'gage'), c('deny', 'cold-water')], ACTIVITY_ORDER);
    expect(r.status).toBe('deny');
  });

  it('the reason always comes from a contribution at the final status', () => {
    const r = combineVerdicts([c('caution', 'cold-water', 'cold'), c('safe', 'gage', 'Gage 3.1 ft — normal range')], ACTIVITY_ORDER);
    expect(r.status).toBe('caution');
    expect(r.reason).toBe('cold');
  });

  it('throws on empty input', () => {
    expect(() => combineVerdicts([], ACTIVITY_ORDER)).toThrow();
  });
});
