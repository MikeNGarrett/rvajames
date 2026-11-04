/**
 * Worst-of verdict composition with a single, ranked reason.
 *
 * Status and reason used to be set by separate if-chains, so a later rule
 * could raise the status without replacing the reason ("Use caution — Gage
 * 3.1 ft normal range"), and an else-if caution branch could shadow a deny.
 * Every verdict producer now builds a list of contributions and calls
 * combineVerdicts: the final status is the worst present, and the reason and
 * label come from the highest-precedence contribution AT that status — so
 * the copy always explains the status it sits next to.
 */

export type VerdictSource =
  | 'closure'
  | 'storm'          // storm / flood warning
  | 'winter'         // winter stay-home
  | 'flood'          // flood stage, location flood closure, gage deny
  | 'water-quality'  // CSO, bacteria, rain hold, untested water
  | 'cold-water'
  | 'exposure'       // ice / cold air near the river
  | 'watch'          // storm or winter watch
  | 'heat'
  | 'gage';          // gage caution and the baseline

export const SOURCE_RANK: Record<VerdictSource, number> = {
  closure:         1,
  storm:           2,
  winter:          3,
  flood:           4,
  'water-quality': 5,
  'cold-water':    6,
  exposure:        7,
  watch:           8,
  heat:            9,
  gage:            10,
};

export interface Contribution<S extends string> {
  status: S;
  reason: string;
  source: VerdictSource;
  /** Optional 2–5 word pill label (location cards). */
  label?: string;
}

/**
 * @param contributions at least one (callers always include a baseline)
 * @param worstFirst    status order, worst first, e.g. ['deny','caution','safe']
 */
export function combineVerdicts<S extends string>(
  contributions: Contribution<S>[],
  worstFirst: readonly S[],
): Contribution<S> {
  if (contributions.length === 0) {
    throw new Error('combineVerdicts requires at least one contribution');
  }
  const severity = (s: S) => {
    const i = worstFirst.indexOf(s);
    return i === -1 ? worstFirst.length : i;
  };
  let best = contributions[0];
  for (const c of contributions.slice(1)) {
    const ds = severity(c.status) - severity(best.status);
    if (ds < 0 || (ds === 0 && SOURCE_RANK[c.source] < SOURCE_RANK[best.source])) {
      best = c;
    }
  }
  return best;
}

export const ACTIVITY_ORDER = ['deny', 'caution', 'safe'] as const;
export const LOCATION_ORDER = ['closed', 'danger', 'caution', 'safe'] as const;

/**
 * Every distinct, non-empty reason at one status, highest-precedence source
 * first. For surfaces that list all contributing reasons (the swim tile's
 * "flood AND cold water AND sewer overflow" disclosure).
 */
export function reasonsAt<S extends string>(contributions: Contribution<S>[], status: S): string[] {
  const seen = new Set<string>();
  return contributions
    .filter((c) => c.status === status && c.reason !== '')
    .sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source])
    .map((c) => c.reason)
    .filter((r) => (seen.has(r) ? false : (seen.add(r), true)));
}
