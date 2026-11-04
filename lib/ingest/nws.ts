import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import type { Json } from '@/lib/supabase/types';
import type { RunResult } from './run';
import { USER_AGENT } from './user-agent';
import { reconcileNwsAdvisories } from './nws-reconcile';
import {
  OpenMeteoDailySchema,
  summarizeWeatherDays,
  type WeatherDaySummary,
} from '@/lib/safety/weather-days';
import { observedRainHours, totalRainIn, type RainHour } from '@/lib/safety/rainfall';
import { formatRichmondDate } from '@/lib/utils/date-tz';

const NWS_HEADERS = { 'User-Agent': USER_AGENT, Accept: 'application/json' };

// Richmond, VA grid: AKQ office, grid 45,76 — the 2.5 km cell containing
// Belle Isle (api.weather.gov/points/37.5289,-77.4618 → AKQ 45,76, verified
// 2026-11-03). Until then this read AKQ 36,78, whose cell is centered at
// 37.589,-77.695 — west of Short Pump, ~14 mi from the river — so the
// hourly temps, wind and precip described the wrong place.
const NWS_HOURLY_URL = 'https://api.weather.gov/gridpoints/AKQ/45,76/forecast/hourly';
// Active alerts — queried PER POINT across the park footprint and unioned.
// Why not ?area=VA + an areaDesc keyword match: NWS scopes alerts by zone/
// county UGC codes, and the areaDesc text frequently omits the City of
// Richmond by name even when the alert covers it — so a substring filter
// drops real Richmond watches (and false-matches "Richmond County" on the
// Northern Neck, ~50 mi away). A ?point= query returns every alert whose zone
// covers that point. Two anchors span the park: central city + western reach.
const NWS_ALERT_POINTS: ReadonlyArray<readonly [number, number]> = [
  [37.5407, -77.4360], // Belle Isle — central city / downtown reach
  [37.5402, -77.5247], // Pony Pasture — western park (Chesterfield/Goochland)
];
const nwsAlertsUrl = (lat: number, lon: number) =>
  `https://api.weather.gov/alerts/active?point=${lat},${lon}&status=actual`;

/**
 * Open-Meteo hourly forecast — sub-goals 86 + 90.
 *
 * Why Open-Meteo at all (sub-goal 86 rationale): NWS does NOT expose
 * UV index in their JSON API (verified 2026-05-31: the gridpoint
 * endpoint has 59 properties, none of them UV). The official NWS UV
 * product is text-only.
 *
 * Why MORE fields (sub-goal 90 expansion): the Richmond Conditions
 * rules engine (sub-goal 87) needs:
 *   - apparentTempF (Rothfusz/wind chill) → needs RH + wind speed
 *   - wetBulbF (Stull approximation)      → needs RH
 *   - nextHoursOutlook precip chance      → needs precip probability
 * NWS's /forecast/hourly endpoint has temperature + precip probability
 * but NOT humidity or numeric wind (only a "10 mph" string). Pulling
 * the same fields from Open-Meteo gives us a clean numeric source.
 *
 * Coords are Belle Isle (~river mid-point). All values are regional
 * at this scale — single fetch covers all 9 access points.
 *
 * Failure path: returns null. NWS ingest still completes; consumers
 * handle null per-field as neutral (no UV penalty, can't compute
 * apparent-temp → fall back to ambient, etc.).
 */
const OPEN_METEO_HOURLY_URL =
  'https://api.open-meteo.com/v1/forecast' +
  '?latitude=37.54&longitude=-77.43' +
  '&hourly=uv_index,relative_humidity_2m,wind_speed_10m,precipitation_probability,temperature_2m,precipitation' +
  // Cold-season Phase 2: daily lows/highs, feels-like range, snowfall and the
  // day's weather code for today + 3 days (the app's date window). Same
  // request, a few hundred bytes — far lighter than the NWS gridpoint feed.
  '&daily=temperature_2m_min,temperature_2m_max,apparent_temperature_min,apparent_temperature_max,snowfall_sum,weather_code' +
  '&temperature_unit=fahrenheit' +
  '&wind_speed_unit=mph' +
  '&precipitation_unit=inch' +
  '&timezone=America/New_York' +
  '&forecast_days=4' +
  // Measured rain for the post-rain bacteria hold (backlog #51): two days of
  // hourly `precipitation` BEFORE today. Every array in the response now starts
  // 48 h earlier, so the consumers below re-anchor to today's midnight.
  '&past_days=2';

