import { describe, it, expect } from 'vitest';
import {
  addDaysToIso,
  formatRichmondOffsetSuffix,
  formatSelectedDate,
  richmondUtcOffset,
  richmondUtcOffsetAt,
  richmondUtcOffsetForLocal,
} from './date-tz';

// US DST transitions for the years under test. DST starts at 2:00 EST on the
// second Sunday of March (07:00Z) and ends at 2:00 EDT on the first Sunday of
// November (06:00Z).
//
//   2025: Mar 9  → Nov 2
//   2026: Mar 8  → Nov 1
//   2027: Mar 14 → Nov 7   (coincides with the old "Mar 14 – Nov 7" approximation)
const TRANSITIONS = [
  { year: 2025, springForward: '2025-03-09', fallBack: '2025-11-02' },
  { year: 2026, springForward: '2026-03-08', fallBack: '2026-11-01' },
  { year: 2027, springForward: '2027-03-14', fallBack: '2027-11-07' },
] as const;

/**
 * Independent reference: the US rule computed by hand (no Intl), used to
 * cross-check the Intl-backed helpers hour by hour.
 */
function nthSundayOfMonth(year: number, monthIdx: number, n: number): number {
  const firstWeekday = new Date(Date.UTC(year, monthIdx, 1)).getUTCDay();
  return 1 + ((7 - firstWeekday) % 7) + 7 * (n - 1);
}
function referenceOffsetAt(utcMs: number): 4 | 5 {
  const year  = new Date(utcMs).getUTCFullYear();
  const start = Date.UTC(year, 2, nthSundayOfMonth(year, 2, 2), 7);  // 2:00 EST
  const end   = Date.UTC(year, 10, nthSundayOfMonth(year, 10, 1), 6); // 2:00 EDT
  return utcMs >= start && utcMs < end ? 4 : 5;
}

describe('reference rule sanity', () => {
  it('computes the known transition dates', () => {
    for (const { year, springForward, fallBack } of TRANSITIONS) {
      expect(`${year}-03-${String(nthSundayOfMonth(year, 2, 2)).padStart(2, '0')}`).toBe(springForward);
      expect(`${year}-11-${String(nthSundayOfMonth(year, 10, 1)).padStart(2, '0')}`).toBe(fallBack);
    }
  });
});

// ── richmondUtcOffsetAt (instant → offset) ────────────────────────────────────

