/**
 * Which Richmond calendar days an advisory covers.
 *
 * NWS alerts are ingested with effective_from = onset (when the hazard
 * begins), so a Freeze Warning issued this afternoon for 2 a.m. tomorrow
 * belongs to TOMORROW's view, not today's. Every page query was loading
 * "active right now" alerts and applying them to whatever date was shown.
 *
 * Uses Intl with America/New_York (formatRichmondDate), so DST transitions
 * are exact. Missing bounds are open-ended, which keeps older rows (and
 * advisories without dates) behaving as before.
 */

import { formatRichmondDate } from '@/lib/utils/date-tz';

export interface AdvisoryWindow {
  effective_from?: string | null;
  effective_to?:   string | null;
}

/** True when the advisory's [effective_from, effective_to) overlaps Richmond date `dateIso`. */
export function advisoryCoversDate(a: AdvisoryWindow, dateIso: string): boolean {
  if (a.effective_from) {
    const startsOn = formatRichmondDate(new Date(a.effective_from));
    if (startsOn > dateIso) return false; // begins on a later day
  }
  if (a.effective_to) {
    // The last instant it covers is 1 ms before effective_to (so an alert
    // ending exactly at midnight doesn't spill into the next day).
    const lastDay = formatRichmondDate(new Date(Date.parse(a.effective_to) - 1));
    if (lastDay < dateIso) return false; // ended on an earlier day
  }
  return true;
}
