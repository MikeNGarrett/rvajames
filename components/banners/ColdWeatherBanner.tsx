import type { ColdExposureResult } from '@/lib/safety/rules';

/**
 * Winter / cold / frost alert, driven by the deterministic coldExposureStatus
 * gate (NWS winter, cold and freeze products) — never the AI, and never storm
 * wording: a Freeze Warning used to fall into the storm banner as "seek
 * shelter".
 *
 * Same layout as SevereWeatherBanner / CsoBanner so the alert area reads as
 * one system. NOT sticky — <AlertStack> owns stacking + ordering.
 *
 *   severe → danger (red),    role="alert"  — stay home
 *   icy    → danger (red),    role="alert"  — stay away from the river area
 *   frost  → caution (amber), role="status" — slick rocks/bridges early
 *   watch  → caution (amber), role="status" — heads-up only
 */
export function coldBannerTone(result: ColdExposureResult): 'danger' | 'caution' | null {
  switch (result.tier) {
    case 'severe':
    case 'icy':
      return 'danger';
    case 'frost':
    case 'watch':
      return 'caution';
    default:
      return null; // 'none' / 'chilly' (notes only)
  }
}

export function ColdWeatherBanner({ result }: { result: ColdExposureResult }) {
  const tone = coldBannerTone(result);
  if (!tone || !result.message) return null;

  const isDanger = tone === 'danger';
  const colorClasses = isDanger
    ? 'bg-status-danger text-status-danger-fg'
    : 'bg-status-caution text-status-caution-fg';

  return (
    <div className={`${colorClasses} text-sm`} role={isDanger ? 'alert' : 'status'}>
      <div className="max-w-lg sm:max-w-xl md:max-w-3xl lg:max-w-4xl xl:max-w-5xl mx-auto px-4 py-3">
        <p className="font-semibold leading-snug">{result.message}</p>

        <div className="flex items-center justify-between gap-3 mt-1.5 flex-wrap">
          <span className="text-xs">{result.headlines.slice(0, 2).join(' · ')}</span>
          <a
            href="https://www.weather.gov/akq/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs underline underline-offset-2 touch-target inline-flex items-center flex-shrink-0"
          >
            Check NWS Wakefield &rarr;
          </a>
        </div>
      </div>
    </div>
  );
}
