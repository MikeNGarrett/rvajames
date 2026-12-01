/**
 * Server-side resolver for the Richmond Conditions section — sub-goal 90.
 *
 * Composes the deterministic data slice the <RichmondConditionsSection>
 * component renders. All inputs come from already-ingested sources:
 *   - NWS hourly forecast → conditions_snapshots[source='nws_hourly'].payload
 *     (periods + open_meteo_hourly array)
 *   - USGS upriver gauge → metroState.upriver (gage_ft, water_temp_f)
 *   - Advisories + CSO state → computeCsoState() + active advisory rows
 *   - Closures → active_statuses with kind='closed' or 'closed_indefinite'
 *
 * The component takes the result as a prop; this resolver runs server-side
 * in the page render. No client-side AI involvement here — the rules
 * engine + computed apparent-temp/wet-bulb give us a complete answer.
 *
 * Failure mode: returns sensible defaults when data is missing rather than
 * throwing. Null waterTempF/uv/etc. are handled by the rules engine and the
 * UI component; the section ALWAYS renders.
 */

import { createServerClient } from '@/lib/supabase/server';
import { computeCsoState } from './today';
import type { MetroRiverState } from './river-segment';
import {
  swimToday,
  happinessIndex,
  happinessAdvisorySeverity,
  nextHoursOutlook,
  headlineForRichmondConditions,
  type HourlyForecast,
} from '@/lib/safety/rules';
import { coldAirZone } from '@/lib/safety/cold-season';
import { metroWaterQualityStatus } from '@/lib/safety/water-quality-season';
import { getAllLatestWaterQualityReadings } from './water-quality';
import { activityContextFor, advisoriesForDate, buildMetroVerdictContext } from './verdict-context';
import { storedWeatherFromPayload } from './weather-days';
import type { AgeBucket } from '@/lib/url-state';
import { apparentTemperatureF, parseNwsWindMph } from '@/lib/utils/apparent-temp';
import { wetBulbF, heatStressZone, type HeatStressZone } from '@/lib/utils/wet-bulb';
import { etHourKeyFromDate, etHourKeyFromIso, pickHourByKey } from '@/lib/utils/et-hours';
import type { RichmondConditionsData } from '@/components/richmond/RichmondConditionsSection';

/** Shape of one Open-Meteo hour as persisted in the snapshot payload. */
interface OpenMeteoHour {
  time:        string;
  uv:          number | null;
  humidityPct: number | null;
  windMph:     number | null;
  precipPct:   number | null;
  ambientF:    number | null;
}

/** Shape of one NWS hourly period as persisted in the snapshot payload. */
interface NwsPeriod {
  startTime:     string;
  temperature:   number;
  shortForecast: string;
  windSpeed?:    string;
  probabilityOfPrecipitation?: { value: number | null };
}

/**
 * Reads the latest NWS+Open-Meteo snapshot, builds the rules-engine inputs,
 * and runs the four deterministic rules to produce the section's full data
 * slice. Caller passes `metroState` (already fetched for the river panel)
 * to avoid a redundant USGS round-trip, and the youngest-age bucket — the
 * swim tile is the swim/wade verdict for that age (cold water × age).
 */
