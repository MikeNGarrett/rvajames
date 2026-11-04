/**
 * FeelsLikeTile — Richmond Conditions section, primary tile #2.
 *
 * Big apparent-temperature number + 4h sparkline of upcoming feels-like
 * values, plus a thermal-stress chip: the cold zone (Chilly / Freezing /
 * Bitter cold / Dangerous cold) when it's cold, else the heat-stress zone. The sparkline communicates
 * shape (rising / falling / steady) — direction in glance, not via an
 * arrow. The zone chip gives the actionable bucket (Normal / Caution /
 * Extreme / Danger / Avoid).
 *
 * A11y:
 *   - Sparkline is aria-hidden (decorative). The trend direction is
 *     announced separately via the zone chip + numeric value.
 *   - Zone color is doubled by text label so colorblind users get the
 *     same signal.
 */

import { Sparkline } from '@/components/ui/Sparkline';
import type { HeatStressZone } from '@/lib/utils/wet-bulb';
import type { ColdAirZone } from '@/lib/safety/cold-season';

interface Props {
  /** Feels-like °F; null when no air temperature is available. */
  apparentTempF: number | null;
  heatZone: HeatStressZone;
  /** Cold-side zone (coldAirZone). Takes over the chip below 46°F feels-like. */
  coldZone?: ColdAirZone;
  /**
   * Optional 4h sparkline points {t, v}. v is apparent temp °F.
   * Caller computes via apparentTemperatureF() for each upcoming hour.
   */
  sparkPoints?: Array<{ t: number; v: number }>;
}

const ZONE_LABEL: Record<HeatStressZone, string> = {
  normal:  'Normal',
  caution: 'Caution',
  extreme: 'Extreme',
  danger:  'Danger',
  avoid:   'Avoid outdoor activity',
};

/**
 * Chip color follows the existing status palette but uses a custom
 * mapping for the heat-stress bands — they're a continuum, not the
 * 4-way safe/caution/danger/closed system.
 */
const ZONE_CHIP: Record<HeatStressZone, string> = {
  normal:  'bg-status-safe-subtle    text-status-safe-fg',
  caution: 'bg-status-caution-subtle text-status-caution-fg',
  extreme: 'bg-status-caution        text-status-caution-fg',
  danger:  'bg-status-danger-subtle  text-status-danger',
  avoid:   'bg-status-danger         text-status-danger-fg',
};

type ColdZone = Exclude<ColdAirZone, 'none'>;

/** Cold-side mirror of the heat chips — same color pairs (contrast-audited). */
const COLD_LABEL: Record<ColdZone, string> = {
  chilly:    'Chilly',
  freezing:  'Freezing',
  bitter:    'Bitter cold',
  dangerous: 'Dangerous cold',
};

const COLD_CHIP: Record<ColdZone, string> = {
  chilly:    'bg-status-caution-subtle text-status-caution-fg',
  freezing:  'bg-status-caution        text-status-caution-fg',
  bitter:    'bg-status-danger-subtle  text-status-danger',
  dangerous: 'bg-status-danger         text-status-danger-fg',
};

/**
 * Which stress scale the chip speaks to. A cold zone wins; otherwise the heat
 * zone, captioned "Cold stress" on a cool-but-not-chilly day so a 55°F
 * morning never reads "Heat stress: Normal".
 */
function thermalChip(
  apparentTempF: number,
  heatZone: HeatStressZone,
  coldZone: ColdAirZone,
): { label: string; chip: string; caption: string } {
  if (coldZone !== 'none') {
    return { label: COLD_LABEL[coldZone], chip: COLD_CHIP[coldZone], caption: 'Cold stress' };
  }
  return {
    label:   ZONE_LABEL[heatZone],
    chip:    ZONE_CHIP[heatZone],
    caption: heatZone === 'normal' && apparentTempF < 60 ? 'Cold stress' : 'Heat stress',
  };
}

export function FeelsLikeTile({ apparentTempF, heatZone, coldZone = 'none', sparkPoints }: Props) {
  const thermal = apparentTempF === null ? null : thermalChip(apparentTempF, heatZone, coldZone);

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-raised p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
        Feels like
      </p>

      {apparentTempF === null ? (
        <p className="text-3xl font-extrabold leading-none text-text">
          <span aria-hidden="true">—</span>
          <span className="sr-only">Feels-like temperature unavailable</span>
        </p>
      ) : (
        <p className="text-3xl font-extrabold leading-none text-text">
          {apparentTempF.toFixed(0)}
          <span className="text-base font-medium ml-0.5">°F</span>
        </p>
      )}

      {sparkPoints && sparkPoints.length >= 2 && (
        <div aria-hidden="true" className="-mx-1">
          <Sparkline points={sparkPoints} lineClass="stroke-rva-blue" height={32} />
        </div>
      )}

      {thermal && (
        <div className="flex items-center gap-2 mt-1">
          <span
            className={[
              'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold',
              thermal.chip,
            ].join(' ')}
          >
            {thermal.label}
          </span>
          <span className="text-xs text-text-muted">{thermal.caption}</span>
        </div>
      )}
    </div>
  );
}
