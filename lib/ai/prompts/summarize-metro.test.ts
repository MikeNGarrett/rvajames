import { describe, it, expect, vi } from 'vitest';
import {
  buildMetroUserMessage,
  MetroSummarySchema,
  MetroSummaryWriteSchema,
  type MetroSummaryInput,
} from './summarize-metro';
import { computeMetroHashForTest } from '@/lib/ai/get-or-generate';
import { SYSTEM_PROMPT } from '@/lib/ai/system-prompt';

// ─── Minimal MetroRiverState stub ──────────────────────────────────────────────

// Cast to avoid needing all MetroRiverState fields; buildMetroUserMessage only reads
// upriver/downriver gauge scalars and lastUpdatedAt.
const metroState = {
  upriver: {
    gageFt: 3.5,
    dischargeCfs: 1100,
    waterTempF: 72,
    fetchedAt: new Date().toISOString(),
  },
  downriver: {
    gageFt: 0.4,
    dischargeCfs: null,
    waterTempF: null,
    fetchedAt: new Date().toISOString(),
  },
  lastUpdatedAt: new Date().toISOString(),
} as unknown as MetroSummaryInput['metroState'];

const baseMetroInput: MetroSummaryInput = {
  date: '2026-05-29',
  ageBucket: '6-9',
  metroState,
  activeAdvisoryHeadlines: [],
  airTempF: 82,
  mode: 'observed',
  forecastConfidence: null,
  daysOut: 0,
  rain48hIn: 0,
  activeCSOAdvisory: false,
  activeClosures: [],
  // cso field omitted → no active overflows
};

// ─── buildMetroUserMessage — CSO section (observed mode) ──────────────────────

describe('buildMetroUserMessage — CSO section (observed mode)', () => {
  it('emits "no active overflows" when cso is omitted', () => {
    const msg = buildMetroUserMessage(baseMetroInput);
    expect(msg).toContain('no active overflows');
  });

  it('emits "no active overflows" when cso counts are both zero', () => {
    const msg = buildMetroUserMessage({
      ...baseMetroInput,
      cso: {
        activelyDischarging: { count: 0 },
        advisoriesOnSelectedDate: { count: 0, windowEndsAt: null },
      },
    });
    expect(msg).toContain('no active overflows');
  });

  it('reports active discharge count when overflows are present', () => {
    const msg = buildMetroUserMessage({
      ...baseMetroInput,
      cso: {
        activelyDischarging: { count: 3 },
        advisoriesOnSelectedDate: { count: 3, windowEndsAt: '2026-05-31T03:00:00Z' },
      },
    });
    expect(msg).toContain('3 overflows active');
    expect(msg).toContain('Advisory windows covering today: 3');
    expect(msg).toContain('Caution for all downstream swimming access points.');
  });

  it('renders singular overflow count correctly', () => {
    const msg = buildMetroUserMessage({
      ...baseMetroInput,
      cso: {
        activelyDischarging: { count: 1 },
        advisoriesOnSelectedDate: { count: 1, windowEndsAt: null },
      },
    });
    expect(msg).toContain('1 overflow active');
    expect(msg).not.toContain('1 overflows active');
  });

  it('NEVER includes outfall IDs in the prompt text — no "CSO N" pattern', () => {
    const msg = buildMetroUserMessage({
      ...baseMetroInput,
      cso: {
        activelyDischarging: { count: 5 },
        advisoriesOnSelectedDate: { count: 5, windowEndsAt: '2026-05-31T03:00:00Z' },
      },
    });
    expect(msg).not.toMatch(/CSO\s*\d+/i);
  });

  it('does NOT emit advisory-window language in observed mode', () => {
    const msg = buildMetroUserMessage({
      ...baseMetroInput,
      mode: 'observed',
      cso: {
        activelyDischarging: { count: 2 },
        advisoriesOnSelectedDate: { count: 2, windowEndsAt: '2026-05-31T03:00:00Z' },
      },
    });
    expect(msg).not.toContain('cover the selected date');
    expect(msg).toContain('active in Richmond metro');
  });
});

// ─── buildMetroUserMessage — CSO section (forecast mode) ──────────────────────

