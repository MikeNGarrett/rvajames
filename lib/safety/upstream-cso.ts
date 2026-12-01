/**
 * Upstream CSO signal for a given river access point.
 *
 * The James River through Richmond flows roughly west-to-east, so an outfall
 * with a smaller longitude than the access point is "upstream" of it.
 * This is the v1 upstream determination model — see docs/cso-emnet-plan.md
 * for the confirmed simplification.
 */

import { createServerClient } from '@/lib/supabase/server';
import { richmondUtcOffset } from '@/lib/utils/date-tz';
import thresholds from './thresholds.json';

export interface UpstreamCsoOutfall {
  name: string;
  csoOccurredAt: string;
  hoursAgo: number;
}

export interface UpstreamCsoSignal {
  count: number;
  mostRecentAt: string | null;
  outfalls: UpstreamCsoOutfall[];
  /**
   * True when "no overflows upstream" can't be confirmed: the advisory or
   * outfall read failed, or an upstream outfall missed the latest EmNet check
   * (status older than dataFreshness.csoStatusMaxAgeHours). Known overflows
   * are still counted; this only says the count may be incomplete.
   */
  statusUnavailable: boolean;
}

/** One James-mainstem outfall's last confirmed status time. */
export interface CsoFeedOutfall {
  name: string;
  lng: number;
  /** cso_outfalls.current_overflow_observed_at — null = never reported. */
  observedAt: string | null;
}

/** Mainstem outfalls, or null when the read failed. */
export type CsoFeed = CsoFeedOutfall[] | null;

/**
 * Reads every James-mainstem outfall's last-observed time. One read per
 * request: callers that check many locations share the promise.
 */
export async function getCsoFeed(): Promise<CsoFeed> {
  try {
    const supabase = await createServerClient('anon');
    const { data, error } = await supabase
      .from('cso_outfalls')
      .select('name, lng, current_overflow_observed_at')
      .eq('affects_james_mainstem', true);
    if (error || !Array.isArray(data)) return null;
    return data.map((r) => ({ name: r.name, lng: r.lng, observedAt: r.current_overflow_observed_at }));
  } catch {
    return null;
  }
}

/**
 * Names of mainstem outfalls whose status we can't vouch for: never
 * reported, or older than the freshness window (the scrape runs every 12 h,
 * so the window is 13 h). `locationLng` limits it to outfalls upstream of a
 * spot; omit it for the whole river.
 *
 * A failed read or an empty catalog returns null — nothing can be vouched for.
 */
export function unreportedOutfalls(
  feed: CsoFeed,
  locationLng?: number | null,
  now: number = Date.now(),
): string[] | null {
  if (!feed || feed.length === 0) return null;
  const maxAgeMs = thresholds.dataFreshness.csoStatusMaxAgeHours * 3_600_000;
  return feed
    .filter((o) => locationLng == null || o.lng < locationLng)
    .filter((o) => !o.observedAt || now - new Date(o.observedAt).getTime() > maxAgeMs)
    .map((o) => o.name);
}

/** True when the river-wide overflow picture can't be confirmed. */
export function csoFeedUnavailable(feed: CsoFeed, now: number = Date.now()): boolean {
  const missing = unreportedOutfalls(feed, null, now);
  return missing === null || missing.length > 0;
}

/**
 * The two per-location flags the verdicts read. A known overflow wins; the
 * "unavailable" caution only applies when nothing is known to be overflowing.
 */
export function csoActivityFlags(signal: UpstreamCsoSignal | null): {
  activeCSOAdvisory: boolean;
  csoStatusUnavailable: boolean;
} {
  const active = (signal?.count ?? 0) > 0;
  return { activeCSOAdvisory: active, csoStatusUnavailable: !active && (signal?.statusUnavailable ?? false) };
}

/**
 * Advances an ISO date string (YYYY-MM-DD) by one calendar day.
 * Exported for testing.
 */
