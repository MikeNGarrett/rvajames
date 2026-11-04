/**
 * Richmond timezone helpers.
 *
 * All user-facing date logic for rva-james is anchored to America/New_York
 * (Eastern Time, observes DST). These utilities ensure "today" means the
 * current calendar date in Richmond, not the server's UTC date.
 */

const RICHMOND_TZ = 'America/New_York';

/**
 * Returns the current calendar date in Richmond time as a 'YYYY-MM-DD' string.
 *
 * Example: at 2026-05-25T02:30:00Z (UTC), Richmond is still 2026-05-24 at
 * 10:30 PM EDT — this returns '2026-05-24', not '2026-05-25'.
 */
export function formatRichmondDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: RICHMOND_TZ,
    year:     'numeric',
    month:    '2-digit',
    day:      '2-digit',
  }).formatToParts(date);

  const year  = parts.find((p) => p.type === 'year')?.value  ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day   = parts.find((p) => p.type === 'day')?.value   ?? '';
  return `${year}-${month}-${day}`;
}

// ── UTC offsets ───────────────────────────────────────────────────────────────
//
// Richmond is UTC−4 (EDT) from 2:00 local on the second Sunday of March until
// 2:00 local on the first Sunday of November, and UTC−5 (EST) otherwise.
//
// History (2026-11-03): these helpers used to approximate DST as "Mar 14 –
// Nov 7" by month/day. That is wrong for most of a week every spring and fall
// (in 2026 DST ended Nov 1, so Nov 2–7 came out as UTC−4; Mar 8–13 came out
// as UTC−5), which shifted advisory and upstream-CSO date windows and EmNet
// timestamps by an hour. Offsets are now read from the platform's tz database
// via Intl (available on Cloudflare Workers and Node), so they are exact for
// any year and follow any future rule change.

/**
 * Positive hours Richmond is behind UTC: 4 during EDT, 5 during EST.
 */
export type RichmondUtcOffset = 4 | 5;

/**
 * Reused formatter for reading Richmond wall-clock time. Built once at module
 * scope because constructing Intl formatters is the expensive part.
 * `hourCycle: 'h23'` keeps midnight as "00" (some ICU builds otherwise emit "24").
 */
const RICHMOND_WALL_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone:  RICHMOND_TZ,
  hourCycle: 'h23',
  year:      'numeric',
  month:     'numeric',
  day:       'numeric',
  hour:      'numeric',
  minute:    'numeric',
  second:    'numeric',
});

const HOUR_MS = 3_600_000;

/**
 * Richmond wall-clock time at the instant `utcMs`, returned as the epoch ms that
 * wall-clock reading would have if it were UTC. `utcMs − result` is therefore
 * the offset in ms. Whole-second precision only.
 */
function richmondWallClockMs(utcMs: number): number {
  const parts = RICHMOND_WALL_CLOCK.formatToParts(new Date(utcMs));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24, // defensive: normalize a stray "24" to 0
    get('minute'),
    get('second'),
  );
}

/**
 * Returns the UTC offset (positive hours) in effect in Richmond at `instant`.
 *
 *   richmondUtcOffsetAt(new Date('2026-11-01T05:59:59Z')) → 4  (1:59:59 EDT)
 *   richmondUtcOffsetAt(new Date('2026-11-01T06:00:00Z')) → 5  (1:00:00 EST)
 */
export function richmondUtcOffsetAt(instant: Date): RichmondUtcOffset {
  const utcMs = Math.floor(instant.getTime() / 1000) * 1000;
  return utcMs - richmondWallClockMs(utcMs) === 4 * HOUR_MS ? 4 : 5;
}

/**
 * Matches a naive local date or date-time: 'YYYY-MM-DD', optionally followed by
 * 'T' or a space and 'HH:MM', ':SS' and fractional seconds. No zone marker.
 */
const LOCAL_ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;

/**
 * Returns the UTC offset (positive hours) for a naive Richmond wall-clock time
 * such as '2026-05-27T18:40:00' or '2026-05-27' (midnight).
 *
 * Two local hours a year don't map to exactly one instant. Both resolve to the
 * offset that was in effect just BEFORE the transition (the same rule as
 * Temporal's default `disambiguation: 'compatible'` and RFC 5545):
 *
 *   - Fall back, first Sunday of November: 1:00–1:59 happens twice. Resolves
 *     to the first (EDT, 4), i.e. the earlier instant. A reading taken during
 *     that hour is never pushed into the future, which matters for "how long
 *     ago" math on just-ingested sensor timestamps.
 *   - Spring forward, second Sunday of March: 2:00–2:59 never happens.
 *     Resolves to EST (5), so '02:30' becomes 07:30Z, which is 3:30 EDT.
 *
 * Unparseable input returns 5 (EST) rather than throwing, matching the old
 * helper; callers on request paths validate their date strings first.
 */
