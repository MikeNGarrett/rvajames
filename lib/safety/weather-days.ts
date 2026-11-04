/**
 * Daily weather summary → near-river cold exposure (cold-season plan, Phase 2).
 *
 * Phase 1 reached the frost / icy / severe tiers only from NWS alerts, and
 * NWS doesn't issue an alert for an ordinary hard frost or a below-freezing
 * day. This adds the forecast itself: Open-Meteo daily values for today and
 * the next three days (America/New_York calendar days), fetched by the
 * existing hourly NWS cron and stored on the same snapshot row.
 *
 * Tiers (thresholds in thresholds.json coldSeason.exposure):
 *   severe — the warmest part of the day still feels ≤ 10°F
 *   icy    — freezing rain/drizzle; measurable or moderate+ snow; the high
 *            stays ≤ 32°F; or the warmest part of the day feels ≤ 20°F
 *   frost  — overnight low ≤ 32°F that thaws by day
 *   chilly — the warmest part of the day feels ≤ 45°F (notes only)
 *
 * "Warmest part of the day" is the daily apparent-temperature maximum — a
 * midday figure, so a cold dawn alone never closes the river for the day.
 *
 * Pure functions; no I/O.
 */

import { z } from 'zod';
import { COLD_SEASON } from './cold-season';
import type { ColdTier } from './rules';

export interface WeatherDaySummary {
  /** Richmond calendar date, YYYY-MM-DD. */
  date:           string;
  lowF:           number | null;
  highF:          number | null;
  /** Coldest / warmest apparent ("feels like") temperature of the day. */
  feelsMinF:      number | null;
  feelsMaxF:      number | null;
  snowfallIn:     number | null;
  /** WMO weather code — the day's most significant weather. */
  weatherCode:    number | null;
  freezingPrecip: boolean;
  snow:           boolean;
}

// WMO 4677 codes as used by Open-Meteo.
const FREEZING_PRECIP_CODES = new Set([56, 57, 66, 67]); // freezing drizzle / rain
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
const MODERATE_SNOW_CODES = new Set([73, 75, 86]); // moderate/heavy snow, heavy snow showers

/** Open-Meteo `daily` block as requested by lib/ingest/nws.ts. */
export const OpenMeteoDailySchema = z.object({
  time:                     z.array(z.string()),
  temperature_2m_min:       z.array(z.number().nullable()),
  temperature_2m_max:       z.array(z.number().nullable()),
  apparent_temperature_min: z.array(z.number().nullable()),
  apparent_temperature_max: z.array(z.number().nullable()),
  snowfall_sum:             z.array(z.number().nullable()),
  weather_code:             z.array(z.number().nullable()),
});
export type OpenMeteoDaily = z.infer<typeof OpenMeteoDailySchema>;

/**
 * Zip Open-Meteo's parallel daily arrays into one record per day. The request
 * passes timezone=America/New_York, so `time` is already a Richmond date.
 */
export function summarizeWeatherDays(daily: OpenMeteoDaily): WeatherDaySummary[] {
  return daily.time.map((date, i) => {
    const code = daily.weather_code[i] ?? null;
    const snowfallIn = daily.snowfall_sum[i] ?? null;
    return {
      date,
      lowF:           daily.temperature_2m_min[i] ?? null,
      highF:          daily.temperature_2m_max[i] ?? null,
      feelsMinF:      daily.apparent_temperature_min[i] ?? null,
      feelsMaxF:      daily.apparent_temperature_max[i] ?? null,
      snowfallIn,
      weatherCode:    code,
      freezingPrecip: code !== null && FREEZING_PRECIP_CODES.has(code),
      snow: (code !== null && SNOW_CODES.has(code)) || (snowfallIn ?? 0) > 0,
    };
  });
}

const WeatherDaySummarySchema = z.object({
  date:           z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  lowF:           z.number().nullable(),
  highF:          z.number().nullable(),
  feelsMinF:      z.number().nullable(),
  feelsMaxF:      z.number().nullable(),
  snowfallIn:     z.number().nullable(),
  weatherCode:    z.number().nullable(),
  freezingPrecip: z.boolean(),
  snow:           z.boolean(),
});

