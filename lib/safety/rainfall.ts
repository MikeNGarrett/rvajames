/**
 * Measured rainfall → the post-rain bacteria hold (backlog #51).
 *
 * Bacteria testing (James River Watch) runs only Memorial Day → Labor Day, so
 * off-season the 48-hour post-rain hold is the main bacterial signal left.
 * The rules engine already denies water contact at ≥ thresholds
 * riverWideActivities.swimming.rain48hTriggerIn; this module supplies the
 * number it was always fed 0 for.
 *
 * Source: Open-Meteo hourly `precipitation` (inches), fetched by the existing
 * hourly NWS cron with `past_days=2`. Verified against the live API
 * (2026-11-04):
 *   - hours stamped ≤ now carry modelled-observed values (e.g. 2.21" on
 *     2026-09-12T17:00); hours after "now" in the SAME array are forecast, so
 *     the observed window is "stamped ≤ now", never "the whole array".
 *   - the value stamped H is the total for the hour ENDING at H.
 *   - with timezone=America/New_York the array is a WALL-CLOCK label grid: the
 *     fall-back day has 24 labels (no repeated 01:00), so 192 entries span
 *     eight days that contain a 25-hour day. "The last 48 entries" is
 *     therefore NOT 48 real hours across a DST change — windows are computed
 *     on ET hour keys instead (lib/utils/et-hours.ts), which stay correct
 *     under EST and EDT whatever the server's timezone.
 *   - `precipitation` is rain + showers + snow water-equivalent. That is the
 *     conservative direction for a runoff hold, and winter water contact is
 *     already gated by the cold-water band.
 *
 * Pure functions; no I/O.
 */

import { z } from 'zod';
import { etHourKeyFromDate, etHourKeyFromIso } from '@/lib/utils/et-hours';
import { formatRichmondDate } from '@/lib/utils/date-tz';

export const RAIN_WINDOW_HOURS = 48;
const HOUR_MS = 3_600_000;

/** One measured hour: ET wall-clock label ("YYYY-MM-DDTHH:00") + inches. */
export interface RainHour {
  time:   string;
  inches: number;
}

/** Round away float noise (0.1 + 0.2) without hiding real hundredths. */
function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * The measured hours in the 48 h ending at `now`: stamped after (now − 48 h)
 * and at or before now, by ET hour key. Hours stamped after `now` are
 * forecast and are dropped. Null/NaN readings are skipped (unknown ≠ rain), and
 * so are dry hours — only hours that had rain are kept (a small payload; the
 * sum is identical, and "dry" vs "unknown" is carried by the stored total).
 */
export function observedRainHours(
  time: readonly string[],
  precip: readonly (number | null)[],
  now: Date,
): RainHour[] {
  const hi = etHourKeyFromDate(now);
  const lo = etHourKeyFromDate(new Date(now.getTime() - RAIN_WINDOW_HOURS * HOUR_MS));
  const out: RainHour[] = [];
  time.forEach((t, i) => {
    const v = precip[i];
    const key = etHourKeyFromIso(t);
    if (v == null || !Number.isFinite(v) || v <= 0 || key <= lo || key > hi) return;
    out.push({ time: `${key}:00`, inches: v });
  });
  return out;
}

export function totalRainIn(hours: readonly RainHour[]): number {
  return round3(hours.reduce((sum, h) => sum + h.inches, 0));
}

const RainHoursSchema = z.array(z.object({
  time:   z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}/),
  inches: z.number().min(0),
}));

/** Parse a stored `payload.rain_hourly`; anything malformed reads as no data. */
export function parseRainHours(json: unknown): RainHour[] {
  const parsed = RainHoursSchema.safeParse(json);
  return parsed.success ? parsed.data : [];
}

/**
 * The instant of an ET wall-clock hour on a date ("YYYY-MM-DD", hour 0–23),
 * found by testing both ET offsets rather than a month/day DST rule. Used
 * only for midday, which is never inside a DST gap or overlap.
 */
function etInstant(dateIso: string, hour: number): Date {
  const [y, m, d] = dateIso.split('-').map(Number);
  const want = `${dateIso}T${String(hour).padStart(2, '0')}`;
  for (const offsetH of [4, 5]) {
    const candidate = new Date(Date.UTC(y, m - 1, d, hour + offsetH));
    if (etHourKeyFromDate(candidate) === want) return candidate;
  }
  return new Date(Date.UTC(y, m - 1, d, hour + 5)); // unreachable for real ET hours
}

/**
 * Measured rain (inches) inside the 48 h window that matters for `dateIso`.
 *
 *   today (or earlier): the 48 h ending now.
 *   a forecast day:     the 48 h ending at NOON that day, counting only what
 *                       has actually been measured (≤ now).
 *
 * So the hold decays with the calendar — a soaking today still holds
 * tomorrow, while a 0.8" rain from yesterday morning is out of Friday's window
 * but not Thursday's — instead of being carried forward unchanged (which
 * would keep a hold on day +3 that the water no longer has) or zeroed (which
 * would wave a family into the river the morning after a downpour). Forecast
 * RAIN is deliberately not counted: QPF for 2–3 days out is too uncertain for
 * a hard "deny", and the forecast view already says it is lower confidence.
 */
export function rain48hFor(
  hours: readonly RainHour[],
  dateIso: string,
  now: Date,
): number {
  if (hours.length === 0) return 0;
  const windowEnd = dateIso <= formatRichmondDate(now) ? now : etInstant(dateIso, 12);
  const lo = etHourKeyFromDate(new Date(windowEnd.getTime() - RAIN_WINDOW_HOURS * HOUR_MS));
  const hi = etHourKeyFromDate(now); // nothing after now has been measured
  return totalRainIn(
    hours.filter((h) => {
      const key = etHourKeyFromIso(h.time);
      return key > lo && key <= hi;
    }),
  );
}