export async function getRichmondConditionsData(
  date: string,
  metroState: MetroRiverState,
  ageBucket: AgeBucket,
): Promise<RichmondConditionsData> {
  const supabase = await createServerClient('anon');

  // ── 1. Latest NWS hourly snapshot (includes open_meteo_hourly) ────────────
  const { data: snapshot } = await supabase
    .from('conditions_snapshots')
    .select('payload, fetched_at')
    .eq('source', 'nws_hourly')
    .order('fetched_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const payload = (snapshot?.payload ?? {}) as {
    periods?:           NwsPeriod[];
    open_meteo_hourly?: OpenMeteoHour[] | null;
    daily_summary?:     unknown;
    rain_hourly?:       unknown;
  };
  const periods  = payload.periods ?? [];
  const omHours  = payload.open_meteo_hourly ?? [];

  // ── 2. CSO + advisory state ───────────────────────────────────────────────
  const cso = await computeCsoState(date);
  const csoActiveRecent =
    cso.activelyDischarging.count > 0 || cso.advisoriesOnSelectedDate.count > 0;

  const { data: advisoriesRows } = await supabase
    .from('advisories')
    .select('kind, severity, headline, location_ids, effective_from, effective_to')
    .or(`effective_to.is.null,effective_to.gte.${new Date().toISOString()}`);
  // Only alerts covering today (NWS rows carry their onset).
  const advisories = advisoriesForDate(advisoriesRows ?? [], date);

  // Shared verdict context: water band (reading, else month default), the
  // storm/heat gate and the winter/cold gate — the same one the location
  // cards and chips use, so the tile and the chips can't disagree.
  const upriver = metroState.upriver;
  const metroCtx = buildMetroVerdictContext({
    date,
    waterTempF: upriver.waterTempF,
    advisories,
    ...storedWeatherFromPayload(payload),
  });
  const severeWeather = metroCtx.severe;

  // Winter/cold/frost alerts are scored through the cold tier instead.
  const maxSeverity = happinessAdvisorySeverity(advisories);

  // ── 3. Closures at top river locations ────────────────────────────────────
  // Curated subset — these are the marquee family destinations whose status
  // most affects the headline "great day to head out" framing. Not "all
  // published locations" by design — a closure at, say, Dock Street Park
  // shouldn't drag the metro-wide signal. Added huguenot-flatwater 2026-06-05
  // (migration 0017+): JRA-tested swim + family-friendly calm-water put-in
  // upstream of the rapids.
  const TOP_LOCATIONS = [
    'belle-isle', 'pony-pasture', 'texas-beach',
    'browns-island', 'mayo-island', 'pump-house',
    'huguenot-flatwater',
  ];
  const { data: locationRows } = await supabase
    .from('locations')
    .select('id, slug')
    .in('slug', TOP_LOCATIONS);
  const topIds = (locationRows ?? []).map((l) => l.id);

  let closuresAtTopLocations = 0;
  if (topIds.length > 0) {
    const { count } = await supabase
      .from('location_status')
      .select('*', { count: 'exact', head: true })
      .in('location_id', topIds)
      .in('kind', ['closed', 'closed_indefinite'])
      .lte('effective_from', new Date().toISOString())
      .or(`effective_to.is.null,effective_to.gte.${new Date().toISOString()}`);
    closuresAtTopLocations = count ?? 0;
  }

  // A JRA exceedance at one of these marquee spots' OWN stations. Upstream-
  // watch advisories are 'low' (a leading indicator, not a hit), and a hit
  // at, say, Chapel Island's kayak launch shouldn't tell every family in
  // Richmond to avoid swimming.
  const bacterialAdvisoryActive = advisories.some(
    (a) => a.kind === 'water_quality' && a.severity !== 'low'
      && (a.location_ids ?? []).some((id) => topIds.includes(id)),
  );

  // ── 4. Compute apparent-temp + wet-bulb from current hour ─────────────────
  // Open-Meteo hours are anchored to 00:00 TODAY ET (the ingest requests
  // &timezone=America/New_York with no start_hour), so omHours[0] is ALWAYS
  // today's midnight — NOT the current hour. Select by real wall-clock ET
  // hour instead. See lib/utils/et-hours.ts for the full bug writeup
  // (fixed 2026-06-09; previously surfaced "feels like 62°F / UV 0" on a
  // summer afternoon because it was reading the overnight low).
  const nowHourKey = etHourKeyFromDate(new Date());
  const currentHour = pickHourByKey(omHours, nowHourKey);
  // ambientF falls back to NWS periods[0] (correctly anchored to the current
  // hour by the weather.gov hourly endpoint) when the Open-Meteo current
  // hour is absent — e.g. a stale snapshot whose hours are all a prior day.
  const ambientF  = currentHour?.ambientF ?? periods[0]?.temperature ?? null;
  const humidity  = currentHour?.humidityPct ?? null;
  // Wind falls back to the NWS hourly windSpeed — wind chill needs only wind,
  // so a missing Open-Meteo hour must not silently drop it.
  const windMph   = currentHour?.windMph ?? parseNwsWindMph(periods[0]?.windSpeed) ?? null;
  const uvNow     = currentHour?.uv ?? null;

  // Null when there's no air temperature at all: the tile shows "—" and the
  // score takes no air penalty. (A former 75°F fallback made a missing
  // January reading look like a perfect day.)
  const apparentTempF =
    ambientF !== null ? apparentTemperatureF(ambientF, humidity, windMph) : null;
  const wetBulbValueF =
    ambientF !== null && humidity !== null ? wetBulbF(ambientF, humidity) : (ambientF ?? 70) - 5;
  const heatZone: HeatStressZone = heatStressZone(wetBulbValueF);

  // ── 5. Build HourlyForecast[] for nextHoursOutlook (next 4h) ──────────────
  // Align NWS periods + Open-Meteo by ET calendar-hour KEY, not by array
  // index. The two sources start at different hours (NWS at the current hour,
  // Open-Meteo at today's midnight), so index-zipping mismatched humidity/wind
  // against temperature. NWS provides shortForecast + temperature (and is the
  // current-hour anchor); Open-Meteo provides humidity + wind for apparent-temp.
  const omByHourKey = new Map(omHours.map((h) => [etHourKeyFromIso(h.time), h]));
  const hourly: HourlyForecast[] = periods.slice(0, 4).map((p) => {
    const om = omByHourKey.get(etHourKeyFromIso(p.startTime));
    const hH = om?.humidityPct ?? humidity;
    const hW = om?.windMph ?? parseNwsWindMph(p.windSpeed) ?? windMph;
    return {
      startTimeIso:    p.startTime,
      ambientF:        p.temperature,
      apparentF:       apparentTemperatureF(p.temperature, hH, hW),
      precipChancePct: p.probabilityOfPrecipitation?.value ?? om?.precipPct ?? 0,
      shortForecast:   p.shortForecast,
    };
  });
  const outlook = nextHoursOutlook(hourly, 4);

  // Sparkline for the FeelsLikeTile — apparent-temp series across the
  // 4h window. Time values are unix ms for the existing <Sparkline>
  // primitive.
  const feelsLikeSparkPoints = hourly.map((h) => ({
    t: new Date(h.startTimeIso).getTime(),
    v: h.apparentF,
  }));

  // ── 6. Water quality — the same marquee spots, season-aware ─────────────
  // Latest sample per mapped station for TOP_LOCATIONS. Off-season with
  // nothing current → 'untested' ("Not tested (off-season)") rather than
  // silence, which read as "fine"; in season with late results → null.
  const wqBySlug = await getAllLatestWaterQualityReadings();
  const metroWq = metroWaterQualityStatus(
    TOP_LOCATIONS.flatMap((slug) => {
      const r = wqBySlug[slug];
      return r ? [{ daysOld: r.daysOld, ecoli: r.ecoliCfuPer100ml, entero: r.enterococciCfuPer100ml }] : [];
    }),
    date,
  );
  const waterQualityStatus = metroWq.status;

  // ── 7. Run the rules engine ───────────────────────────────────────────────
  // The swim tile is the metro swim + wade verdict at this age: Westham gage,
  // water band, CSO, bacteria (untested off-season), storm and cold gates.
  const waterTempF = upriver.waterTempF;
  const swim = swimToday(
    activityContextFor(metroCtx, {
      ageBucket,
      gageFt:                 upriver.gageFt,
      locationSlug:           '',
      activitySlugs:          ['swim', 'wade'],
      activeCSOAdvisory:      csoActiveRecent,
      csoStatusUnavailable:   cso.statusUnavailable,
      hasCurrentWaterQuality: metroWq.hasCurrent,
      bacterialAdvisoryActive,
    }),
  );

  const happiness = happinessIndex({
    waterTempF,
    waterBand:      metroCtx.water.band,
    apparentTempF,
    wetBulbF:       wetBulbValueF,
    precip4hChance: outlook.precipitationChance,
    uv:             uvNow ?? 5,                  // 5 = moderate fallback when null
    advisorySeverity: maxSeverity,
    closuresAtTopLocations,
    coldTier:       metroCtx.cold.tier,
  });

  const coldZone = coldAirZone(apparentTempF);
  const headline = headlineForRichmondConditions(
    happiness.band, swim.status, heatZone, severeWeather.tier,
    { cold: metroCtx.cold, waterBand: metroCtx.water.band, airZone: coldZone },
  );


  return {
    headline,
    swim,
    happiness,
    apparentTempF,
    heatZone,
    coldZone,
    outlook,
    waterTempF,
    waterQualityStatus,
    uv:                   uvNow,
    feelsLikeSparkPoints: feelsLikeSparkPoints.length >= 2 ? feelsLikeSparkPoints : undefined,
  };
}