describe('buildMetroUserMessage — CSO section (forecast mode)', () => {
  const forecastBase: MetroSummaryInput = {
    ...baseMetroInput,
    date: '2026-05-30',
    mode: 'forecast',
    forecastConfidence: 'high',
    daysOut: 1,
  };

  it('emits advisory-window language in forecast mode with CSO', () => {
    const msg = buildMetroUserMessage({
      ...forecastBase,
      cso: {
        activelyDischarging: { count: 2 },
        advisoriesOnSelectedDate: { count: 2, windowEndsAt: '2026-05-31T03:00:00Z' },
      },
    });
    expect(msg).toContain('advisory window');
    expect(msg).toContain('the selected date');
    expect(msg).not.toContain('active in Richmond metro');
  });

  it('includes clear-by timestamp for forecast mode', () => {
    const msg = buildMetroUserMessage({
      ...forecastBase,
      cso: {
        activelyDischarging: { count: 1 },
        advisoriesOnSelectedDate: { count: 1, windowEndsAt: '2026-05-31T03:00:00Z' },
      },
    });
    expect(msg).toContain('2026-05-31T03:00:00Z');
  });

  it('uses plural "windows" for count > 1', () => {
    const msg = buildMetroUserMessage({
      ...forecastBase,
      cso: {
        activelyDischarging: { count: 3 },
        advisoriesOnSelectedDate: { count: 3, windowEndsAt: null },
      },
    });
    expect(msg).toContain('3 advisory windows');
  });

  it('uses singular "window" for count === 1', () => {
    const msg = buildMetroUserMessage({
      ...forecastBase,
      cso: {
        activelyDischarging: { count: 1 },
        advisoriesOnSelectedDate: { count: 1, windowEndsAt: null },
      },
    });
    expect(msg).toContain('1 advisory window');
    expect(msg).not.toContain('1 advisory windows');
  });

  it('NEVER includes outfall IDs in forecast mode — no "CSO N" pattern', () => {
    const msg = buildMetroUserMessage({
      ...forecastBase,
      cso: {
        activelyDischarging: { count: 4 },
        advisoriesOnSelectedDate: { count: 4, windowEndsAt: '2026-05-31T03:00:00Z' },
      },
    });
    expect(msg).not.toMatch(/CSO\s*\d+/i);
  });
});

// ─── computeMetroHashForTest — CSO hash stability ────────────────────────────

describe('computeMetroHashForTest — CSO hash stability', () => {
  it('produces identical hashes for identical inputs (stability)', () => {
    const h1 = computeMetroHashForTest(baseMetroInput);
    const h2 = computeMetroHashForTest({ ...baseMetroInput });
    expect(h1).toBe(h2);
  });

  it('hash changes when cso.activelyDischarging.count goes 0→1', () => {
    const h0 = computeMetroHashForTest(baseMetroInput);
    const h1 = computeMetroHashForTest({
      ...baseMetroInput,
      cso: {
        activelyDischarging: { count: 1 },
        advisoriesOnSelectedDate: { count: 1, windowEndsAt: null },
      },
    });
    expect(h0).not.toBe(h1);
  });

  it('hash changes when advisory count changes', () => {
    const h1 = computeMetroHashForTest({
      ...baseMetroInput,
      cso: {
        activelyDischarging: { count: 1 },
        advisoriesOnSelectedDate: { count: 1, windowEndsAt: null },
      },
    });
    const h2 = computeMetroHashForTest({
      ...baseMetroInput,
      cso: {
        activelyDischarging: { count: 1 },
        advisoriesOnSelectedDate: { count: 3, windowEndsAt: null },
      },
    });
    expect(h1).not.toBe(h2);
  });
});

// ─── System prompt — CSO REASONING block ─────────────────────────────────────

describe('SYSTEM_PROMPT — CSO REASONING block (metro prompt)', () => {
  it('contains the "Never surface outfall IDs" rule', () => {
    expect(SYSTEM_PROMPT).toContain('Never surface outfall IDs');
  });

  it('contains count-based guidance for the cso metro input', () => {
    expect(SYSTEM_PROMPT).toContain('NEVER name specific outfalls');
  });

  it('contains mode=forecast tense guidance', () => {
    expect(SYSTEM_PROMPT).toContain('mode=forecast');
  });

  it('contains mode=observed tense guidance', () => {
    expect(SYSTEM_PROMPT).toContain('mode=observed');
  });
});