export function richmondUtcOffsetForLocal(localIso: string): RichmondUtcOffset {
  const m = LOCAL_ISO_RE.exec(localIso);
  if (!m) return 5;
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = m;
  const wallMs = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  // Try EDT first so the repeated fall-back hour resolves to the earlier instant.
  for (const offset of [4, 5] as const) {
    if (richmondWallClockMs(wallMs + offset * HOUR_MS) === wallMs) return offset;
  }
  // No instant shows this wall-clock time: it's in the spring-forward gap.
  return 5;
}

/**
 * Formats an offset as an ISO 8601 suffix: 4 → '-04:00', 5 → '-05:00'.
 */
export function formatRichmondOffsetSuffix(offset: RichmondUtcOffset): '-04:00' | '-05:00' {
  return offset === 4 ? '-04:00' : '-05:00';
}

/**
 * Returns the UTC offset (positive hours) in effect at local midnight that
 * starts the given Richmond calendar date ('YYYY-MM-DD').
 *
 * Callers use it to anchor ET midnight as a UTC timestamp:
 * `${dateStr}T0${richmondUtcOffset(dateStr)}:00:00Z`. Midnight is never inside
 * a DST transition (those happen at 2:00), so this is exact. On a transition
 * day the offset at midnight is the pre-transition one: Nov 1 2026 → 4,
 * Mar 8 2026 → 5.
 */
export function richmondUtcOffset(dateStr: string): RichmondUtcOffset {
  return richmondUtcOffsetForLocal(dateStr);
}

/**
 * Formats a UTC ISO timestamp as a friendly "Weekday Hour AM/PM" string in
 * Richmond time — e.g. "Saturday 7 PM" or "Monday 11 AM".
 *
 * Used by CsoBanner to display advisory window end times in plain language.
 *
 * Uses the same two-call ICU pattern as
 * components/metro/RiverConditionsDetailDialog.tsx's formatWeekdayHour to
 * ensure server (Workers ICU) and client (V8) produce identical output —
 * the canonical fix for React #418 hydration mismatches on weekday + hour
 * formatting. When weekday and hour are combined in a single toLocaleString
 * call, Cloudflare Workers emits a comma separator ("Sat, 7 PM") while V8
 * omits it ("Sat 7 PM"), causing a hydration mismatch. Two separate calls
 * joined manually guarantee byte-identical output across all engines.
 */
export function formatCsoWindowEnd(isoString: string): string {
  const d = new Date(isoString);
  const weekday = d.toLocaleString('en-US', { weekday: 'long',    timeZone: RICHMOND_TZ });
  const hour    = d.toLocaleString('en-US', { hour:    'numeric', timeZone: RICHMOND_TZ });
  return `${weekday} ${hour}`;
}

/**
 * Formats a YYYY-MM-DD date string as a friendly "Weekday, Month Day" string in
 * Richmond time — e.g. "Saturday, May 31" or "Monday, June 1".
 *
 * Uses three separate toLocaleString calls (weekday, month, day) following the
 * same two-call ICU pattern as formatCsoWindowEnd — to guarantee byte-identical
 * output on Cloudflare Workers (ICU) and Node (V8) and avoid React #418 hydration
 * mismatches. Combining multiple date parts in one toLocaleString call produces
 * different separator characters across ICU versions.
 */
export function formatSelectedDate(dateStr: string): string {
  // Construct the date at ET noon (UTC = noon + offset) so DST can never shift
  // the calendar date boundary.
  const offset = richmondUtcOffsetForLocal(`${dateStr}T12:00`);
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12 + offset)); // noon ET in UTC
  const weekday = dt.toLocaleString('en-US', { weekday: 'long', timeZone: RICHMOND_TZ });
  const month   = dt.toLocaleString('en-US', { month:   'long', timeZone: RICHMOND_TZ });
  const day     = dt.toLocaleString('en-US', { day: 'numeric', timeZone: RICHMOND_TZ });
  return `${weekday}, ${month} ${day}`;
}

/**
 * Adds `days` calendar days to a 'YYYY-MM-DD' iso string.
 * Operates on the date value only (no timezone conversion) — safe for
 * both DST-aware and DST-naive contexts.
 */
export function addDaysToIso(iso: string, days: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  // Use UTC to avoid DST shifting the day boundary
  const d = new Date(Date.UTC(year, month - 1, day + days));
  const y  = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mm}-${dd}`;
}
