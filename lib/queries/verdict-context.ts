/**
 * Shared inputs for every deterministic verdict on a page.
 *
 * The homepage (observed + forecast), the location detail page and the metro
 * AI summary each used to assemble water temp / weather gates their own way
 * (forecast days nulled the water temp, so chips read "safe" in January).
 * They now all build the same context here.
 */

import type { AgeBucket } from '@/lib/url-state';
import { resolveWater, type ResolvedWater } from '@/lib/safety/cold-season';
import {
  coldExposureStatus,
  locationExposureClass,
  severeWeatherStatus,
  type ColdExposureResult,
  type NonRiverwideInput,
  type SevereWeatherAdvisoryInput,
  type SevereWeatherResult,
} from '@/lib/safety/rules';
import { samplingSeason } from '@/lib/safety/water-quality-season';
import { advisoryAppliesTo } from '@/lib/safety/alerts';
import { advisoryCoversDate, type AdvisoryWindow } from '@/lib/safety/advisory-window';
import { weatherDayFor, type WeatherDaySummary } from '@/lib/safety/weather-days';
import { rain48hFor, type RainHour } from '@/lib/safety/rainfall';

export interface MetroVerdictContext {
  date:   string;
  water:  ResolvedWater;
  severe: SevereWeatherResult;
  cold:   ColdExposureResult;
  /** The day's forecast summary (Open-Meteo daily), null when unavailable. */
  day:    WeatherDaySummary | null;
  /** True outside the Memorial Day → Labor Day bacteria-sampling season. */
  offSeason: boolean;
  /**
   * Measured rain (inches) inside this date's 48 h post-rain window — feeds the
   * bacteria hold on every verdict (chips, cards, swim tile, metro AI). See
   * rain48hFor for how forecast days are windowed.
   */
  rain48hIn: number;
}

/**
 * @param waterTempF the latest OBSERVED water temp — for forecast days too;
 *   water temperature moves slowly over 1–3 days, and a null here would
 *   silently drop the cold-water gate.
 * @param advisories already narrowed to the date (advisoriesForDate).
 * @param weatherDays the stored daily summaries; the date's entry is used.
 * @param rainHours the stored measured rain hours (#51); omit/[] = no rain known.
 * @param now injectable clock for tests; defaults to the current instant.
 */
export function buildMetroVerdictContext(args: {
  date: string;
  waterTempF: number | null;
  advisories: SevereWeatherAdvisoryInput[];
  weatherDays?: WeatherDaySummary[];
  rainHours?: RainHour[];
  now?: Date;
}): MetroVerdictContext {
  const day = weatherDayFor(args.weatherDays ?? [], args.date);
  return {
    date:      args.date,
    water:     resolveWater(args.waterTempF, args.date),
    severe:    severeWeatherStatus(args.advisories),
    cold:      coldExposureStatus(args.advisories, day),
    day,
    offSeason: !samplingSeason(args.date).inSeason,
    rain48hIn: rain48hFor(args.rainHours ?? [], args.date, args.now ?? new Date()),
  };
}

/**
 * The advisories that cover a Richmond calendar date. NWS alerts carry their
 * onset as effective_from, so tonight's Freeze Warning lands on tomorrow's
 * view; every page query loads "active now" rows and narrows them here.
 */
export function advisoriesForDate<T extends AdvisoryWindow>(advisories: T[], dateIso: string): T[] {
  return advisories.filter((a) => advisoryCoversDate(a, dateIso));
}

/**
 * Per-location activity context.
 *
 * waterQualityUntested: off-season AND no current sample for this location
 * (a sample within 14 days still counts — late-September samples are real).
 */
export function activityContextFor(
  metro: MetroVerdictContext,
  opts: {
    ageBucket:          AgeBucket;
    gageFt:             number | null;
    locationSlug:       string;
    activitySlugs:      string[];
    activeCSOAdvisory:  boolean;
    /** Overflow status couldn't be confirmed (see csoActivityFlags). */
    csoStatusUnavailable?: boolean;
    hasCurrentWaterQuality?: boolean;
    bacterialAdvisoryActive?: boolean;
  },
): NonRiverwideInput {
  return {
    gageFt:            opts.gageFt,
    water:             metro.water,
    ageBucket:         opts.ageBucket,
    rain48hIn:         metro.rain48hIn,
    activeCSOAdvisory: opts.activeCSOAdvisory,
    csoStatusUnavailable: !opts.activeCSOAdvisory && (opts.csoStatusUnavailable ?? false),
    bacterialAdvisoryActive: opts.bacterialAdvisoryActive ?? false,
    waterQualityUntested: metro.offSeason && !(opts.hasCurrentWaterQuality ?? false),
    severeWeather:     metro.severe.tier,
    cold:              metro.cold.tier,
    coldKind:          metro.cold.kind,
    exposureClass:     locationExposureClass(opts.locationSlug, opts.activitySlugs),
  };
}

/**
 * A JRA bacteria exceedance at THIS location's own station (moderate/high).
 * Upstream-watch advisories are 'low' — a leading indicator, not a hit here —
 * and don't deny water contact on their own.
 */
export function bacterialAdvisoryAt(
  advisories: { kind: string; severity: string; location_ids?: string[] | null }[],
  locationId: string,
): boolean {
  return advisories.some(
    (a) => a.kind === 'water_quality' && a.severity !== 'low'
      && (a.location_ids?.length ?? 0) > 0 && advisoryAppliesTo(a, locationId),
  );
}
