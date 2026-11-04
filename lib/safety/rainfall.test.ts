import { describe, it, expect } from 'vitest';
import { observedRainHours, parseRainHours, rain48hFor, totalRainIn, type RainHour } from './rainfall';

/** Open-Meteo's America/New_York hourly grid: one wall-clock label per hour, no repeats. */
function wallClockGrid(startDay: string, days: number, skipHours: string[] = []): string[] {
  const out: string[] = [];
  const [y, m, d] = startDay.split('-').map(Number);
  for (let n = 0; n < days; n++) {
    const day = new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
    for (let h = 0; h < 24; h++) {
      const label = `${day}T${String(h).padStart(2, '0')}:00`;
      if (!skipHours.includes(label)) out.push(label);
    }
  }
  return out;
}

const hrs = (rows: Array<[string, number]>): RainHour[] => rows.map(([time, inches]) => ({ time, inches }));

describe('observedRainHours — which Open-Meteo hours count as measured', () => {
  it('keeps hours stamped ≤ now and drops forecast hours from the same array', () => {
    const time = wallClockGrid('2026-11-02', 6);
    const precip = time.map((t) =>
      t === '2026-11-03T20:00' ? 0.6   // yesterday evening — measured
      : t === '2026-11-06T08:00' ? 0.7 // Friday — forecast
      : 0);
    // Wed 2026-11-04 09:30 EST
    const now = new Date('2026-11-04T14:30:00Z');
    const hours = observedRainHours(time, precip, now);
    expect(totalRainIn(hours)).toBe(0.6);
    expect(hours.every((h) => h.time <= '2026-11-04T09:00')).toBe(true);
  });

  it('an hour is stamped as the hour ENDING at that time: 09:00 counts at 09:30, 10:00 does not', () => {
    const time = ['2026-11-04T09:00', '2026-11-04T10:00'];
    const now = new Date('2026-11-04T14:30:00Z'); // 09:30 EST
    expect(observedRainHours(time, [0.2, 0.9], now)).toEqual([{ time: '2026-11-04T09:00', inches: 0.2 }]);
  });

  it('keeps only hours that had rain', () => {
    const now = new Date('2026-11-04T14:30:00Z');
    expect(observedRainHours(['2026-11-04T07:00', '2026-11-04T08:00'], [0, 0.05], now))
      .toEqual([{ time: '2026-11-04T08:00', inches: 0.05 }]);
  });

  it('skips null readings (unknown is not rain)', () => {
    const now = new Date('2026-11-04T14:30:00Z');
    const hours = observedRainHours(['2026-11-04T08:00', '2026-11-04T09:00'], [null, 0.1], now);
    expect(hours).toEqual([{ time: '2026-11-04T09:00', inches: 0.1 }]);
  });
});

describe('observedRainHours — DST-safe 48 h windows', () => {
  it('fall back (Nov 1 2026, a 25 h day): window is 48 REAL hours, by label', () => {
    // Open-Meteo has 24 labels for Nov 1 even though 25 real hours elapse.
    const time = wallClockGrid('2026-10-30', 6);
    const precip = time.map(() => 0.01);
    const now = new Date('2026-11-02T15:00:00Z'); // Mon 10:00 EST
    const hours = observedRainHours(time, precip, now);
    // now − 48 h = Sat Oct 31 11:00 EDT → keep (Oct 31 12:00 … Nov 2 10:00]
    expect(hours[0].time).toBe('2026-10-31T12:00');
    expect(hours.at(-1)!.time).toBe('2026-11-02T10:00');
    // 12 (Oct 31) + 24 (Nov 1) + 11 (Nov 2) labels: 47 labels span 48 real hours
    // because the grid has no repeated 01:00.
    expect(hours).toHaveLength(47);
  });

  it('spring forward (Mar 14 2027, a 23 h day): 48 labels span 48 real hours, no 02:00 label', () => {
    const time = wallClockGrid('2027-03-12', 5, ['2027-03-14T02:00']);
    const precip = time.map(() => 0.01);
    const now = new Date('2027-03-15T14:00:00Z'); // Mon 10:00 EDT
    const hours = observedRainHours(time, precip, now);
    // now − 48 h = Sat Mar 13 09:00 EST → keep (Mar 13 10:00 … Mar 15 10:00]
    expect(hours[0].time).toBe('2027-03-13T10:00');
    expect(hours.at(-1)!.time).toBe('2027-03-15T10:00');
    expect(hours).toHaveLength(48);
  });

  it('an ordinary mid-summer window is exactly 48 hours', () => {
    const time = wallClockGrid('2026-07-10', 6);
    const hours = observedRainHours(time, time.map(() => 0.01), new Date('2026-07-14T18:20:00Z'));
    expect(hours).toHaveLength(48);
  });

  it('is independent of the server timezone (Workers run in UTC): 03:30Z is still the prior ET evening', () => {
    const time = wallClockGrid('2026-07-10', 4);
    const precip = time.map((t) => (t === '2026-07-12T23:00' ? 0.8 : 0));
    // 2026-07-13T03:30Z = Sun Jul 12 23:30 EDT → the 23:00 hour is measured
    expect(totalRainIn(observedRainHours(time, precip, new Date('2026-07-13T03:30:00Z')))).toBe(0.8);
  });
});