// ─── computeMetroHashForTest — SEC-3(b) sensor quantization ───────────────────
// Sensor scalars are quantized before hashing (gageFt 0.25 ft, discharge
// 500 cfs, temps 2°F, rain 0.1 in) so refresh-cycle ticks no longer bust the
// cache. The raw values still reach the prompt — only the cache key coarsens.

describe('computeMetroHashForTest — sensor quantization (SEC-3)', () => {
  const withUpriver = (over: Record<string, number | null>): MetroSummaryInput => ({
    ...baseMetroInput,
    metroState: {
      ...(metroState as unknown as Record<string, unknown>),
      upriver: {
        ...(metroState as unknown as { upriver: Record<string, unknown> }).upriver,
        ...over,
      },
    } as unknown as MetroSummaryInput['metroState'],
  });

  it('an upriver gage tick below the 0.25 ft step does not change the hash', () => {
    expect(computeMetroHashForTest(withUpriver({ gageFt: 3.52 })))
      .toBe(computeMetroHashForTest(withUpriver({ gageFt: 3.55 })));
  });

  it('an upriver gage move across the 0.25 ft step changes the hash', () => {
    expect(computeMetroHashForTest(withUpriver({ gageFt: 3.5 })))
      .not.toBe(computeMetroHashForTest(withUpriver({ gageFt: 3.9 })));
  });

  it('a discharge tick within the 500 cfs band does not change the hash', () => {
    expect(computeMetroHashForTest(withUpriver({ dischargeCfs: 1100 })))
      .toBe(computeMetroHashForTest(withUpriver({ dischargeCfs: 1180 })));
  });

  it('air temp ticks within the 2°F band do not change the hash', () => {
    expect(computeMetroHashForTest({ ...baseMetroInput, airTempF: 82 }))
      .toBe(computeMetroHashForTest({ ...baseMetroInput, airTempF: 82.6 }));
  });

  it('rain48hIn ticks below 0.05 in do not change the hash', () => {
    expect(computeMetroHashForTest({ ...baseMetroInput, rain48hIn: 0 }))
      .toBe(computeMetroHashForTest({ ...baseMetroInput, rain48hIn: 0.04 }));
  });

  it('null sensor values hash stably', () => {
    expect(computeMetroHashForTest(withUpriver({ waterTempF: null })))
      .toBe(computeMetroHashForTest(withUpriver({ waterTempF: null })));
  });
});

// ─── MetroSummaryWriteSchema — SEC-4 location_slug constraint ─────────────────
// best_bets_today[].location_slug is serialized into an inline
// speculation-rules <script>; the schema must reject anything that could
// break out of that context (prompt-injection → stored XSS chain).

