import { describe, it, expect } from 'vitest';
import { enforceDeterministicVerdicts } from './metro-summary';
import type { MetroSummary, MetroSummaryInput } from '@/lib/ai/prompts/summarize-metro';

const input = {
  date: '2026-11-03',
  ageBucket: '6-9',
  metroState: {
    upriver: { gageFt: 3.1, dischargeCfs: 1200, waterTempF: 60.3, fetchedAt: null },
    downriver: { gageFt: 0.2, dischargeCfs: null, waterTempF: null, fetchedAt: null },
    lastUpdatedAt: null,
  },
  activeAdvisoryHeadlines: [],
  airTempF: 56,
  mode: 'observed',
  forecastConfidence: null,
  daysOut: 0,
} as unknown as MetroSummaryInput;

// What the live site served on 2026-11-03: everything "safe".
const aiSummary: MetroSummary = {
  headline: 'Solid day for the river',
  body_md: 'x',
  top_concerns: [],
  best_bets_today: [],
  disclaimer_kind: 'children',
  activities: [
    { slug: 'swimming',            status: 'safe', note: 'Wetsuits recommended for kids staying in 30+ min' },
    { slug: 'rock-hopping',        status: 'safe', note: 'Rocks exposed and dry' },
    { slug: 'kayaking-whitewater', status: 'safe', note: 'Beginner-friendly' },
    { slug: 'hiking',              status: 'safe', note: 'Leaves are turning on North Bank' },
  ],
  rapids_class: 'III-IV',
  rapids_note: 'x',
};

describe('enforceDeterministicVerdicts (metro serve-time override)', () => {
  const out = enforceDeterministicVerdicts(aiSummary, input);
  const bySlug = Object.fromEntries((out.activities ?? []).map((a) => [a.slug, a]));

  it('swimming at 60.3°F for ages 6–9 is served as deny with the engine reason', () => {
    expect(bySlug.swimming.status).toBe('deny');
    expect(bySlug.swimming.note).toMatch(/too cold for kids to swim/);
    expect(bySlug.swimming.note).not.toMatch(/Wetsuits/);
  });

  it('kayaking is caution (dress for immersion), not "beginner-friendly"', () => {
    expect(bySlug['kayaking-whitewater'].status).toBe('caution');
    expect(bySlug['kayaking-whitewater'].note).toMatch(/dress for immersion/);
  });

  it('keeps the AI note where it agreed (hiking safe)', () => {
    expect(bySlug.hiking).toEqual({ slug: 'hiking', status: 'safe', note: 'Leaves are turning on North Bank' });
  });

  it('rapids class comes from the gage, not the AI', () => {
    expect(out.rapids_class).toBe('I-II');
  });
});

describe('enforceDeterministicVerdicts — no gage', () => {
  it('drops the rapids class instead of inventing one, and swimming is caution', () => {
    const noGage = {
      ...input,
      date: '2026-07-15',
      metroState: { ...input.metroState, upriver: { ...input.metroState.upriver, gageFt: null, waterTempF: 78 } },
    } as unknown as MetroSummaryInput;
    const out = enforceDeterministicVerdicts(aiSummary, noGage);
    expect(out.rapids_class).toBeUndefined();
    expect(out.activities?.find((a) => a.slug === 'swimming')).toMatchObject({ status: 'caution' });
  });
});
