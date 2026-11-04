/**
 * The stored daily weather summaries (today + 3 days) from the latest
 * nws_hourly snapshot — written by the hourly NWS cron (cold-season P2.1).
 * [] when the snapshot predates Phase 2 or Open-Meteo's daily block failed;
 * consumers then fall back to alert-only cold tiers.
 */

import { createServerClient } from '@/lib/supabase/server';
import { parseWeatherDays, type WeatherDaySummary } from '@/lib/safety/weather-days';

export async function getWeatherDays(): Promise<WeatherDaySummary[]> {
  const supabase = await createServerClient('anon');
  const { data } = await supabase
    .from('conditions_snapshots')
    .select('payload')
    .eq('source', 'nws_hourly')
    .order('fetched_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const payload = (data?.payload ?? null) as { daily_summary?: unknown } | null;
  return parseWeatherDays(payload?.daily_summary);
}
