import { describe, it, expect } from 'vitest';
import {
  summarizeWeatherDays,
  parseWeatherDays,
  weatherDayFor,
  coldSignalForDay,
  type WeatherDaySummary,
} from './weather-days';

const day = (over: Partial<WeatherDaySummary> = {}): WeatherDaySummary => ({
  date: '2027-01-12', lowF: 35, highF: 50, feelsMinF: 30, feelsMaxF: 48,
  snowfallIn: 0, weatherCode: 3, freezingPrecip: false, snow: false, ...over,
});

describe('summarizeWeatherDays', () => {
  it('zips Open-Meteo daily arrays and flags freezing precip / snow by WMO code', () => {
    const out = summarizeWeatherDays({
      time: ['2027-01-12', '2027-01-13', '2027-01-14'],
      temperature_2m_min: [25, 28, null],
      temperature_2m_max: [40, 31, null],
      apparent_temperature_min: [18, 20, null],
      apparent_temperature_max: [36, 24, null],
      snowfall_sum: [0, 1.4, null],
      weather_code: [3, 73, 67],
    });
    expect(out.map((d) => d.date)).toEqual(['2027-01-12', '2027-01-13', '2027-01-14']);
    expect(out[0]).toMatchObject({ lowF: 25, highF: 40, freezingPrecip: false, snow: false });
    expect(out[1]).toMatchObject({ snow: true, snowfallIn: 1.4 });
    expect(out[2]).toMatchObject({ freezingPrecip: true, lowF: null });
  });
});

describe('parseWeatherDays / weatherDayFor', () => {
  it('reads a stored daily_summary and finds a date', () => {
    const days = parseWeatherDays([day(), day({ date: '2027-01-13' })]);
    expect(weatherDayFor(days, '2027-01-13')?.date).toBe('2027-01-13');
    expect(weatherDayFor(days, '2027-01-20')).toBeNull();
  });
  it('treats malformed or missing payloads as no data', () => {
    expect(parseWeatherDays(null)).toEqual([]);
    expect(parseWeatherDays([{ date: 'x' }])).toEqual([]);
  });
});

describe('coldSignalForDay (tiers from the forecast alone)', () => {
  it('a mild November day → nothing', () => {
    expect(coldSignalForDay(day({ lowF: 47, highF: 74, feelsMaxF: 73 }))).toBeNull();
  });

  it('cool but above freezing, feels ≤ 45 at midday → chilly (notes only, no banner)', () => {
    const s = coldSignalForDay(day({ lowF: 36, highF: 44, feelsMaxF: 41 }));
    expect(s).toMatchObject({ tier: 'chilly', message: '' });
  });

  it('hard frost overnight that thaws by day → frost', () => {
    const s = coldSignalForDay(day({ lowF: 27, highF: 48 }));
    expect(s?.tier).toBe('frost');
    expect(s?.message).toMatch(/low 27°F/);
    expect(s?.message).not.toMatch(/storm|shelter|lightning/i);
  });

  it('high stays at or below freezing → icy (stay away), winter kind', () => {
    expect(coldSignalForDay(day({ lowF: 20, highF: 31, feelsMaxF: 25 }))).toMatchObject({ tier: 'icy', kind: 'winter' });
  });

  it('measurable snow → icy even with a high above freezing', () => {
    expect(coldSignalForDay(day({ lowF: 30, highF: 35, snowfallIn: 0.4, snow: true, weatherCode: 71 })))
      .toMatchObject({ tier: 'icy', kind: 'winter' });
  });

  it('a few flurries with no accumulation stay out of "icy"', () => {
    expect(coldSignalForDay(day({ lowF: 34, highF: 40, snowfallIn: 0, weatherCode: 71, snow: true }))?.tier)
      .not.toBe('icy');
  });

  it('freezing rain → icy, ahead of everything but dangerous cold', () => {
    const s = coldSignalForDay(day({ lowF: 30, highF: 36, weatherCode: 67, freezingPrecip: true }));
    expect(s).toMatchObject({ tier: 'icy', kind: 'winter' });
    expect(s?.message).toMatch(/Freezing rain/);
  });

  it('feels ≤ 20°F at midday → icy (bitter cold kind)', () => {
    expect(coldSignalForDay(day({ lowF: 22, highF: 34, feelsMaxF: 19 }))).toMatchObject({ tier: 'icy', kind: 'cold' });
  });

  it('feels ≤ 10°F even at midday → severe (stay home)', () => {
    const s = coldSignalForDay(day({ lowF: 5, highF: 18, feelsMaxF: 8 }));
    expect(s).toMatchObject({ tier: 'severe', kind: 'cold' });
    expect(s?.message).toMatch(/Stay home/);
  });

  it('a cold dawn alone does not close the river (uses the midday feels-like)', () => {
    expect(coldSignalForDay(day({ lowF: 33, highF: 52, feelsMinF: 8, feelsMaxF: 50 }))).toBeNull();
  });

  it('detail line summarizes the forecast for the banner', () => {
    expect(coldSignalForDay(day({ lowF: 27.4, highF: 48.2, feelsMaxF: 46 }))?.detail)
      .toBe('Forecast low 27°F · high 48°F · feels like 46°F at midday');
  });

  it('no summary → null', () => {
    expect(coldSignalForDay(null)).toBeNull();
  });
});