const HourlyPeriodSchema = z.object({
  number: z.number(),
  startTime: z.string(),
  endTime: z.string(),
  temperature: z.number(),
  temperatureUnit: z.string(),
  windSpeed: z.string(),
  windDirection: z.string(),
  shortForecast: z.string(),
  probabilityOfPrecipitation: z.object({ value: z.number().nullable() }).optional(),
});

const HourlyForecastSchema = z.object({
  properties: z.object({
    periods: z.array(HourlyPeriodSchema),
  }),
});

// Open-Meteo hourly response — sub-goal 90 expanded shape.
// Defensive: Open-Meteo is generally reliable but their schema can grow
// new fields; we only consume what we need.
const OpenMeteoHourlySchema = z.object({
  // Optional so a daily-block hiccup never costs us the hourly data.
  daily: OpenMeteoDailySchema.optional(),
  hourly: z.object({
    time:                       z.array(z.string()),
    uv_index:                   z.array(z.number().nullable()),
    relative_humidity_2m:       z.array(z.number().nullable()),
    wind_speed_10m:             z.array(z.number().nullable()),
    precipitation_probability:  z.array(z.number().nullable()),
    temperature_2m:             z.array(z.number().nullable()),
    // Optional: a missing precipitation array must cost us the rain hold only,
    // never the UV / wind / humidity data the rest of the app reads.
    precipitation:              z.array(z.number().nullable()).optional(),
  }),
});

/** Single hourly record persisted into conditions_snapshots.payload.open_meteo_hourly. */
export interface OpenMeteoHour {
  time:        string;          // local ET ISO ("YYYY-MM-DDTHH:mm")
  uv:          number | null;
  humidityPct: number | null;
  windMph:     number | null;
  precipPct:   number | null;
  ambientF:    number | null;   // cross-check vs NWS temperature
}

export interface OpenMeteoResult {
  hourly: OpenMeteoHour[];
  /** Per-day summary (America/New_York days); [] when the daily block is missing. */
  daily:  WeatherDaySummary[];
  /** Measured hourly rain over the 48 h before now; [] when precipitation is missing. */
  rainHours: RainHour[];
  /** Total of rainHours; null when the precipitation array was absent (unknown ≠ 0). */
  rain48hIn: number | null;
}

/**
 * Parse an Open-Meteo response into the stored shapes. Pure (the clock is
 * injected) so the past_days re-anchoring and the rain extraction are testable
 * against a fixture. Returns null when the response fails the schema.
 */
