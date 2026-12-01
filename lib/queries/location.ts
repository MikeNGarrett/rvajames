import { createServerClient } from '@/lib/supabase/server';
import type { AgeBucket } from '@/lib/url-state';
import { getOrGenerate } from '@/lib/ai/get-or-generate';
import type { InterpretLocationInput, WaterQualityInput } from '@/lib/ai/prompts/interpret-location';
import { LOCATION_SLUG_PATTERN } from '@/lib/ai/prompts/summarize-metro';
import { computeWqFreshness } from '@/lib/ai/prompts/interpret-location';
import {
  combinedLocationStatus,
  riverWideActivityStatuses,
  type ColdExposureResult,
} from '@/lib/safety/rules';
import {
  computeLocationActivities,
  type JoinedLocationActivity,
  type LocationActivityVerdict,
} from '@/lib/safety/location-activities';
import { getActiveStatusMap } from './location-status';
import {
  buildMetroVerdictContext,
  activityContextFor,
  advisoriesForDate,
  bacterialAdvisoryAt,
} from './verdict-context';
import { getStoredWeather } from './weather-days';
import { currentGaugeValues } from '@/lib/safety/data-freshness';
import {
  hasCurrentWaterQuality,
  samplingSeason,
  waterQualityState,
  type WaterQualityState,
} from '@/lib/safety/water-quality-season';
import { getLatestWaterQualityReading, getLatestReadingByStationCode, type WaterQualityReading } from './water-quality';
import { getStationConfig } from '@/lib/data/station-mapping';
import { mergeAiNotes } from '@/lib/ai/verdict-override';
import { resolveDateMode } from './date-range';
import { getUpstreamCsoForLocation, csoActivityFlags, type UpstreamCsoSignal } from '@/lib/safety/upstream-cso';
import thresholds from '@/lib/safety/thresholds.json';

export interface LocationDetail {
  id: string;
  slug: string;
  name: string;
  lat: number;
  lng: number;
  tags: string[];
  activities: { slug: string; name: string; minAge: number; requiresSwim: boolean }[];
  latestSnapshot: {
    gageFt: number | null;
    dischargeCfs: number | null;
    waterTempF: number | null;
    airTempF: number | null;
    fetchedAt: string;
    ageMinutes: number;
  } | null;
  deterministicStatus: {
    status: 'safe' | 'caution' | 'danger' | 'closed';
    label: string;
    reason: string;
  };
  /**
   * Rules-engine verdict per activity for this location and age bucket —
   * the source of truth for the activity matrix. AI notes are merged onto
   * these; AI statuses never override them.
   */
  deterministicActivities: LocationActivityVerdict[];
  interpretation: {
    status: 'safe' | 'caution' | 'danger' | 'flood';
    headline: string;
    body_md: string;
    activities: { slug: string; status: string; note: string }[];
    prep_items: string[];
    attribution: string[];
  } | null;
  activeAdvisories: {
    id: string;
    kind: string;
    severity: string;
    headline: string;
    body: string;
  }[];
  resources: {
    id: string;
    title: string;
    url: string;
    kind: 'official' | 'parks' | 'safety' | 'community';
    sort_order: number;
  }[];
  /**
   * Latest water quality reading for the mapped JRA station, capability
   * metadata from the station mapping, and the sampling-season state (the
   * panel shows an off-season card — no stale value — Labor Day → Memorial
   * Day).
   *
   * null when this slug has no mapped JRA station (e.g. USGS gauge slugs).
   * reading is null when the station has no samples at all.
   */
  waterQuality: {
    reading: WaterQualityReading | null;
    /** True when the primary station tests enterococcus (currently always false — all JRA stations are E. coli–only). */
    testsEnterococcus: boolean;
    state: WaterQualityState;
  } | null;
  /**
   * Upstream CSO signal. null when no active advisories from upstream outfalls
   * within the 48-hour window, or when the location has no lng (defensive).
   * null is equivalent to count === 0.
   */
  upstreamCso: UpstreamCsoSignal | null;
  /** Winter / cold / frost gate for the date — drives the cold banner. */
  coldExposure: ColdExposureResult;
}

