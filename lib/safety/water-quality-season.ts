/**
 * James River Watch bacteria-sampling season.
 *
 * Volunteers sample weekly from Memorial Day (last Monday of May) through
 * Labor Day (first Monday of September). Outside that window there is no
 * current bacteria data — the site must say so rather than show last
 * season's final reading as if it were today's water.
 *
 * All dates are Richmond calendar dates (YYYY-MM-DD); arithmetic uses UTC
 * midnights so it's independent of the server's time zone.
 */

function isoOf(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function dayOfWeek(y: number, m: number, d: number): number {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday, 1 = Monday
}

/** Last Monday of May. */
export function memorialDay(year: number): string {
  const dow = dayOfWeek(year, 5, 31);
  const back = (dow - 1 + 7) % 7;
  return isoOf(year, 5, 31 - back);
}

/** First Monday of September. */
export function laborDay(year: number): string {
  const dow = dayOfWeek(year, 9, 1);
  const forward = (1 - dow + 7) % 7;
  return isoOf(year, 9, 1 + forward);
}

export interface SamplingSeason {
  inSeason:        boolean;
  /** Next Memorial Day on or after the date (the date's own season start when in season). */
  nextSeasonStart: string;
  /** Most recent Labor Day on or before the date (null before the first one computed). */
  lastSeasonEnd:   string;
}

export function samplingSeason(dateIso: string): SamplingSeason {
  const year = Number(dateIso.slice(0, 4));
  const start = memorialDay(year);
  const end = laborDay(year);
  const inSeason = dateIso >= start && dateIso <= end;
  return {
    inSeason,
    nextSeasonStart: dateIso < start ? start : inSeason ? start : memorialDay(year + 1),
    lastSeasonEnd:   dateIso > end ? end : laborDay(year - 1),
  };
}

export type WaterQualityStateKind = 'fresh' | 'recent' | 'stale-in-season' | 'off-season';

export interface WaterQualityState {
  kind:            WaterQualityStateKind;
  /** Days since the latest sample; null when there is no sample at all. */
  daysOld:         number | null;
  nextSeasonStart: string;
}

const FRESH_DAYS = 7;
/** A sample this many days old or newer still counts as current data. */
export const WQ_RECENT_DAYS = 14;
const RECENT_DAYS = WQ_RECENT_DAYS;

/**
 * State of the bacteria signal for a location on a date. A sample within
 * 14 days counts regardless of the calendar — late-trailing samples (J41 on
 * Sep 11 2026, four days after Labor Day) are still real data. Past that,
 * in season means "testing should be happening, results are late"; out of
 * season means "no testing — don't show old numbers".
 */
export function waterQualityState(
  reading: { daysOld: number } | null,
  dateIso: string,
): WaterQualityState {
  const season = samplingSeason(dateIso);
  const daysOld = reading?.daysOld ?? null;
  if (daysOld !== null && daysOld <= FRESH_DAYS) {
    return { kind: 'fresh', daysOld, nextSeasonStart: season.nextSeasonStart };
  }
  if (daysOld !== null && daysOld <= RECENT_DAYS) {
    return { kind: 'recent', daysOld, nextSeasonStart: season.nextSeasonStart };
  }
  return {
    kind: season.inSeason ? 'stale-in-season' : 'off-season',
    daysOld,
    nextSeasonStart: season.nextSeasonStart,
  };
}

/** True when current bacteria data exists (shown and usable for verdicts). */
export function hasCurrentWaterQuality(state: WaterQualityState): boolean {
  return state.kind === 'fresh' || state.kind === 'recent';
}

/** "May 31, 2027" — for "testing resumes around …" copy. */
export function formatSeasonDate(dateIso: string): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

/** VDH single-sample recreational maxima (CFU/100mL). */
const ECOLI_MAX = 235;
const ENTERO_MAX = 104;

export type MetroWaterQualityStatus = 'safe' | 'caution' | 'untested';

/**
 * One status for a set of stations (the Richmond Conditions "Quality"
 * strip): caution if any CURRENT sample exceeds a VDH single-sample max,
 * safe if current samples exist and none exceed, 'untested' off-season with
 * nothing current, null in season with nothing current (late results — say
 * nothing rather than guess).
 */
export function metroWaterQualityStatus(
  samples: { daysOld: number; ecoli: number | null; entero: number | null }[],
  dateIso: string,
): { status: MetroWaterQualityStatus | null; hasCurrent: boolean } {
  const current = samples.filter(
    (x) => x.daysOld <= WQ_RECENT_DAYS && (x.ecoli !== null || x.entero !== null),
  );
  if (current.length > 0) {
    const exceeds = current.some(
      (x) => (x.ecoli !== null && x.ecoli >= ECOLI_MAX) || (x.entero !== null && x.entero >= ENTERO_MAX),
    );
    return { status: exceeds ? 'caution' : 'safe', hasCurrent: true };
  }
  return { status: samplingSeason(dateIso).inSeason ? null : 'untested', hasCurrent: false };
}
