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

export interface MetroVerdictContext {
  date:   string;
  water:  ResolvedWater;
  severe: SevereWeatherResult;
  cold:   ColdExposureResult;
  /** True outside the Memorial Day → Labor Day bacteria-sampling season. */
  offSeason: boolean;
}

/**
 * @param waterTempF the latest OBSERVED water temp — for forecast days too;
 *   water temperature moves slowly over 1–3 days, and a null here would
 *   silently drop the cold-water gate.
 */
export function buildMetroVerdictContext(args: {
  date: string;
  waterTempF: number | null;
  advisories: SevereWeatherAdvisoryInput[];
}): MetroVerdictContext {
  return {
    date:      args.date,
    water:     resolveWater(args.waterTempF, args.date),
    severe:    severeWeatherStatus(args.advisories),
    cold:      coldExposureStatus(args.advisories),
    offSeason: !samplingSeason(args.date).inSeason,
  };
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
    hasCurrentWaterQuality?: boolean;
    bacterialAdvisoryActive?: boolean;
  },
): NonRiverwideInput {
  return {
    gageFt:            opts.gageFt,
    water:             metro.water,
    ageBucket:         opts.ageBucket,
    rain48hIn:         0, // TODO(#51): source measured precip
    activeCSOAdvisory: opts.activeCSOAdvisory,
    bacterialAdvisoryActive: opts.bacterialAdvisoryActive ?? false,
    waterQualityUntested: metro.offSeason && !(opts.hasCurrentWaterQuality ?? false),
    severeWeather:     metro.severe.tier,
    cold:              metro.cold.tier,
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