const UPRIVER_STATION = '02037500';

/**
 * Options for getLocationDetail.
 *
 * skipInterpretation — when true, the function returns deterministic data
 * (snapshot, advisories, water quality, upstream CSO, resources) without
 * calling the AI. interpretation is set to null in the response.
 *
 * The location *page* passes this flag now (sub-goal 66) so the server
 * render no longer blocks on Anthropic latency. The /api/location-
 * interpretation route, which is the client-side AI fetcher, does NOT
 * pass the flag — it explicitly wants the AI result.
 */
export interface GetLocationDetailOptions {
  skipInterpretation?: boolean;
}

export async function getLocationDetail(
  slug: string,
  date: string,
  ageBucket: AgeBucket,
  opts: GetLocationDetailOptions = {},
): Promise<LocationDetail | null> {
  const supabase = await createServerClient('anon');

  // Fetch the access point location. Unpublished locations (locations.published=false)
  // are intentionally invisible — /locations/[slug] will 404 for them. This matches the
  // homepage grid which also excludes unpublished rows.
  const { data: loc } = await supabase
    .from('locations')
    .select('id, slug, name, lat, lng, tags')
    .eq('slug', slug)
    .eq('kind', 'access_point')
    .eq('published', true)
    .single();

  if (!loc) return null;

  // Resolve date mode early so we can pass forSelectedDate to the CSO query for
  // forecast dates. For observed mode, the default now()-anchored 48h window is
  // used; for forecast, we use date-overlap so the upstream signal reflects
  // advisory windows that cover the forecast date rather than "active right now."
  const { mode, daysOut, forecastConfidence } = resolveDateMode(date);

  // Resolve station config synchronously (no DB call) so we can kick off all
  // parallel fetches before entering the Promise.all.
  const stationConfig = getStationConfig(slug);

  // Kick off water quality and upstream CSO fetches before the Promise.all so
  // they run in parallel with the main DB queries.
  const wqPromise = getLatestWaterQualityReading(slug);
  const upstreamWatchCode = stationConfig?.upstreamWatchStations?.[0]?.code ?? null;
  const upstreamWatchPromise: Promise<WaterQualityReading | null> = upstreamWatchCode
    ? getLatestReadingByStationCode(upstreamWatchCode)
    : Promise.resolve(null);
  const upstreamCsoPromise = loc.lng != null
    ? getUpstreamCsoForLocation(
        Number(loc.lng),
        thresholds.cso.swim_hold_hours,
        mode === 'forecast' ? date : undefined,
      )
    : Promise.resolve<UpstreamCsoSignal>({ count: 0, mostRecentAt: null, outfalls: [], statusUnavailable: false });

  // Run parallel queries
  const [
    { data: locActivities },
    { data: gaugeRow },
    { data: advisories },
    { data: nwsSnap },
    { data: resourceRows },
    statusMap,
    storedWeather,
  ] = await Promise.all([
    supabase
      .from('location_activities')
      .select('min_age_override, activities(slug, name, min_age, requires_swim)')
      .eq('location_id', loc.id),
    // Gauge data comes from the upriver gauge location, not the access point
    supabase
      .from('locations')
      .select('id')
      .eq('usgs_station_id', UPRIVER_STATION)
      .eq('kind', 'gauge')
      .single(),
    supabase
      .from('advisories')
      .select('id, kind, severity, headline, body, location_ids, effective_from, effective_to')
      .or(`effective_to.is.null,effective_to.gte.${new Date().toISOString()}`),
    supabase
      .from('conditions_snapshots')
      .select('air_temp_f, precip_in, fetched_at')
      .eq('source', 'nws_hourly')
      .order('fetched_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('location_resources')
      .select('id, title, url, kind, sort_order')
      .eq('location_id', loc.id)
      .order('sort_order'),
    // Operational closures — previously not applied on the detail page, so a
    // closed location read "Good conditions" here while the homepage said
    // closed.
    getActiveStatusMap(new Date()),
    getStoredWeather(),
  ]);

  // Fetch latest snapshot for the upriver gauge
  const gaugeLocationId = gaugeRow?.id ?? null;
  const { data: snapshots } = gaugeLocationId
    ? await supabase
        .from('conditions_snapshots')
        .select('gage_ft, discharge_cfs, water_temp_f, air_temp_f, fetched_at')
        .eq('location_id', gaugeLocationId)
        .eq('source', 'usgs')
        .order('fetched_at', { ascending: false })
        .limit(1)
    : { data: null };

  const joinedActivities: (JoinedLocationActivity & { requiresSwim: boolean })[] =
    (locActivities ?? []).flatMap((la) => {
      const raw = la.activities as unknown;
      const a = (Array.isArray(raw) ? raw[0] : raw) as
        { slug: string; name: string; min_age: number; requires_swim: boolean } | null;
      return a
        ? [{
            min_age_override: la.min_age_override,
            activity: { slug: a.slug, name: a.name, min_age: a.min_age },
            requiresSwim: a.requires_swim,
          }]
        : [];
    });
  const activities = joinedActivities.map((la) => ({
    slug: la.activity.slug,
    name: la.activity.name,
    minAge: la.min_age_override ?? la.activity.min_age,
    requiresSwim: la.requiresSwim,
  }));
  const activitySlugs = activities.map((a) => a.slug);

  // Await the water quality and CSO fetches (all kicked off in parallel above).
  const [wqReading, upstreamWatchReading, upstreamCsoRaw] = await Promise.all([
    wqPromise,
    upstreamWatchPromise,
    upstreamCsoPromise,
  ]);
  // Kept when there's something to say: overflows upstream, or a status we
  // couldn't confirm. null = confirmed clear.
  const upstreamCso: UpstreamCsoSignal | null =
    upstreamCsoRaw.count > 0 || upstreamCsoRaw.statusUnavailable ? upstreamCsoRaw : null;

  const testsEnterococcus =
    stationConfig?.primaryStations.some((s) => s.bacteria.includes('enterococcus')) ?? false;
  const wqState = waterQualityState(wqReading ? { daysOld: wqReading.daysOld } : null, date);
  const waterQuality = stationConfig
    ? { reading: wqReading, testsEnterococcus, state: wqState }
    : null;
  const watchState = waterQualityState(
    upstreamWatchReading ? { daysOld: upstreamWatchReading.daysOld } : null, date,
  );

  // Build structured water quality input for the AI per-call message. Only
  // CURRENT readings (≤14 days) are passed: off-season the AI gets no numbers
  // at all, just the season note — it used to be fed 53-day-old values.
  const waterQualityInput: WaterQualityInput | null = stationConfig
    ? {
        primaryStation: wqReading && hasCurrentWaterQuality(wqState)
          ? {
              stationCode:            wqReading.stationCode ?? '',
              stationName:            wqReading.stationName,
              ecoliCfuPer100ml:       wqReading.ecoliCfuPer100ml,
              enterococciCfuPer100ml: wqReading.enterococciCfuPer100ml,
              daysOld:                wqReading.daysOld,
              freshness:              computeWqFreshness(wqReading.daysOld),
              testsEnterococcus,
            }
          : null,
        watchStation: upstreamWatchReading && hasCurrentWaterQuality(watchState)
          ? {
              stationCode:      upstreamWatchReading.stationCode ?? '',
              stationName:      upstreamWatchReading.stationName,
              ecoliCfuPer100ml: upstreamWatchReading.ecoliCfuPer100ml,
              daysOld:          upstreamWatchReading.daysOld,
              freshness:        computeWqFreshness(upstreamWatchReading.daysOld),
            }
          : null,
      }
    : null;

  const snap = snapshots?.[0] ?? null;
  // Values the verdicts may use: past the freshness window they're
  // unavailable (null). The Current Conditions block below still shows the
  // stored reading with its age.
  const current = currentGaugeValues(snap);
  const latestSnapshot = snap
    ? {
        gageFt: snap.gage_ft,
        dischargeCfs: snap.discharge_cfs,
        waterTempF: snap.water_temp_f,
        airTempF: snap.air_temp_f ?? nwsSnap?.air_temp_f ?? null,
        fetchedAt: snap.fetched_at,
        ageMinutes: Math.round((Date.now() - new Date(snap.fetched_at).getTime()) / 60_000),
      }
    : null;

  // This location's advisories that cover the selected date (NWS rows carry
  // their onset, so tonight's Freeze Warning belongs to tomorrow).
  const scopedAdvisories = advisoriesForDate(advisories ?? [], date)
    .filter((a) => a.location_ids.length === 0 || a.location_ids.includes(loc.id));
  const activeAdvisories = scopedAdvisories
    .map((a) => ({ id: a.id, kind: a.kind, severity: a.severity, headline: a.headline, body: a.body }));

  // Same context builder as the homepage. Water temp is the latest observed
  // reading in both modes (AHPS has none; it moves slowly over a few days).
  const metroCtx = buildMetroVerdictContext({
    date,
    waterTempF: current.waterTempF,
    advisories: scopedAdvisories,
    ...storedWeather,
  });
  const opStatus = statusMap.get(loc.id) ?? null;
  const gageFt = current.gageFt;

  // Deterministic status (always available, no AI)
  const deterministicStatus = combinedLocationStatus({
    metro:         { gageFt, precip48hIn: metroCtx.rain48hIn },
    advisories:    scopedAdvisories,
    locationId:    loc.id,
    locationSlug:  loc.slug,
    activitySlugs,
    water:         metroCtx.water,
    cold:          metroCtx.cold.tier,
    coldKind:      metroCtx.cold.kind,
    operationalStatus: opStatus
      ? { kind: opStatus.kind, reason: opStatus.reason, affects: opStatus.affects }
      : null,
    upstreamCso,
  });

  const activityContext = activityContextFor(metroCtx, {
    ageBucket,
    gageFt,
    locationSlug:      loc.slug,
    activitySlugs,
    ...csoActivityFlags(upstreamCso),
    hasCurrentWaterQuality: hasCurrentWaterQuality(wqState),
    bacterialAdvisoryActive: bacterialAdvisoryAt(scopedAdvisories, loc.id),
  });
  const deterministicActivities = computeLocationActivities({
    locationActivities: joinedActivities,
    ageBucket,
    context: activityContext,
    // Always computed: a null gage yields "river level unavailable" cautions.
    riverwideVerdicts: riverWideActivityStatuses({ ...activityContext, upriverGageFt: gageFt }),
  });

  // AI interpretation — the expensive call. Skipped server-side when the
  // page is rendering deterministic content + delegating the AI fetch to
  // the client (sub-goal 66's split). The /api/location-interpretation
  // route still passes the default (skipInterpretation: false) to do the
  // actual AI work.
  let interpretation: LocationDetail['interpretation'] = null;

  if (!opts.skipInterpretation) {
    // Escalated model only for a storm watch/warning or a winter stay-home
    // day — not every high-severity row (Freeze Warnings, bacteria hits).
    const escalate =
      metroCtx.severe.tier === 'warning' || metroCtx.severe.tier === 'watch'
      || metroCtx.cold.tier === 'severe';

    const interpretInput: InterpretLocationInput = {
      date,
      locationSlug: loc.slug,
      locationName: loc.name,
      ageBucket,
      mode,
      forecastConfidence,
      daysOut,
      gageFt: current.gageFt,
      dischargeCfs: current.dischargeCfs,
      // Water temperature not available in AHPS forecast — omit so the AI doesn't
      // report a stale or live reading as if it were forecast data.
      waterTempF: mode === 'forecast' ? null : current.waterTempF,
      airTempF: snap?.air_temp_f ?? nwsSnap?.air_temp_f ?? null,
      precip24hIn: null, // NWS stores probability not measured inches; TODO: wire actual precip
      dataAgeMinutes: mode === 'forecast' ? null : (latestSnapshot?.ageMinutes ?? null),
      activeAdvisoryHeadlines: activeAdvisories.map((a) => a.headline),
      // Deterministic severe-weather gate — directs the AI to suppress activity
      // recommendations under an active NWS watch/warning.
      severeWeather: metroCtx.severe,
      cold: { tier: metroCtx.cold.tier, message: metroCtx.cold.message, detail: metroCtx.cold.detail },
      water: { band: metroCtx.water.band, source: metroCtx.water.source },
      // The age-filtered deterministic list — the AI writes notes for exactly
      // these and copies their statuses (enforced again below).
      availableActivitySlugs: deterministicActivities.map((a) => a.slug),
      deterministicActivities: deterministicActivities.map((a) => ({
        slug: a.slug, status: a.status, baseReason: a.note,
      })),
      deterministicStatus: { status: deterministicStatus.status, reason: deterministicStatus.reason },
      waterQuality: waterQualityInput,
      bacteriaSeason: (() => {
        const season = samplingSeason(date);
        return { inSeason: season.inSeason, nextSeasonStart: season.nextSeasonStart };
      })(),
      // Project to count-only shape for the AI prompt (sub-goal 96).
      // UpstreamCsoSignal still carries the full outfalls array for the UI
      // (UpstreamCsoPanel) but the AI input intentionally omits outfall names.
      upstreamCso: upstreamCso
        ? { count: upstreamCso.count, mostRecentAt: upstreamCso.mostRecentAt, statusUnavailable: upstreamCso.statusUnavailable }
        : null,
    };

    const genResult = await getOrGenerate(interpretInput, loc.id, escalate);

    if (genResult) {
      // Serve-time override (fresh, cached and stale rows alike): statuses
      // come from the rules engine; an AI note survives only where the AI
      // agreed on the status.
      interpretation = {
        status: deterministicStatus.status === 'closed' ? 'danger' : deterministicStatus.status,
        headline: genResult.interpretation.headline,
        body_md: genResult.interpretation.body_md,
        activities: mergeAiNotes(
          deterministicActivities.map((a) => ({ slug: a.slug, status: a.status, note: a.note })),
          genResult.interpretation.activities,
        ),
        prep_items: genResult.interpretation.prep_items,
        attribution: genResult.interpretation.attribution,
      };
    }
  }

  return {
    id: loc.id,
    slug: loc.slug,
    name: loc.name,
    lat: Number(loc.lat),
    lng: Number(loc.lng),
    tags: loc.tags,
    activities,
    latestSnapshot,
    deterministicStatus,
    deterministicActivities,
    interpretation,
    activeAdvisories,
    resources: (resourceRows ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      url: r.url,
      kind: r.kind as 'official' | 'parks' | 'safety' | 'community',
      sort_order: r.sort_order,
    })),
    waterQuality,
    upstreamCso,
    coldExposure: metroCtx.cold,
  };
}