export function buildOpenMeteoResult(json: unknown, now: Date): OpenMeteoResult | null {
  const parsed = OpenMeteoHourlySchema.safeParse(json);
  if (!parsed.success) {
    console.warn('[nws] Open-Meteo response failed schema parse; skipping supplemental data');
    return null;
  }
  const h = parsed.data.hourly;
  // past_days=2 prepends 48 h to every array. The stored hourly list and the
  // daily summary have always begun at today's ET midnight — keep that, so
  // nothing downstream sees yesterday's hours. (Open-Meteo's array is a
  // wall-clock label grid, so "today" is found by label, not by index math.)
  const today = formatRichmondDate(now);
  const start = Math.max(0, h.time.findIndex((t) => t.startsWith(today)));
  // Zip parallel arrays into a single records list, slice to the
  // same 24h horizon as the NWS hourly forecast.
  const hourly = h.time.slice(start, start + 24).map((t, j) => {
    const i = start + j;
    return {
      time:        t,
      uv:          h.uv_index[i]                   ?? null,
      humidityPct: h.relative_humidity_2m[i]       ?? null,
      windMph:     h.wind_speed_10m[i]             ?? null,
      precipPct:   h.precipitation_probability[i]  ?? null,
      ambientF:    h.temperature_2m[i]             ?? null,
    };
  });
  const daily = parsed.data.daily
    ? summarizeWeatherDays(parsed.data.daily).filter((d) => d.date >= today)
    : [];
  if (!parsed.data.daily) console.warn('[nws] Open-Meteo response had no daily block; day summary omitted');
  // Observed hours only (stamped ≤ now); the same array also carries forecast rain.
  const rainHours = h.precipitation ? observedRainHours(h.time, h.precipitation, now) : [];
  if (!h.precipitation) console.warn('[nws] Open-Meteo response had no precipitation; rain hold unavailable');
  return { hourly, daily, rainHours, rain48hIn: h.precipitation ? totalRainIn(rainHours) : null };
}

/**
 * Fetch the hourly + daily weather forecast from Open-Meteo. Returns null on
 * any failure — never throws — so the NWS ingest can continue with the
 * supplemental data omitted rather than failing the whole cron run.
 */
async function fetchOpenMeteoHourly(): Promise<OpenMeteoResult | null> {
  try {
    const resp = await fetch(OPEN_METEO_HOURLY_URL, {
      headers: { Accept: 'application/json' },
      signal:  AbortSignal.timeout(10_000),
    });
    if (!resp.ok) {
      console.warn(`[nws] Open-Meteo fetch returned ${resp.status}; skipping supplemental data`);
      return null;
    }
    return buildOpenMeteoResult(await resp.json(), new Date());
  } catch (err) {
    console.warn(`[nws] Open-Meteo fetch threw; skipping supplemental data: ${String(err)}`);
    return null;
  }
}

const AlertPropertiesSchema = z.object({
  // NWS-supplied unique ID for this alert broadcast — used as source_id for
  // upsert dedup so re-broadcasts of the same active alert produce 0 new rows.
  id: z.string(),
  event: z.string(),
  severity: z.enum(['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown']),
  headline: z.string().nullable(),
  description: z.string().nullable(),
  effective: z.string(),
  // When the hazard begins (can be hours after `effective`, the issue time).
  onset: z.string().nullable().optional(),
  expires: z.string().nullable(),
  areaDesc: z.string(),
  // CAP message type: Alert | Update | Cancel. An Update/Cancel names the
  // alert(s) it supersedes in `references[].identifier` (same URN form as `id`).
  // Both optional so a schema hiccup never costs us the whole alert feed.
  messageType: z.string().optional(),
  references: z.array(z.object({ identifier: z.string().optional() })).optional(),
});

const AlertSchema = z.object({
  properties: AlertPropertiesSchema,
});

const AlertsResponseSchema = z.object({
  features: z.array(AlertSchema),
});

function nwsSeverityToLocal(
  s: string,
): 'low' | 'moderate' | 'high' | 'extreme' {
  switch (s) {
    case 'Extreme': return 'extreme';
    case 'Severe': return 'high';
    case 'Moderate': return 'moderate';
    default: return 'low';
  }
}

function alertKind(event: string): 'flood_watch' | 'flood_warning' | 'flood_advisory' | 'general' {
  const lower = event.toLowerCase();
  if (lower.includes('flood warning')) return 'flood_warning';
  if (lower.includes('flood watch')) return 'flood_watch';
  if (lower.includes('flood advisory')) return 'flood_advisory';
  return 'general';
}

