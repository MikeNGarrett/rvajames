import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ColdWeatherBanner } from './ColdWeatherBanner';
import { AlertStack } from './AlertStack';
import { coldExposureStatus, severeWeatherStatus } from '@/lib/safety/rules';

const adv = (headline: string, severity = 'high') => ({ kind: 'general', severity, headline });

describe('ColdWeatherBanner', () => {
  it('winter storm warning → red alert, stay-home copy, no storm wording', () => {
    const html = renderToStaticMarkup(
      <ColdWeatherBanner result={coldExposureStatus([adv('Winter Storm Warning issued January 5')])} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('bg-status-danger');
    expect(html).toMatch(/Stay home/);
    expect(html).not.toMatch(/shelter|lightning|thunder/i);
  });

  it('freeze warning → amber status banner about slick rocks', () => {
    const html = renderToStaticMarkup(
      <ColdWeatherBanner result={coldExposureStatus([adv('Freeze Warning issued November 3 at 2:10PM EST')])} />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('bg-status-caution');
    expect(html).toMatch(/slick/);
    expect(html).toContain('Freeze Warning issued November 3');
  });

  it('winter weather advisory (icy) → red: stay away from the river area', () => {
    const html = renderToStaticMarkup(
      <ColdWeatherBanner result={coldExposureStatus([adv('Winter Weather Advisory issued January 5', 'moderate')])} />,
    );
    expect(html).toContain('bg-status-danger');
    expect(html).toMatch(/Paved paths only/);
  });

  it('renders nothing without a cold alert', () => {
    expect(renderToStaticMarkup(<ColdWeatherBanner result={coldExposureStatus([])} />)).toBe('');
  });
});

describe('AlertStack — storm > winter > CSO', () => {
  it('a winter stay-home (red) sits above a storm watch (amber)', () => {
    const advisories = [
      adv('Winter Storm Warning issued January 5'),
      adv('Severe Thunderstorm Watch issued January 5'),
    ];
    const html = renderToStaticMarkup(
      <AlertStack severeWeather={severeWeatherStatus(advisories)} cold={coldExposureStatus(advisories)} />,
    );
    expect(html.indexOf('Winter storm warning')).toBeGreaterThanOrEqual(0);
    expect(html.indexOf('Winter storm warning')).toBeLessThan(html.indexOf('Severe weather watch'));
  });

  it('at the same tone the storm banner leads', () => {
    const advisories = [
      adv('Severe Thunderstorm Warning issued March 3'),
      adv('Winter Weather Advisory issued March 3', 'moderate'),
    ];
    const html = renderToStaticMarkup(
      <AlertStack severeWeather={severeWeatherStatus(advisories)} cold={coldExposureStatus(advisories)} />,
    );
    expect(html.indexOf('Severe weather warning')).toBeLessThan(html.indexOf('Snow or ice today'));
  });

  it('a freeze warning never shows the storm banner', () => {
    const advisories = [adv('Freeze Warning issued November 3')];
    const html = renderToStaticMarkup(
      <AlertStack severeWeather={severeWeatherStatus(advisories)} cold={coldExposureStatus(advisories)} />,
    );
    expect(html).not.toMatch(/Severe weather|seek shelter/);
    expect(html).toMatch(/Freezing temperatures/);
  });
});

describe('ColdWeatherBanner — forecast-driven (Phase 2)', () => {
  it('a hard frost with no NWS alert still shows the amber banner with the forecast line', () => {
    const html = renderToStaticMarkup(
      <ColdWeatherBanner
        result={coldExposureStatus([], {
          date: '2026-11-20', lowF: 26, highF: 47, feelsMinF: 20, feelsMaxF: 45,
          snowfallIn: 0, weatherCode: 1, freezingPrecip: false, snow: false,
        })}
      />,
    );
    expect(html).toContain('bg-status-caution');
    expect(html).toContain('Freezing overnight (low 26°F)');
    expect(html).toContain('Forecast low 26°F · high 47°F');
  });
});