export async function getAllLocationSlugs(): Promise<string[]> {
  const supabase = await createServerClient('anon');
  // Sitemap excludes unpublished locations so search engines don't index them.
  const { data } = await supabase
    .from('locations')
    .select('slug')
    .eq('kind', 'access_point')
    .eq('published', true);
  return data?.map((l) => l.slug) ?? [];
}

/**
 * Lightweight name-only lookup for the slug → display-name mapping.
 *
 * Used by app/locations/[slug]/page.tsx generateMetadata() so SEO + social
 * preview titles don't fall back to the raw slug for new locations. The
 * full getLocationDetail() is overkill for metadata generation (it
 * resolves water quality, CSO state, advisories, etc.) — this version
 * issues a single single-row query.
 *
 * Returns null when the slug doesn't exist OR the location is
 * unpublished, matching getLocationDetail's visibility semantics.
 *
 * SEC-8 (security audit 2026-12-01): callers must NOT fall back to the raw
 * slug on null. The slug is attacker-controlled URL text; rendering it put
 * arbitrary words on an official RVA James share card. Anything that isn't
 * slug-shaped is rejected here without a DB round-trip.
 */
export async function getLocationNameBySlug(slug: string): Promise<string | null> {
  if (!LOCATION_SLUG_PATTERN.test(slug)) return null;
  const supabase = await createServerClient('anon');
  const { data } = await supabase
    .from('locations')
    .select('name')
    .eq('slug', slug)
    .eq('kind', 'access_point')
    .eq('published', true)
    .maybeSingle();
  return data?.name ?? null;
}