export async function runNwsIngestion(): Promise<RunResult> {
  const supabase = await createServerClient('service');
  let rowsWritten = 0;

  // --- Hourly forecast snapshot (NWS) + UV (Open-Meteo) in parallel ---
  // Open-Meteo's UV pull is independent of NWS; running them concurrently
  // saves ~300 ms on the cron's total runtime under typical latency.
  const [hourlyResp, openMeteo] = await Promise.all([
    fetch(NWS_HOURLY_URL, {
      headers: NWS_HEADERS,
      signal:  AbortSignal.timeout(15_000),
    }),
    fetchOpenMeteoHourly(),
  ]);

  if (hourlyResp.ok) {
    const json = await hourlyResp.json();
    const parsed = HourlyForecastSchema.safeParse(json);
    if (parsed.success) {
      const next24 = parsed.data.properties.periods.slice(0, 24);
      const airTempF = next24[0]?.temperature ?? null;
      const precipPct = next24[0]?.probabilityOfPrecipitation?.value ?? null;

      // Use Belle Isle as the anchor location for NWS forecast
      const { data: belleLoc } = await supabase
        .from('locations')
        .select('id')
        .eq('slug', 'belle-isle')
        .single();

      if (belleLoc) {
        const { error } = await supabase.from('conditions_snapshots').insert({
          location_id: belleLoc.id,
          source: 'nws_hourly',
          // open_meteo_hourly is null when Open-Meteo failed (logged
          // in fetchOpenMeteoHourly). Consumers (happinessIndex,
          // apparent-temp, wet-bulb) handle null gracefully — UV
          // penalty becomes neutral; apparent-temp falls back to
          // ambient; etc.
          // daily_summary (cold-season Phase 2): today + 3 days of lows,
          // highs, feels-like, snow and freezing precip → the frost / icy /
          // severe tiers in coldExposureStatus. [] when unavailable.
          payload: {
            periods: next24,
            open_meteo_hourly: openMeteo?.hourly ?? null,
            daily_summary: openMeteo?.daily ?? [],
            // Measured rain (backlog #51): the 48 h total ending at fetch time
            // plus the hours behind it, so a forecast day can window to its own
            // noon (lib/safety/rainfall.ts rain48hFor). null / [] = unknown.
            rain_48h_in: openMeteo?.rain48hIn ?? null,
            rain_hourly: openMeteo?.rainHours ?? [],
          } as unknown as Json,
          air_temp_f: airTempF,
          precip_in: precipPct !== null ? precipPct / 100 : null,
        });
        if (!error) rowsWritten++;
      }
    }
  }

  // --- Active alerts (point-based, unioned across the park footprint) ---
  // Best-effort but NOT silent: per-point fetch/parse failures are logged and
  // skipped, and the unique-alert count is logged so a broken alert path is
  // visible in the cron logs rather than masquerading as a healthy run.
  const seenAlertIds = new Set<string>();
  // Ids superseded by an Update/Cancel in the feed (see nws-reconcile.ts).
  const referencedIds = new Set<string>();
  // Stays true only if EVERY point fetched + parsed; gates absence-based closing.
  let allPointsOk = true;
  let alertsWritten = 0;
  for (const [lat, lon] of NWS_ALERT_POINTS) {
    let alertsResp: Response;
    try {
      alertsResp = await fetch(nwsAlertsUrl(lat, lon), {
        headers: NWS_HEADERS,
        signal:  AbortSignal.timeout(15_000),
      });
    } catch (err) {
      console.warn(`[nws] alerts fetch threw for ${lat},${lon}: ${String(err)}`);
      allPointsOk = false;
      continue;
    }
    if (!alertsResp.ok) {
      console.warn(`[nws] alerts fetch returned ${alertsResp.status} for ${lat},${lon}`);
      allPointsOk = false;
      continue;
    }
    let alertsJson: unknown;
    try {
      alertsJson = await alertsResp.json();
    } catch (err) {
      console.warn(`[nws] alerts body unreadable for ${lat},${lon}: ${String(err)}`);
      allPointsOk = false;
      continue;
    }
    const parsed = AlertsResponseSchema.safeParse(alertsJson);
    if (!parsed.success) {
      console.warn(`[nws] alerts response failed schema parse for ${lat},${lon}`);
      allPointsOk = false;
      continue;
    }

    for (const alert of parsed.data.features) {
      const p = alert.properties;
      if (seenAlertIds.has(p.id)) continue; // dedup the same alert across points
      seenAlertIds.add(p.id);

      // Whatever this message supersedes must close (self-references ignored).
      for (const ref of p.references ?? []) {
        if (ref.identifier && ref.identifier !== p.id) referencedIds.add(ref.identifier);
      }
      // A Cancel is a notice that an alert ended, not a hazard: never store it
      // (its `event` still reads "Winter Storm Warning" and would classify as
      // an active warning). Its references are closed in the reconcile below.
      if (p.messageType === 'Cancel') continue;

      const row = {
        source:         'nws',
        source_id:      p.id,
        kind:           alertKind(p.event),
        severity:       nwsSeverityToLocal(p.severity),
        headline:       p.headline ?? p.event,
        body:           p.description ?? '',
        // Onset, not issue time: a Freeze Warning issued at 3 p.m. for 2 a.m.
        // belongs to tomorrow's view (advisoriesForDate pins it there).
        effective_from: p.onset ?? p.effective,
        effective_to:   p.expires ?? null,
        location_ids:   [] as string[],
      };

      // Manual upsert keyed on (source, source_id). A plain
      // .upsert({ onConflict: 'source,source_id' }) can't target the table's
      // PARTIAL unique index (… WHERE source_id IS NOT NULL) — Postgres rejects
      // it with "no unique or exclusion constraint matching the ON CONFLICT
      // specification" — so mirror the CSO ingest's select-then-update/insert.
      // p.id is NWS's stable URN, so a re-broadcast updates the row in place.
      const { data: existing } = await supabase
        .from('advisories')
        .select('id')
        .eq('source', 'nws')
        .eq('source_id', p.id)
        .maybeSingle();

      const { error } = existing
        ? await supabase.from('advisories').update(row).eq('id', existing.id)
        : await supabase.from('advisories').insert(row);

      if (error) {
        console.warn(`[nws] advisory write failed for ${p.id}: ${error.message}`);
      } else {
        rowsWritten++;
        alertsWritten++;
      }
    }
  }
  console.info(`[nws] measured rain, last 48 h: ${openMeteo?.rain48hIn ?? 'unavailable'} in`);
  console.info(
    `[nws] active alerts: ${seenAlertIds.size} unique across ${NWS_ALERT_POINTS.length} points, ${alertsWritten} upserted`,
  );

  // --- Close stale rows: cancelled / superseded / dropped from the feed ---
  // Same run, after the upserts. Absence only counts when every point fetch
  // succeeded (allPointsOk); a failed fetch must never wipe live alerts.
  const nowIso = new Date().toISOString();
  const { data: openRows, error: openErr } = await supabase
    .from('advisories')
    .select('id, source_id')
    .eq('source', 'nws')
    .not('source_id', 'is', null)
    .or(`effective_to.is.null,effective_to.gt.${nowIso}`);
  if (openErr) {
    console.warn(`[nws] could not load open advisories for reconcile: ${openErr.message}`);
  } else {
    const toClose = reconcileNwsAdvisories({
      activeIds: seenAlertIds,
      referencedIds,
      openRows: openRows ?? [],
      allFetchesSucceeded: allPointsOk,
    });
    if (toClose.length > 0) {
      const { error: closeErr } = await supabase
        .from('advisories')
        .update({ effective_to: nowIso })
        .in('id', toClose);
      if (closeErr) {
        console.warn(`[nws] failed to close ${toClose.length} stale advisories: ${closeErr.message}`);
      } else {
        rowsWritten += toClose.length;
      }
    }
    console.info(
      `[nws] reconcile: ${openRows?.length ?? 0} open, ${toClose.length} closed` +
        (allPointsOk ? '' : ' (partial fetch: absence ignored, references only)'),
    );
  }

  return { ok: true, rowsWritten };
}
