/**
 * The stored weather inputs from the latest nws_hourly snapshot — written by
 * the hourly NWS cron: the daily summaries (today + 3 days, cold-season P2.1)
 * and the measured rain hours behind the post-rain bacteria hold (#51).
 *
 * Both are [] when the snapshot predates them or Open-Meteo's block failed;
 * consumers then fall back to alert-only cold tiers and a 0" rain hold (the
 * pre-#51 behaviour) rather than guessing.
 */

import { createServerClient } from '@/lib/supabase/server';
import { parseWeatherDays, type WeatherDaySummary } from '@/lib/safety/weather-days';
import { parseRainHours, type RainHour } from '@/lib/safety/rainfall';

export interface StoredWeather {
  weatherDays: WeatherDaySummary[];
  rainHours:   RainHour[];
}

/** Parse the two stored fields out of an nws_hourly payload (shared with the Richmond Conditions read). */
export function storedWeatherFromPayload(payload: unknown): StoredWeather {
  const p = (payload ?? null) as { daily_summary?: unknown; rain_hourly?: unknown } | null;
  return {
    weatherDays: parseWeatherDays(p?.daily_summary),
    rainHours:   parseRainHours(p?.rain_hourly),
  };
}

export async function getStoredWeather(): Promise<StoredWeather> {
  const supabase = await createServerClient('anon');
  const { data } = await supabase
    .from('conditions_snapshots')
    .select('payload')
    .eq('source', 'nws_hourly')
    .order('fetched_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return storedWeatherFromPayload(data?.payload);
}