export function addOneDayISO(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().split('T')[0];
}

/**
 * Returns CSO advisory rows from outfalls that are upstream of `locationLng`
 * (i.e. outfall.lng < locationLng).
 *
 * Default behavior (no forSelectedDate): returns advisories whose
 * effective_from is within the past `windowHours` hours (now-based window).
 *
 * With forSelectedDate: returns advisories that overlap the selected date
 * (i.e. effective_from < end-of-day AND effective_to > start-of-day).
 * Used for forecast dates so the signal reflects the advisory window rather
 * than a now()-anchored window.
 *
 * Returns { count: 0, mostRecentAt: null, outfalls: [] } when no matches.
 * A failed advisory read, a failed outfall read, or an upstream outfall that
 * missed the latest check sets statusUnavailable — never a silent "no
 * overflows upstream".
 *
 * `feed` lets a caller checking many locations share one outfall read.
 */
export async function getUpstreamCsoForLocation(
  locationLng: number,
  windowHours = thresholds.cso.swim_hold_hours,
  forSelectedDate?: string,
  feed: Promise<CsoFeed> = getCsoFeed(),
): Promise<UpstreamCsoSignal> {
  const supabase = await createServerClient('anon');

  // Join advisories to cso_outfalls via the FK. Supabase PostgREST supports
  // embedded filters — select the foreign-table columns via !inner join so
  // rows with no matching outfall are excluded.
  let query = supabase
    .from('advisories')
    .select(
      `
      effective_from,
      cso_outfalls!inner (
        name,
        lng,
        affects_james_mainstem
      )
    `,
    )
    .eq('kind', 'cso_overflow')
    .eq('source', 'emnet_cso');

  if (forSelectedDate) {
    // Date-overlap mode: advisory must cover the selected date.
    // Use ET midnight (not UTC midnight) so the day boundaries align with the
    // ET calendar date that `forSelectedDate` represents. Use separate offsets
    // for start and end so DST transition days (fall back = 25h, spring forward
    // = 23h; 2026: Nov 1 and Mar 8) span the real ET day.
    const nextDay     = addOneDayISO(forSelectedDate);
    const startOffset = richmondUtcOffset(forSelectedDate);
    const endOffset   = richmondUtcOffset(nextDay);
    query = query
      .lt('effective_from', `${nextDay}T${String(endOffset).padStart(2, '0')}:00:00Z`)
      .gt('effective_to',   `${forSelectedDate}T${String(startOffset).padStart(2, '0')}:00:00Z`);
  } else {
    // Default: events whose effective_from is within the past windowHours.
    const windowStart = new Date(Date.now() - windowHours * 3_600_000).toISOString();
    query = query.gt('effective_from', windowStart);
  }

  const [{ data, error }, outfallFeed] = await Promise.all([
    query
      .lt('cso_outfalls.lng', locationLng)
      .eq('cso_outfalls.affects_james_mainstem', true)
      .order('effective_from', { ascending: false }),
    feed,
  ]);

  const unreported = unreportedOutfalls(outfallFeed, locationLng);
  const statusUnavailable = Boolean(error) || unreported === null || unreported.length > 0;

  if (error || !data?.length) {
    return { count: 0, mostRecentAt: null, outfalls: [], statusUnavailable };
  }

  const outfalls: UpstreamCsoOutfall[] = data.map((row) => {
    const hoursAgo = Math.floor(
      (Date.now() - new Date(row.effective_from).getTime()) / 3_600_000,
    );
    // row.cso_outfalls is a single object because it's a !inner embed with FK
    const outfall = row.cso_outfalls as { name: string };
    return {
      name: outfall.name,
      csoOccurredAt: row.effective_from,
      hoursAgo,
    };
  });

  return {
    count: outfalls.length,
    mostRecentAt: outfalls[0]?.csoOccurredAt ?? null,
    outfalls,
    statusUnavailable,
  };
}
