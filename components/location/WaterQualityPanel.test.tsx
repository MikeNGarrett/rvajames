/**
 * WaterQualityPanel — season-aware rendering (cold-season plan, P1.7).
 *
 * The bug: in November the Pipeline Trail panel still showed
 * "Exceeds VDH limit — 2,419.6" from a Sep 11 sample. Off-season the panel
 * must show dates only.
 */

import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WaterQualityPanel } from './WaterQualityPanel';
import { waterQualityState } from '@/lib/safety/water-quality-season';
import type { WaterQualityReading } from '@/lib/queries/water-quality';

const reading = (daysOld: number, ecoli = 2419.6): WaterQualityReading => ({
  stationName:            'Chapel Island',
  stationCode:            'J41',
  organization:           'JRA',
  collectedAt:            new Date('2026-09-11T14:00:00Z'),
  daysOld,
  ecoliCfuPer100ml:       ecoli,
  enterococciCfuPer100ml: null,
  ecoliAverage:           300,
  enterococciAverage:     null,
  waterTempF:             74.2,
  airTempF:               80.1,
  turbidity:              12.3,
  salinity:               null,
  siteConditions:         'Muddy after storms',
});

const render = (r: WaterQualityReading | null, date: string) =>
  renderToStaticMarkup(
    <WaterQualityPanel
      reading={r}
      testsEnterococcus={false}
      state={waterQualityState(r ? { daysOld: r.daysOld } : null, date)}
    />,
  );

describe('WaterQualityPanel — off-season (Nov 3, last sample 53 days old)', () => {
  const html = render(reading(53), '2026-11-03');

  it('renders the off-season card with dates', () => {
    expect(html).toContain('Not tested — off-season');
    expect(html).toContain('Memorial Day–Labor Day');
    expect(html).toContain('May 31, 2027');
    expect(html).toContain('Last sampled September 11');
  });

  it('renders NO value, badge, gauge, observations or old site note', () => {
    expect(html).not.toContain('2,419.6');
    expect(html).not.toContain('2419.6');
    expect(html).not.toMatch(/Exceeds|Within/);
    expect(html).not.toContain('CFU/100mL');
    expect(html).not.toContain('role="meter"');
    expect(html).not.toContain('Observations at sample collection');
    expect(html).not.toContain('Muddy after storms');
  });

  it('keeps the James River Watch attribution', () => {
    expect(html).toContain('James River Watch');
  });

  it('renders the off-season card even when the station has never been sampled', () => {
    const none = render(null, '2026-11-03');
    expect(none).toContain('Not tested — off-season');
    expect(none).not.toContain('Last sampled');
  });
});

describe('WaterQualityPanel — late sample after Labor Day still counts (Sep 15, 4 days old)', () => {
  it('shows the value and badge normally', () => {
    const html = render(reading(4), '2026-09-15');
    expect(html).toContain('2,419.6');
    expect(html).toContain('Exceeds VDH limit');
    expect(html).not.toContain('off-season');
  });
});

describe('WaterQualityPanel — in season', () => {
  it('fresh sample: value, no amber note', () => {
    const html = render(reading(3, 120), '2026-07-15');
    expect(html).toContain('Within VDH limit');
    expect(html).not.toContain('days old');
  });

  it('stale in season: amber "N days old" note with the value', () => {
    const html = render(reading(20, 120), '2026-07-15');
    expect(html).toContain('Most recent sample is 20 days old');
    expect(html).toContain('status-caution');
  });

  it('never sampled in season: renders nothing', () => {
    expect(render(null, '2026-07-15')).toBe('');
  });
});
