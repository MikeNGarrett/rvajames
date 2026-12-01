/**
 * Fetches or lazily generates the AI metro summary for a given date + age bucket.
 * Calls getOrGenerateMetro which is cache-first against metro_summaries.
 */

import { createServerClient } from '@/lib/supabase/server';
import { getOrGenerateMetro } from '@/lib/ai/get-or-generate';
import { getMetroRiverState } from './river-segment';
import { getActiveStatuses } from './location-status';
import { resolveDateMode } from './date-range';
import { computeCsoState } from './today';
import type { AgeBucket } from '@/lib/url-state';
import {
  metroActivityBaseline,
  type MetroSummary,
  type MetroSummaryInput,
} from '@/lib/ai/prompts/summarize-metro';
import { csoAdvisoryStatus, rapidsClass } from '@/lib/safety/rules';
import { mergeAiNotes } from '@/lib/ai/verdict-override';
import { metroWaterQualityStatus } from '@/lib/safety/water-quality-season';
import { advisoriesForDate, buildMetroVerdictContext } from './verdict-context';
import { getStoredWeather } from './weather-days';
import { getAllLatestWaterQualityReadings } from './water-quality';

export type { MetroSummary };

export interface MetroSummaryResult {
  summary: MetroSummary | null;
  source: 'cache' | 'generated' | 'stale' | null;
}

export async function getMetroSummary(
  date: string,
  ageBucket: AgeBucket,
): Promise<MetroSummaryResult> {
  const supabase = await createServerClient('anon');

  const now = new Date();

  // Fetch supporting data in parallel
  const [metroState, advisoriesResult, nwsSnap, activeStatuses, csoState, wqBySlug, storedWeather] = await Promise.all([
    getMetroRiverState(),
    supabase
      .from('advisories')
      .select('headline, severity, location_ids, kind, effective_from, effective_to')
      .or(`effective_to.is.null,effective_to.gte.${now.toISOString()}`),
    supabase
      .from('conditions_snapshots')
      .select('air_temp_f')
      .eq('source', 'nws_hourly')
      .order('fetched_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    getActiveStatuses(now),
    // Use the single source of truth for CSO live/residual state.
    // Don't derive these counts from the advisories list above — that diverges
    // from the cso_outfalls.current_overflow=true live signal.
    computeCsoState(date),
    getAllLatestWaterQualityReadings(),
    getStoredWeather(),
  ]);

  // Only alerts covering this date (NWS rows carry their onset).
  const advisories = advisoriesForDate(advisoriesResult.data ?? [], date);
  const metroAdvisories = advisories.filter((a) => a.location_ids.length === 0);
  const activeHeadlines = metroAdvisories.map((a) => a.headline);

  // Same verdict context as the homepage: storm/heat gate, winter/cold gate,
  // water band. Passed to the AI so it never contradicts the banners.
  const ctx = buildMetroVerdictContext({
    date,
    waterTempF: metroState.upriver.waterTempF,
    advisories,
    weatherDays: storedWeather.weatherDays,
    rainHours:   storedWeather.rainHours,
  });
  const severeWeather = ctx.severe;

  // Off-season with no current sample anywhere on the mapped stations.
  const waterQualityUntested = metroWaterQualityStatus(
    Object.values(wqBySlug).map((r) => ({
      daysOld: r.daysOld, ecoli: r.ecoliCfuPer100ml, entero: r.enterococciCfuPer100ml,
    })),
    date,
  ).status === 'untested';

  // Escalated model only for a storm watch/warning or a winter stay-home day
  // — not every high-severity row (a Freeze Warning or a bacteria hit).
  const escalate =
    severeWeather.tier === 'warning' || severeWeather.tier === 'watch' || ctx.cold.tier === 'severe';

  const activeCSOAdvisory =
    csoAdvisoryStatus(metroAdvisories.map((a) => ({ kind: a.severity }))) === 'danger' ||
    metroAdvisories.some((a) => a.kind === 'cso_overflow');

  // CSO count-only context for the AI prompt comes from computeCsoState
  // above (Promise.all). Two distinct signals:
  //   activelyDischarging.count   — cso_outfalls.current_overflow=true (live)
  //   advisoriesOnSelectedDate.count — advisories whose 48h window covers date
  // Project the slimmer shape the metro AI prompt expects.
  const cso = {
    activelyDischarging:      { count: csoState.activelyDischarging.count },
    advisoriesOnSelectedDate: {
      count:        csoState.advisoriesOnSelectedDate.count,
      windowEndsAt: csoState.advisoriesOnSelectedDate.windowEndsAt,
    },
  };

  // Build active-closures list for the AI user message.
  // Look up location slugs for any active status rows.
  const closureLocationIds = activeStatuses
    .filter((s) => s.kind === 'closed' || s.kind === 'closed_indefinite' || s.kind === 'restricted')
    .map((s) => s.location_id);

  let activeClosures: Array<{ locationSlug: string; kind: 'open' | 'restricted' | 'closed' | 'closed_indefinite'; reason: string }> = [];

  if (closureLocationIds.length > 0) {
    const { data: locRows } = await supabase
      .from('locations')
      .select('id, slug')
      .in('id', closureLocationIds);

    const slugById = new Map((locRows ?? []).map((l) => [l.id, l.slug]));

    activeClosures = activeStatuses
      .filter((s) => s.kind !== 'open' && slugById.has(s.location_id))
      .map((s) => ({
        locationSlug: slugById.get(s.location_id)!,
        kind:         s.kind,
        reason:       s.reason,
      }));
  }

  const { mode, daysOut, forecastConfidence } = resolveDateMode(date);

  const input: MetroSummaryInput = {
    date,
    ageBucket,
    metroState,
    activeAdvisoryHeadlines: activeHeadlines,
    severeWeather:         { tier: severeWeather.tier, message: severeWeather.message },
    cold:                  { tier: ctx.cold.tier, message: ctx.cold.message, detail: ctx.cold.detail },
    waterQualityUntested,
    airTempF:              nwsSnap.data?.air_temp_f ?? null,
    mode,
    forecastConfidence,
    daysOut,
    rain48hIn:             ctx.rain48hIn, // measured, same value the chips use (#51)
    activeCSOAdvisory,
    csoStatusUnavailable:  !activeCSOAdvisory && csoState.statusUnavailable,
    activeClosures,
    cso,
  };

  const result = await getOrGenerateMetro(input, escalate);

  if (!result) return { summary: null, source: null };
  return { summary: enforceDeterministicVerdicts(result.summary, input), source: result.source };
}

/**
 * Serve-time override (fresh, cached and stale rows alike): the river-wide
 * activity statuses and the rapids class come from the rules engine, never
 * the AI. The AI's note survives only where it agreed on the status.
 */
export function enforceDeterministicVerdicts(
  summary: MetroSummary,
  input: MetroSummaryInput,
): MetroSummary {
  const baseline = metroActivityBaseline(input);
  return {
    ...summary,
    activities: mergeAiNotes(
      baseline.map((b) => ({ slug: b.slug, status: b.status, note: b.baseReason })),
      summary.activities,
    ),
    // No gage, no class: a substituted 3 ft used to serve "Class I–II".
    rapids_class: input.metroState.upriver.gageFt !== null
      ? rapidsClass(input.metroState.upriver.gageFt).class
      : undefined,
  };
}
