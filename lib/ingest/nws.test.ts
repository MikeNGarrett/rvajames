import { describe, it, expect, vi } from 'vitest';
import { buildOpenMeteoResult } from './nws';

/** Open-Meteo wall-clock hourly grid for `days` days from `start`. */
function grid(start: string, days: number): string[] {
  const [y, m, d] = start.split('-').map(Number);
  const out: string[] = [];
  for (let n = 0; n < days; n++) {
    const day = new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
    for (let h = 0; h < 24; h++) out.push(`${day}T${String(h).padStart(2, '0')}:00`);
  }
  return out;
}

// What the request now returns: past_days=2 + forecast_days=4 → 6 days,
// Nov 2 … Nov 7, with today = Wed Nov 4 (index 48 is today's midnight).
function response(opts: { withPrecip?: boolean; withDaily?: boolean } = {}) {
  const { withPrecip = true, withDaily = true } = opts;
  const time = grid('2026-11-02', 6);
  const n = time.length;
  const zeros = (v: number | null) => Array.from({ length: n }, () => v);
  const hourly: Record<string, unknown> = {
    time,
    uv_index: time.map((_, i) => i),            // index-valued so re-anchoring is visible
    relative_humidity_2m: zeros(50),
    wind_speed_10m: zeros(5),
    precipitation_probability: zeros(0),
    temperature_2m: zeros(48),
  };
  if (withPrecip) {
    hourly.precipitation = time.map((t) =>
      t === '2026-11-03T20:00' ? 0.6      // measured, yesterday evening
      : t === '2026-11-06T08:00' ? 1.4    // forecast
      : 0);
  }
  const days = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07'];
  const col = (v: number) => days.map(() => v);
  return {
    hourly,
    ...(withDaily ? {
      daily: {
        time: days,
        temperature_2m_min: col(40), temperature_2m_max: col(60),
        apparent_temperature_min: col(38), apparent_temperature_max: col(58),
        snowfall_sum: col(0), weather_code: col(3),
      },
    } : {}),
  };
}

// Wed 2026-11-04 09:30 EST
const NOW = new Date('2026-11-04T14:30:00Z');

describe('buildOpenMeteoResult — past_days=2 re-anchoring + measured rain (#51)', () => {
  it('stores today\'s 24 hours (not the two prepended past days)', () => {
    const r = buildOpenMeteoResult(response(), NOW)!;
    expect(r.hourly).toHaveLength(24);
    expect(r.hourly[0].time).toBe('2026-11-04T00:00');
    expect(r.hourly[0].uv).toBe(48); // index 48 of the 6-day array
    expect(r.hourly[23].time).toBe('2026-11-04T23:00');
  });

  it('keeps the daily summary starting today (no past days)', () => {
    const r = buildOpenMeteoResult(response(), NOW)!;
    expect(r.daily.map((d) => d.date)).toEqual(['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07']);
  });

  it('totals measured rain only: yesterday evening counts, Friday\'s forecast does not', () => {
    const r = buildOpenMeteoResult(response(), NOW)!;
    expect(r.rain48hIn).toBe(0.6);
    expect(r.rainHours).toEqual([{ time: '2026-11-03T20:00', inches: 0.6 }]);
  });

  it('a missing precipitation array costs only the rain hold (null total, no hours)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = buildOpenMeteoResult(response({ withPrecip: false }), NOW)!;
    expect(r.rain48hIn).toBeNull();
    expect(r.rainHours).toEqual([]);
    expect(r.hourly).toHaveLength(24);
    expect(r.daily).toHaveLength(4);
    warn.mockRestore();
  });

  it('a missing daily block still yields hourly + rain', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = buildOpenMeteoResult(response({ withDaily: false }), NOW)!;
    expect(r.daily).toEqual([]);
    expect(r.rain48hIn).toBe(0.6);
    warn.mockRestore();
  });

  it('returns null for an unparseable response', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(buildOpenMeteoResult({ nope: true }, NOW)).toBeNull();
    warn.mockRestore();
  });

  it('computes "today" in Eastern time even when UTC has already rolled over', () => {
    // 2026-11-05T03:30Z = Wed Nov 4 22:30 EST — still Nov 4.
    const r = buildOpenMeteoResult(response(), new Date('2026-11-05T03:30:00Z'))!;
    expect(r.hourly[0].time).toBe('2026-11-04T00:00');
  });
});
