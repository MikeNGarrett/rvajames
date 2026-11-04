import { describe, it, expect } from 'vitest';
import {
  AGE_CLASSES,
  COLD_ACTIVITIES,
  COLD_BANDS,
  COLD_SEASON,
  ageClassFor,
  coldActivityFor,
  coldAirZone,
  coldApparentPenalty,
  coldWaterVerdict,
  resolveWater,
  waterBandForTemp,
  isImmersionActivity,
  isWaterEdgeActivity,
  type ActivityStatus,
  formatWaterTempF,
} from './cold-season';

const STRICTNESS: Record<ActivityStatus, number> = { safe: 0, caution: 1, deny: 2 };

describe('waterBandForTemp — band edges (NCCWS)', () => {
  it.each([
    [75, 'warm'], [70, 'warm'], [69.9, 'cool'], [60, 'cool'],
    [59.9, 'cold'], [50, 'cold'], [49.9, 'frigid'], [33, 'frigid'],
  ])('%s°F → %s', (t, band) => {
    expect(waterBandForTemp(t)).toBe(band);
  });
});

describe('resolveWater', () => {
  it('a reading wins over the month default', () => {
    expect(resolveWater(72, '2026-01-15')).toEqual({ band: 'warm', tempF: 72, source: 'reading' });
  });
  it('null reading falls back to the month default', () => {
    expect(resolveWater(null, '2026-01-15')).toEqual({ band: 'frigid', tempF: null, source: 'season' });
    expect(resolveWater(null, '2026-11-03').band).toBe('cold');
    expect(resolveWater(null, '2026-10-03').band).toBe('cool');
  });
  it('null reading in a warm-season month stays unknown', () => {
    expect(resolveWater(null, '2026-07-04')).toEqual({ band: null, tempF: null, source: 'none' });
  });
});

describe('coldSeason matrix', () => {
  it('is exhaustive: every activity × cold band × age class is defined', () => {
    for (const a of COLD_ACTIVITIES) {
      for (const b of COLD_BANDS) {
        for (const c of AGE_CLASSES) {
          expect(['safe', 'caution', 'deny']).toContain(COLD_SEASON.matrix[a][b][c]);
        }
      }
    }
  });

  it('is monotonic in temperature: colder is never less strict', () => {
    for (const a of COLD_ACTIVITIES) {
      for (const c of AGE_CLASSES) {
        const s = COLD_BANDS.map((b) => STRICTNESS[COLD_SEASON.matrix[a][b][c]]);
        expect(s[1]).toBeGreaterThanOrEqual(s[0]);
        expect(s[2]).toBeGreaterThanOrEqual(s[1]);
      }
    }
  });

  it('is monotonic in age: younger is never less strict', () => {
    for (const a of COLD_ACTIVITIES) {
      for (const b of COLD_BANDS) {
        const s = AGE_CLASSES.map((c) => STRICTNESS[COLD_SEASON.matrix[a][b][c]]);
        for (let i = 1; i < s.length; i++) expect(s[i - 1]).toBeGreaterThanOrEqual(s[i]);
      }
    }
  });
});