describe('rain48hFor — the number the verdicts use', () => {
  // Wed 2026-11-04 09:30 EST
  const now = new Date('2026-11-04T14:30:00Z');
  const hours = hrs([
    ['2026-11-02T14:00', 0.3],  // 43.5 h ago
    ['2026-11-03T20:00', 0.6],  // yesterday evening
  ]);

  it('today: everything measured in the last 48 h', () => {
    expect(rain48hFor(hours, '2026-11-04', now)).toBe(0.9);
  });

  it('drops hours older than 48 h', () => {
    expect(rain48hFor(hrs([['2026-11-02T09:00', 2]]), '2026-11-04', now)).toBe(0);
    expect(rain48hFor(hrs([['2026-11-02T10:00', 2]]), '2026-11-04', now)).toBe(2);
  });

  it('a forecast day windows to its own noon, counting only measured rain — the hold decays', () => {
    expect(rain48hFor(hours, '2026-11-05', now)).toBe(0.6);  // Thu noon − 48 h = Tue noon: Mon 14:00 is out, Tue 20:00 is in
    expect(rain48hFor(hours, '2026-11-06', now)).toBe(0);    // Fri noon − 48 h = Wed noon: nothing measured yet in it
  });

  it('never counts forecast rain, even for a day with a soaking in the forecast', () => {
    expect(rain48hFor(hours, '2026-11-07', now)).toBe(0);
  });

  it('a Wednesday-morning soaking holds today and tomorrow, then ages out by Friday noon', () => {
    const soak = hrs([['2026-11-04T09:00', 1.2]]);
    expect(rain48hFor(soak, '2026-11-04', now)).toBe(1.2);
    expect(rain48hFor(soak, '2026-11-05', now)).toBe(1.2);
    expect(rain48hFor(soak, '2026-11-06', now)).toBe(0);   // Fri noon − 48 h = Wed noon; Wed 09:00 is before it
  });

  it('no data reads as 0, never NaN', () => {
    expect(rain48hFor([], '2026-11-04', now)).toBe(0);
  });

  it('sums without float noise', () => {
    const h = hrs([['2026-11-04T07:00', 0.1], ['2026-11-04T08:00', 0.2]]);
    expect(rain48hFor(h, '2026-11-04', now)).toBe(0.3);
  });

  it('forecast windows use the right noon in EDT too', () => {
    const edtNow = new Date('2026-10-14T14:30:00Z'); // Wed 10:30 EDT
    const h = hrs([['2026-10-13T13:00', 0.5], ['2026-10-12T13:00', 0.5]]);
    // Thu Oct 15 noon EDT − 48 h = Tue Oct 13 noon: keeps Tue 13:00, drops Mon 13:00
    expect(rain48hFor(h, '2026-10-15', edtNow)).toBe(0.5);
  });
});

describe('parseRainHours', () => {
  it('round-trips stored hours and treats malformed JSON as no data', () => {
    expect(parseRainHours([{ time: '2026-11-04T09:00', inches: 0.2 }])).toEqual([{ time: '2026-11-04T09:00', inches: 0.2 }]);
    expect(parseRainHours(undefined)).toEqual([]);
    expect(parseRainHours([{ time: 'x', inches: 1 }])).toEqual([]);
    expect(parseRainHours([{ time: '2026-11-04T09:00', inches: -1 }])).toEqual([]);
  });
});
