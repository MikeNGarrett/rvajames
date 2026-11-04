/**
 * Reconcile stored NWS advisory rows against the current active-alert feed.
 *
 * Why: the hourly ingest upserts each active alert by its NWS id with
 * `effective_to = expires`. When NWS cancels an alert, or replaces it with an
 * Update that carries a NEW id, the old row never gets touched again and keeps
 * showing (banners, card gates, AI input) until its original `expires`.
 *
 * NWS model (api.weather.gov/alerts/active):
 *   - `messageType` is Alert | Update | Cancel. An Update/Cancel lists the
 *     ids it supersedes in `references[].identifier` (same URN form as
 *     `properties.id`).
 *   - Superseded and cancelled alerts normally drop out of /alerts/active, so
 *     "stored open row absent from the active set" is the primary signal.
 *     `references` is the explicit signal and also catches the window where
 *     both the old and replacement alert are briefly listed.
 *
 * This file is pure (no I/O) so the safety-relevant rules are unit-testable.
 */

export interface OpenNwsRow {
  /** advisories.id (uuid) */
  id: string;
  /** advisories.source_id — the NWS alert URN */
  source_id: string | null;
}

export interface ReconcileInput {
  /** NWS ids of every alert in the current active feed (union across points). */
  activeIds: Iterable<string>;
  /** Ids named in `references` by any Update/Cancel in the active feed. */
  referencedIds: Iterable<string>;
  /** source='nws' rows that are still open (effective_to null or in the future). */
  openRows: ReadonlyArray<OpenNwsRow>;
  /**
   * True only when EVERY alert-point fetch succeeded and parsed. When false the
   * active set may be incomplete, so absence proves nothing and is ignored; only
   * the explicit `references` signal is used.
   */
  allFetchesSucceeded: boolean;
}

/**
 * Returns the `advisories.id` values to close (set effective_to = now).
 *
 *  - Referenced by an Update/Cancel in the feed → close (explicitly superseded),
 *    even after a partial fetch failure: it's positive evidence, not absence.
 *  - Absent from the active set → close, but ONLY if every point fetch
 *    succeeded, so a failed fetch can never wipe live alerts.
 *  - Rows with no source_id are never touched.
 */
export function reconcileNwsAdvisories(input: ReconcileInput): string[] {
  const active = new Set(input.activeIds);
  const referenced = new Set(input.referencedIds);
  const toClose: string[] = [];

  for (const row of input.openRows) {
    if (!row.source_id) continue;
    const superseded = referenced.has(row.source_id);
    const absent = !active.has(row.source_id);
    if (superseded || (absent && input.allFetchesSucceeded)) toClose.push(row.id);
  }
  return toClose;
}