describe('richmondUtcOffsetAt', () => {
  it.each(TRANSITIONS)('$year: flips to EDT at exactly 2:00 EST on $springForward', ({ springForward }) => {
    expect(richmondUtcOffsetAt(new Date(`${springForward}T06:59:59Z`))).toBe(5); // 1:59:59 EST
    expect(richmondUtcOffsetAt(new Date(`${springForward}T07:00:00Z`))).toBe(4); // 3:00:00 EDT
  });

  it.each(TRANSITIONS)('$year: flips to EST at exactly 2:00 EDT on $fallBack', ({ fallBack }) => {
    expect(richmondUtcOffsetAt(new Date(`${fallBack}T05:59:59Z`))).toBe(4); // 1:59:59 EDT
    expect(richmondUtcOffsetAt(new Date(`${fallBack}T06:00:00Z`))).toBe(5); // 1:00:00 EST
  });

  it('ignores sub-second precision', () => {
    expect(richmondUtcOffsetAt(new Date('2026-11-01T05:59:59.999Z'))).toBe(4);
    expect(richmondUtcOffsetAt(new Date('2026-03-08T07:00:00.001Z'))).toBe(4);
  });

  it('matches the hand-computed US rule for every hour of 2025–2027', () => {
    const from = Date.UTC(2025, 0, 1);
    const to   = Date.UTC(2028, 0, 1);
    const mismatches: string[] = [];
    for (let ms = from; ms < to; ms += 3_600_000) {
      // Probe both edges of each hour so the exact transition instants are covered.
      for (const probe of [ms, ms + 3_599_000]) {
        if (richmondUtcOffsetAt(new Date(probe)) !== referenceOffsetAt(probe)) {
          mismatches.push(new Date(probe).toISOString());
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});

// ── richmondUtcOffset (ET calendar date → offset at local midnight) ───────────

describe('richmondUtcOffset', () => {
  it('2026-11-03 (the day this bug was found) is EST', () => {
    expect(richmondUtcOffset('2026-11-03')).toBe(5);
  });

  it.each(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07'])(
    '%s is EST (−05:00) — the old approximation said EDT',
    (date) => {
      expect(richmondUtcOffset(date)).toBe(5);
    },
  );

  it.each(['2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13'])(
    '%s is EDT (−04:00) — the old approximation said EST',
    (date) => {
      expect(richmondUtcOffset(date)).toBe(4);
    },
  );

  it.each(TRANSITIONS)('$year spring forward ($springForward): day before/of → EST, day after → EDT', ({ springForward }) => {
    // Midnight on the transition day is still EST; the switch happens at 2:00.
    expect(richmondUtcOffset(addDaysToIso(springForward, -1))).toBe(5);
    expect(richmondUtcOffset(springForward)).toBe(5);
    expect(richmondUtcOffset(addDaysToIso(springForward, 1))).toBe(4);
  });

  it.each(TRANSITIONS)('$year fall back ($fallBack): day before/of → EDT, day after → EST', ({ fallBack }) => {
    // Midnight on the transition day is still EDT; the switch happens at 2:00.
    expect(richmondUtcOffset(addDaysToIso(fallBack, -1))).toBe(4);
    expect(richmondUtcOffset(fallBack)).toBe(4);
    expect(richmondUtcOffset(addDaysToIso(fallBack, 1))).toBe(5);
  });

  it('matches the hand-computed rule at local midnight for every day of 2025–2027', () => {
    const mismatches: string[] = [];
    for (let date = '2025-01-01'; date < '2028-01-01'; date = addDaysToIso(date, 1)) {
      const offset = richmondUtcOffset(date);
      const [y, m, d] = date.split('-').map(Number);
      // The instant this function claims is local midnight must actually be one.
      if (referenceOffsetAt(Date.UTC(y, m - 1, d, offset)) !== offset) mismatches.push(date);
    }
    expect(mismatches).toEqual([]);
  });

  it('falls back to EST for unparseable input instead of throwing', () => {
    expect(richmondUtcOffset('not-a-date')).toBe(5);
    expect(richmondUtcOffset('')).toBe(5);
  });
});

// ── richmondUtcOffsetForLocal (naive wall-clock time → offset) ────────────────

describe('richmondUtcOffsetForLocal', () => {
  it.each(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07'])(
    '%sT12:00 is −05:00',
    (date) => {
      expect(formatRichmondOffsetSuffix(richmondUtcOffsetForLocal(`${date}T12:00`))).toBe('-05:00');
    },
  );

  it.each(['2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13'])(
    '%sT12:00 is −04:00',
    (date) => {
      expect(formatRichmondOffsetSuffix(richmondUtcOffsetForLocal(`${date}T12:00`))).toBe('-04:00');
    },
  );

  describe.each(TRANSITIONS)('$year spring forward ($springForward)', ({ springForward: d }) => {
    it('before 2:00 is EST', () => {
      expect(richmondUtcOffsetForLocal(`${d}T00:00:00`)).toBe(5);
      expect(richmondUtcOffsetForLocal(`${d}T01:59:59`)).toBe(5);
    });
    it('the skipped hour 2:00–2:59 resolves as EST (shifts forward to 3:xx EDT)', () => {
      expect(richmondUtcOffsetForLocal(`${d}T02:00:00`)).toBe(5);
      expect(richmondUtcOffsetForLocal(`${d}T02:30:00`)).toBe(5);
      expect(richmondUtcOffsetForLocal(`${d}T02:59:59`)).toBe(5);
      expect(new Date(`${d}T02:30:00-05:00`).toISOString()).toBe(`${d}T07:30:00.000Z`); // = 3:30 EDT
    });
    it('3:00 onward is EDT', () => {
      expect(richmondUtcOffsetForLocal(`${d}T03:00:00`)).toBe(4);
      expect(richmondUtcOffsetForLocal(`${d}T23:59:59`)).toBe(4);
    });
  });

  describe.each(TRANSITIONS)('$year fall back ($fallBack)', ({ fallBack: d }) => {
    it('before 1:00 is EDT', () => {
      expect(richmondUtcOffsetForLocal(`${d}T00:00:00`)).toBe(4);
      expect(richmondUtcOffsetForLocal(`${d}T00:59:59`)).toBe(4);
    });
    it('the repeated hour 1:00–1:59 resolves to the earlier instant (EDT)', () => {
      expect(richmondUtcOffsetForLocal(`${d}T01:00:00`)).toBe(4);
      expect(richmondUtcOffsetForLocal(`${d}T01:30:00`)).toBe(4);
      expect(richmondUtcOffsetForLocal(`${d}T01:59:59`)).toBe(4);
    });
    it('2:00 onward is EST', () => {
      expect(richmondUtcOffsetForLocal(`${d}T02:00:00`)).toBe(5);
      expect(richmondUtcOffsetForLocal(`${d}T02:30:00`)).toBe(5);
      expect(richmondUtcOffsetForLocal(`${d}T23:59:59`)).toBe(5);
    });
  });

  it('round-trips: every existing wall-clock minute across both 2026 transition days maps back to itself', () => {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    const toLocal = (d: Date) => {
      const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
    };
    const failures: string[] = [];
    for (const day of ['2026-03-08', '2026-11-01']) {
      for (let min = 0; min < 24 * 60; min++) {
        const local = `${day}T${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
        if (day === '2026-03-08' && local >= `${day}T02:00` && local < `${day}T03:00`) continue; // gap
        const instant = new Date(`${local}:00${formatRichmondOffsetSuffix(richmondUtcOffsetForLocal(local))}`);
        if (toLocal(instant) !== local) failures.push(local);
      }
    }
    expect(failures).toEqual([]);
  });

  it('accepts date-only, space separator, missing seconds and fractional seconds', () => {
    expect(richmondUtcOffsetForLocal('2026-11-03')).toBe(5);
    expect(richmondUtcOffsetForLocal('2026-07-04 18:40:00')).toBe(4);
    expect(richmondUtcOffsetForLocal('2026-07-04T18:40')).toBe(4);
    expect(richmondUtcOffsetForLocal('2026-11-01T01:30:00.250')).toBe(4);
  });

  it('falls back to EST for unparseable input', () => {
    expect(richmondUtcOffsetForLocal('garbage')).toBe(5);
    expect(richmondUtcOffsetForLocal('2026-07-04T18:40:00Z')).toBe(5); // zoned input is not "local"
  });
});

// ── formatSelectedDate (uses the noon offset) ────────────────────────────────

describe('formatSelectedDate', () => {
  it('formats dates across both 2026 transitions without slipping a day', () => {
    expect(formatSelectedDate('2026-03-08')).toBe('Sunday, March 8');
    expect(formatSelectedDate('2026-03-13')).toBe('Friday, March 13');
    expect(formatSelectedDate('2026-11-01')).toBe('Sunday, November 1');
    expect(formatSelectedDate('2026-11-03')).toBe('Tuesday, November 3');
  });
});