/** Parse a stored `payload.daily_summary`; anything malformed reads as no data. */
export function parseWeatherDays(json: unknown): WeatherDaySummary[] {
  const parsed = z.array(WeatherDaySummarySchema).safeParse(json);
  return parsed.success ? parsed.data : [];
}

export function weatherDayFor(days: WeatherDaySummary[], dateIso: string): WeatherDaySummary | null {
  return days.find((d) => d.date === dateIso) ?? null;
}

export interface DayColdSignal {
  tier:    ColdTier;
  kind:    'winter' | 'cold' | 'frost' | null;
  /** Family-facing banner line; empty for 'chilly' (notes only). */
  message: string;
  /** Short forecast line for the banner's detail row and the AI. */
  detail:  string;
}

const r = (n: number) => Math.round(n);

function detailLine(d: WeatherDaySummary): string {
  const parts: string[] = [];
  if (d.lowF !== null && d.highF !== null) parts.push(`Forecast low ${r(d.lowF)}°F · high ${r(d.highF)}°F`);
  if (d.feelsMaxF !== null) parts.push(`feels like ${r(d.feelsMaxF)}°F at midday`);
  if (d.freezingPrecip) parts.push('freezing rain');
  else if ((d.snowfallIn ?? 0) >= 0.05) parts.push(`snow ${d.snowfallIn!.toFixed(1)} in`);
  return parts.join(' · ');
}

/**
 * The cold tier a day's forecast implies on its own (alerts are combined in
 * coldExposureStatus). Null when the day isn't cold enough to matter.
 */
export function coldSignalForDay(d: WeatherDaySummary | null): DayColdSignal | null {
  if (!d) return null;
  const e = COLD_SEASON.exposure;
  const detail = detailLine(d);

  if (d.feelsMaxF !== null && d.feelsMaxF <= e.dangerousFeelsF) {
    return {
      tier: 'severe', kind: 'cold', detail,
      message: `Dangerous cold — it feels like ${r(d.feelsMaxF)}°F even at midday. Stay home and away from the river today.`,
    };
  }
  if (d.freezingPrecip) {
    return {
      tier: 'icy', kind: 'winter', detail,
      message: 'Freezing rain — ice on rocks, bridges, boardwalks and trails. Stay away from the river area today; paved paths only, with care.',
    };
  }
  const snowy = (d.snowfallIn ?? 0) >= e.icySnowfallIn
    || (d.weatherCode !== null && MODERATE_SNOW_CODES.has(d.weatherCode));
  if (snowy) {
    return {
      tier: 'icy', kind: 'winter', detail,
      message: "Snow today — stay off rocks, riverbanks and the water's edge. Paved paths only, with care.",
    };
  }
  if (d.highF !== null && d.highF <= e.freezingF) {
    return {
      tier: 'icy', kind: 'winter', detail,
      message: `Below freezing all day (high ${r(d.highF)}°F) — wet rocks and banks stay icy. Stay away from the water's edge; paved paths only, with care.`,
    };
  }
  if (d.feelsMaxF !== null && d.feelsMaxF <= e.bitterFeelsF) {
    return {
      tier: 'icy', kind: 'cold', detail,
      message: `Bitterly cold — it feels like ${r(d.feelsMaxF)}°F at midday. Limit time outside and stay away from rocks and the water's edge.`,
    };
  }
  if (d.lowF !== null && d.lowF <= e.freezingF) {
    return {
      tier: 'frost', kind: 'frost', detail,
      message: `Freezing overnight (low ${r(d.lowF)}°F) — rocks, bridges and boardwalks stay slick until they warm up. Keep off rocks at the water's edge.`,
    };
  }
  if (d.feelsMaxF !== null && d.feelsMaxF <= e.chillyFeelsF) {
    return { tier: 'chilly', kind: null, detail, message: '' };
  }
  return null;
}
