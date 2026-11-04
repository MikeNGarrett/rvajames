/**
 * Serve-time enforcement: the AI never decides an activity status.
 *
 * The prompts tell the model to copy deterministic statuses verbatim, but a
 * cached or stale row can predate today's conditions (a summer narrative in
 * November) and a model can drift. So every AI activity list is rebuilt from
 * the deterministic verdicts before it's served: the status always comes
 * from the rules engine, and the AI's note is kept only when the AI agreed
 * on that status — otherwise the engine's own reason is shown.
 */

export type VerdictStatus = 'safe' | 'caution' | 'deny';

export interface ActivityLine {
  slug:   string;
  status: VerdictStatus;
  note:   string;
}

/** "swimming:deny,rock-hopping:caution,…" — order-sensitive, for cache keys. */
export function verdictSignature(verdicts: { slug: string; status: string }[]): string {
  return verdicts.map((v) => `${v.slug}:${v.status}`).join(',');
}

/**
 * Deterministic order and statuses; AI note only where the AI's status for
 * that slug matches. Extra AI slugs (e.g. activities filtered out by age) are
 * dropped.
 */
export function mergeAiNotes<S extends string = string>(
  deterministic: (ActivityLine & { slug: S })[],
  ai: { slug: string; status: string; note: string }[] | undefined,
): (ActivityLine & { slug: S })[] {
  const bySlug = new Map((ai ?? []).map((a) => [a.slug, a]));
  return deterministic.map((d) => {
    const a = bySlug.get(d.slug);
    const note = a && a.status === d.status && a.note.trim() !== '' ? a.note : d.note;
    return { slug: d.slug, status: d.status, note };
  });
}

/**
 * True when an AI row's statuses agree with every deterministic verdict —
 * the stale-row guard: a narrative written under different statuses would
 * contradict the page even after the statuses are overridden.
 */
export function aiAgreesWith(
  deterministic: { slug: string; status: string }[],
  ai: { slug: string; status: string }[] | undefined,
): boolean {
  if (!ai) return deterministic.length === 0;
  const bySlug = new Map(ai.map((a) => [a.slug, a.status]));
  return deterministic.every((d) => bySlug.get(d.slug) === d.status);
}
