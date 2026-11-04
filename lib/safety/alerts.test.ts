import { describe, it, expect } from 'vitest';
import { classifyAlert, advisoryAppliesTo } from './alerts';

const g = (headline: string, severity = 'high') => ({ kind: 'general', severity, headline });

describe('classifyAlert', () => {
  it.each([
    ['Winter Storm Warning issued Jan 5 at 3:00PM EST', 'winter', 'warning'],
    ['Winter Storm Watch issued Jan 4', 'winter', 'watch'],
    ['Winter Weather Advisory issued Jan 5', 'winter', 'advisory'],
    ['Ice Storm Warning issued Feb 1', 'winter', 'warning'],
    ['Blizzard Warning issued', 'winter', 'warning'],
    ['Snow Squall Warning issued', 'winter', 'warning'],
    ['Freezing Fog Advisory issued', 'winter', 'advisory'],
    ['Extreme Cold Warning issued Jan 20', 'cold', 'warning'],
    ['Extreme Cold Watch issued Jan 19', 'cold', 'watch'],
    ['Cold Weather Advisory issued Jan 20', 'cold', 'advisory'],
    ['Wind Chill Advisory issued Jan 20 2024', 'cold', 'advisory'],
    ['Wind Chill Warning issued', 'cold', 'warning'],
    ['Freeze Warning issued Oct 28 at 2:10PM EDT', 'frost', 'warning'],
    ['Freeze Watch issued Oct 27', 'frost', 'watch'],
    ['Hard Freeze Warning issued', 'frost', 'warning'],
    ['Frost Advisory issued Oct 20', 'frost', 'advisory'],
    ['Extreme Heat Warning issued July 2', 'heat', 'warning'],
    ['Extreme Heat Watch issued July 1', 'heat', 'watch'],
    ['Severe Thunderstorm Warning issued', 'storm', 'warning'],
    ['Severe Thunderstorm Watch issued', 'storm', 'watch'],
    ['Tornado Warning', 'storm', 'warning'],
  ])('%s → %s/%s', (headline, family, level) => {
    expect(classifyAlert(g(headline))).toEqual({ family, level });
  });

  it('Heat Advisory is heat even at Moderate severity (21 missed in summer 2026)', () => {
    expect(classifyAlert(g('Heat Advisory issued July 14', 'moderate')).family).toBe('heat');
  });

  it('flood kinds classify by kind', () => {
    expect(classifyAlert({ kind: 'flood_warning', severity: 'high', headline: 'Flash Flood Warning' }))
      .toEqual({ family: 'flood', level: 'warning' });
    expect(classifyAlert({ kind: 'flood_watch', severity: 'high', headline: 'Flood Watch' }).level).toBe('watch');
  });

  it('non-weather kinds', () => {
    expect(classifyAlert({ kind: 'cso_overflow', severity: 'high', headline: 'CSO discharge at CSO 7' }).family).toBe('cso');
    expect(classifyAlert({ kind: 'water_quality', severity: 'high', headline: 'E. coli above limit' }).family).toBe('water-quality');
  });

  it('unknown Severe general alert keeps the conservative storm fallback; moderate is other', () => {
    expect(classifyAlert(g('Civil Danger Warning', 'extreme'))).toEqual({ family: 'storm', level: 'warning' });
    expect(classifyAlert(g('Special Weather Statement', 'moderate')).family).toBe('other');
    expect(classifyAlert(g('Wind Advisory', 'moderate')).family).toBe('other');
    expect(classifyAlert(g('Air Quality Alert', 'low')).family).toBe('other');
  });
});

describe('advisoryAppliesTo', () => {
  it('metro-wide advisories (no location_ids) apply everywhere', () => {
    expect(advisoryAppliesTo({ location_ids: [] }, 'loc-a')).toBe(true);
    expect(advisoryAppliesTo({}, 'loc-a')).toBe(true);
  });
  it('scoped advisories apply only to their locations', () => {
    expect(advisoryAppliesTo({ location_ids: ['loc-b'] }, 'loc-a')).toBe(false);
    expect(advisoryAppliesTo({ location_ids: ['loc-b'] }, 'loc-b')).toBe(true);
    expect(advisoryAppliesTo({ location_ids: ['loc-b'] }, null)).toBe(false);
  });
});