describe('MetroSummaryWriteSchema — location_slug constraint (SEC-4)', () => {
  const validSummary = {
    headline: 'Calm river day.',
    body_md: 'The river is calm and warm today.',
    top_concerns: [],
    best_bets_today: [{ location_slug: 'belle-isle', reason: 'Flat trails' }],
    disclaimer_kind: 'standard',
    activities: [
      { slug: 'swimming', status: 'safe', note: 'ok' },
      { slug: 'rock-hopping', status: 'safe', note: 'ok' },
      { slug: 'kayaking-whitewater', status: 'caution', note: 'fast' },
      { slug: 'hiking', status: 'safe', note: 'ok' },
    ],
    rapids_class: 'I-II',
    rapids_note: 'Mild rapids today.',
  };

  it('accepts a valid kebab-case slug', () => {
    expect(MetroSummaryWriteSchema.safeParse(validSummary).success).toBe(true);
  });

  it('rejects a script-breakout payload as a slug', () => {
    const evil = {
      ...validSummary,
      best_bets_today: [
        { location_slug: '</script><script>alert(1)</script>', reason: 'x' },
      ],
    };
    expect(MetroSummaryWriteSchema.safeParse(evil).success).toBe(false);
  });

  it('rejects slugs with uppercase, slashes, dots, or spaces', () => {
    for (const slug of ['Belle-Isle', '../etc', 'a b', 'pony.pasture', 'x']) {
      const bad = {
        ...validSummary,
        best_bets_today: [{ location_slug: slug, reason: 'x' }],
      };
      expect(MetroSummaryWriteSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('read schema applies the same constraint', () => {
    const evil = {
      headline: 'h',
      body_md: 'b',
      top_concerns: [],
      best_bets_today: [{ location_slug: '</script>', reason: 'x' }],
      disclaimer_kind: 'standard',
    };
    expect(MetroSummarySchema.safeParse(evil).success).toBe(false);
  });
});

// ─── MetroSummaryWriteSchema — richmond_microcopy degrades, never fails ──────
// A present-but-overlong microcopy used to reject the whole summary (a paid
// call wasted + SEC-7 backoff). Seen live 2026-12-01 in next dev.

describe('MetroSummaryWriteSchema — richmond_microcopy out of range is dropped', () => {
  const base = {
    headline: 'Calm river day.',
    body_md: 'The river is calm today.',
    top_concerns: [],
    best_bets_today: [{ location_slug: 'belle-isle', reason: 'Flat trails' }],
    disclaimer_kind: 'standard',
    activities: [
      { slug: 'swimming', status: 'safe', note: 'ok' },
      { slug: 'rock-hopping', status: 'safe', note: 'ok' },
      { slug: 'kayaking-whitewater', status: 'caution', note: 'fast' },
      { slug: 'hiking', status: 'safe', note: 'ok' },
    ],
    rapids_class: 'I-II',
    rapids_note: 'Mild rapids today.',
  };

  it('keeps an in-range microcopy', () => {
    const text = 'A calm, cool morning on the river — good for a walk on the trails.';
    const parsed = MetroSummaryWriteSchema.parse({ ...base, richmond_microcopy: text });
    expect(parsed.richmond_microcopy).toBe(text);
  });

  it('accepts a summary with no microcopy', () => {
    expect(MetroSummaryWriteSchema.parse(base).richmond_microcopy).toBeUndefined();
  });

  it.each([
    ['overlong', 'x'.repeat(181)],
    ['too short', 'Calm.'],
    ['wrong type', 42],
  ])('drops a %s microcopy and keeps the rest of the summary', (_label, value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const parsed = MetroSummaryWriteSchema.parse({ ...base, richmond_microcopy: value });
    expect(parsed.richmond_microcopy).toBeUndefined();
    expect(parsed.headline).toBe('Calm river day.');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('still rejects a summary whose REQUIRED fields are invalid', () => {
    expect(
      MetroSummaryWriteSchema.safeParse({ ...base, rapids_note: 'x'.repeat(151) }).success,
    ).toBe(false);
  });
});

// ─── Cold season (2026-11-03) ────────────────────────────────────────────────

describe('buildMetroUserMessage — cold season', () => {
  const nov3 = {
    ...baseMetroInput,
    date: '2026-11-03',
    metroState: {
      ...metroState,
      upriver: { ...metroState.upriver, waterTempF: 60.3 },
    } as MetroSummaryInput['metroState'],
  };

  it('Nov 3 at ages 6–9: swim baseline is deny, with the cold reason', () => {
    const msg = buildMetroUserMessage(nov3);
    expect(msg).toMatch(/slug: "swimming", status: "deny", baseReason: "Water 60°F — too cold for kids to swim/);
    expect(msg).toContain('Water band: cool');
    expect(msg).toContain('"cold (cold-shock risk)"');
  });

  it('forecast mode carries the band words, never the number', () => {
    const msg = buildMetroUserMessage({ ...nov3, mode: 'forecast', forecastConfidence: 'high', daysOut: 1 });
    expect(msg).toContain('band words only, never a number');
    expect(msg).not.toContain('Westham water temp');
  });

  it('a freeze warning gets the WINTER / COLD block, never the storm directive', () => {
    const msg = buildMetroUserMessage({
      ...nov3,
      severeWeather: { tier: 'none', message: '' },
      cold: { tier: 'frost', message: 'Freezing temperatures — rocks, bridges and boardwalks stay slick until they warm up.' },
    });
    expect(msg).toContain('--- WINTER / COLD (deterministic safety gate, tier: frost) ---');
    expect(msg).not.toContain('SEVERE WEATHER');
    expect(msg).not.toMatch(/seek shelter now/);
  });

  it('off-season with nothing current: says testing is off, cites no numbers', () => {
    const msg = buildMetroUserMessage({ ...nov3, waterQualityUntested: true });
    expect(msg).toContain('Bacteria testing: OFF-SEASON');
  });

  it('cache key: 59.4°F and 60.3°F share the 2°F temp bucket but not the band → different keys', () => {
    const at = (t: number) => computeMetroHashForTest({
      ...nov3,
      metroState: { ...metroState, upriver: { ...metroState.upriver, waterTempF: t } } as MetroSummaryInput['metroState'],
    });
    expect(at(59.4)).not.toBe(at(60.3));
  });

  it('cache key changes with the cold tier', () => {
    const base = computeMetroHashForTest(nov3);
    const frost = computeMetroHashForTest({ ...nov3, cold: { tier: 'frost', message: 'x' } });
    expect(frost).not.toBe(base);
  });

  it('cache key changes with the age bucket via the verdicts, too', () => {
    expect(computeMetroHashForTest(nov3)).not.toBe(computeMetroHashForTest({ ...nov3, ageBucket: 'none' }));
  });
});

describe('buildMetroUserMessage — Phase 2 day forecast', () => {
  it('a forecast-driven frost gate includes the day forecast line', () => {
    const msg = buildMetroUserMessage({
      ...baseMetroInput,
      date: '2026-11-20',
      cold: {
        tier: 'frost',
        message: 'Freezing overnight (low 27°F) — rocks, bridges and boardwalks stay slick until they warm up.',
        detail: 'Forecast low 27°F · high 48°F · feels like 46°F at midday',
      },
    });
    expect(msg).toContain('--- WINTER / COLD (deterministic safety gate, tier: frost) ---');
    expect(msg).toContain('Day forecast: Forecast low 27°F · high 48°F');
  });

  it('chilly: no gate block, just a dress-warm forecast line', () => {
    const msg = buildMetroUserMessage({
      ...baseMetroInput,
      cold: { tier: 'chilly', message: '', detail: 'Forecast low 36°F · high 44°F · feels like 41°F at midday' },
    });
    expect(msg).not.toContain('WINTER / COLD');
    expect(msg).toMatch(/Day forecast: .*chilly; suggest warm layers/);
  });
});

describe('buildMetroUserMessage — river level unavailable', () => {
  const noGage = {
    ...baseMetroInput,
    metroState: { ...metroState, upriver: { ...metroState.upriver, gageFt: null } } as MetroSummaryInput['metroState'],
  };

  it('never substitutes a "normal" 3 ft gage; tells the AI the level is unavailable', () => {
    const msg = buildMetroUserMessage(noGage);
    expect(msg).not.toMatch(/Gage 3 ft/);
    expect(msg).toContain('rapids_class: UNKNOWN');
    expect(msg).toContain('RIVER LEVEL UNAVAILABLE');
    expect(msg).toMatch(/slug: "swimming", status: "caution", baseReason: "River level unavailable/);
  });
});

describe('buildMetroUserMessage — overflow status unavailable', () => {
  const unknown = { ...baseMetroInput, date: '2026-07-15', csoStatusUnavailable: true };

  it('never claims "no active overflows"; swimming baseline is caution', () => {
    const msg = buildMetroUserMessage(unknown);
    expect(msg).toContain('STATUS UNAVAILABLE');
    expect(msg).not.toContain('no active overflows');
    expect(msg).toContain('Active CSO overflow advisory: UNKNOWN');
    expect(msg).toMatch(/slug: "swimming", status: "caution", baseReason: "Overflow status unavailable/);
  });

  it('changes the metro cache key; false leaves it unchanged', () => {
    const base = { ...baseMetroInput, date: '2026-07-15' };
    expect(computeMetroHashForTest(unknown)).not.toBe(computeMetroHashForTest(base));
    expect(computeMetroHashForTest({ ...base, csoStatusUnavailable: false })).toBe(computeMetroHashForTest(base));
  });
});