describe('coldWaterVerdict', () => {
  const at = (t: number) => resolveWater(t, '2026-11-03');

  it('Nov 3 regression: 60.3°F denies swimming for kids, cautions adults', () => {
    expect(coldWaterVerdict('swimming', at(60.3), '6-9')?.status).toBe('deny');
    expect(coldWaterVerdict('swim', at(60.3), '10-13')?.status).toBe('deny');
    expect(coldWaterVerdict('swim', at(60.3), '14+')?.status).toBe('caution');
    expect(coldWaterVerdict('swim', at(60.3), 'none')?.status).toBe('caution');
    expect(coldWaterVerdict('swim', at(60.3), '6-9')?.reason).toMatch(/too cold for kids to swim/);
  });

  it('cool water: kayak caution (dress for immersion), wade fine for 6+, caution under 6', () => {
    expect(coldWaterVerdict('kayaking-whitewater', at(65), '6-9')?.status).toBe('caution');
    expect(coldWaterVerdict('kayak-flatwater', at(65), 'none')?.reason).toMatch(/dress for immersion/);
    expect(coldWaterVerdict('wade', at(65), '6-9')?.status).toBe('safe');
    expect(coldWaterVerdict('wade', at(65), '3-5')?.status).toBe('caution');
  });

  it('cold water: swimming off for everyone, kayak needs immersion gear for teens/adults', () => {
    for (const age of ['0-2', '6-9', '14+', 'none'] as const) {
      expect(coldWaterVerdict('swim', at(55), age)?.status).toBe('deny');
    }
    expect(coldWaterVerdict('kayak-rapids', at(55), '10-13')?.status).toBe('deny');
    expect(coldWaterVerdict('kayak-rapids', at(55), '14+')?.reason).toMatch(/wetsuit or drysuit/);
  });

  it('frigid water: no water contact, kayak caution only for adults-only', () => {
    expect(coldWaterVerdict('wade', at(42), 'none')?.status).toBe('deny');
    expect(coldWaterVerdict('rock-hopping', at(42), 'none')?.status).toBe('deny');
    expect(coldWaterVerdict('kayak-rapids', at(42), '14+')?.status).toBe('deny');
    expect(coldWaterVerdict('kayak-rapids', at(42), 'none')?.status).toBe('caution');
    expect(coldWaterVerdict('fishing', at(42), 'none')?.status).toBe('caution');
  });

  it('warm or unknown water and dry-land activities impose nothing', () => {
    expect(coldWaterVerdict('swim', at(74), '0-2')).toBeNull();
    expect(coldWaterVerdict('swim', resolveWater(null, '2026-07-04'), '0-2')).toBeNull();
    expect(coldWaterVerdict('hiking', at(42), '0-2')).toBeNull();
    expect(coldWaterVerdict('rock-hop', at(65), '6-9')).toBeNull(); // safe cell, nothing to say
  });

  it('season-fallback water speaks in band words, never a number', () => {
    const v = coldWaterVerdict('swim', resolveWater(null, '2026-01-10'), 'none');
    expect(v?.status).toBe('deny');
    expect(v?.reason).toMatch(/dangerously cold this time of year/);
    expect(v?.reason).not.toMatch(/°F/);
  });
});

describe('activity vocabulary', () => {
  it('maps both slug vocabularies', () => {
    expect(coldActivityFor('swimming')).toBe('swim');
    expect(coldActivityFor('kayak-flatwater')).toBe('kayak');
    expect(coldActivityFor('hike')).toBeNull();
  });
  it('classifies immersion vs water-edge', () => {
    expect(isImmersionActivity('wade')).toBe(true);
    expect(isImmersionActivity('rock-hop')).toBe(false);
    expect(isWaterEdgeActivity('rock-hop')).toBe(true);
    expect(isWaterEdgeActivity('hike')).toBe(false);
  });
  it('age classes', () => {
    expect(ageClassFor('3-5')).toBe('young');
    expect(ageClassFor('none')).toBe('adult');
  });
});

describe('cold air', () => {
  it.each([
    [null, 'none'], [56, 'none'], [45, 'chilly'], [32, 'freezing'], [20, 'bitter'], [5, 'dangerous'],
  ])('feels-like %s → %s', (f, zone) => {
    expect(coldAirZone(f)).toBe(zone);
  });
  it('apparent penalty takes the largest applicable step only', () => {
    expect(coldApparentPenalty(40)).toBe(0);
    expect(coldApparentPenalty(30)).toBe(15);
    expect(coldApparentPenalty(20)).toBe(25);
    expect(coldApparentPenalty(0)).toBe(40);
  });
});

describe('formatWaterTempF — the number never contradicts the band', () => {
  it('rounds normally away from band edges', () => {
    expect(formatWaterTempF(60.3)).toBe('60°F');
    expect(formatWaterTempF(42.4)).toBe('42°F');
    expect(formatWaterTempF(75.6)).toBe('76°F');
  });
  it('keeps one decimal just under an edge (59.7°F is "very cold", not 60°F)', () => {
    expect(formatWaterTempF(59.7)).toBe('59.7°F');
    expect(formatWaterTempF(69.5)).toBe('69.5°F');
    expect(formatWaterTempF(49.96)).toBe('49.9°F');
  });
  it('live 2026-11-03 late reading: reason and band agree', () => {
    const v = coldWaterVerdict('swim', resolveWater(59.7, '2026-11-03'), '6-9');
    expect(v?.reason).toMatch(/^Water 59\.7°F — very cold/);
  });
});
