/**
 * Tests for lib/safety/upstream-cso.ts — sub-goal 83.
 *
 * All Supabase queries are mocked; no I/O.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(),
}));

import { createServerClient } from '@/lib/supabase/server';
import { getUpstreamCsoForLocation } from './upstream-cso';

// ── Mock helpers ──────────────────────────────────────────────────────────────

/**
 * Build a flexible Supabase mock that handles any filter-method chain order.
 * Every intermediate method (select, eq, gt, lt, …) returns the same chain
 * object so any permutation works. Only `.order()` resolves with data.
 *
 * Covers both the default chain (gt → lt → eq → order) and the forSelectedDate
 * chain (lt → gt → lt → eq → order).
 */
function makeMockClient(rows: object[], queryError: { message: string } | null = null) {
   
  const chain: Record<string, any> = {};
  const terminal = vi.fn().mockResolvedValue({ data: rows, error: queryError });
  for (const m of ['select', 'eq', 'gt', 'lt', 'limit', 'maybeSingle', 'update', 'match']) {
    chain[m] = vi.fn().mockReturnValue(chain);
  }
  chain['order'] = terminal;
  return { from: vi.fn().mockReturnValue(chain) };
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

/** An outfall row as returned by the Supabase embedded select */
function makeRow(
  name: string,
  lng: number,
  affectsMainstem: boolean,
  effectiveFrom: string,
) {
  return {
    effective_from: effectiveFrom,
    cso_outfalls: { name, lng, affects_james_mainstem: affectsMainstem },
  };
}

// 1 hour ago, well inside the 48-hour window
const RECENT = new Date(Date.now() - 3_600_000).toISOString();

// Pony Pasture lng ≈ -77.515
const LOCATION_LNG = -77.515;
// Upstream outfall (further west = smaller lng)
const UPSTREAM_LNG = -77.55;

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('getUpstreamCsoForLocation', () => {
  afterEach(() => vi.clearAllMocks());

  it('returns count=0 / empty outfalls when query returns no rows', async () => {
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);
    const result = await getUpstreamCsoForLocation(LOCATION_LNG);
    expect(result.count).toBe(0);
    expect(result.mostRecentAt).toBeNull();
    expect(result.outfalls).toHaveLength(0);
  });

  it('counts an upstream outfall (lng < locationLng) within the window', async () => {
    const rows = [makeRow('Manchester CSO', UPSTREAM_LNG, true, RECENT)];
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient(rows) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG);

    expect(result.count).toBe(1);
    expect(result.mostRecentAt).toBe(RECENT);
    expect(result.outfalls[0].name).toBe('Manchester CSO');
    expect(result.outfalls[0].hoursAgo).toBeGreaterThanOrEqual(0);
    expect(result.outfalls[0].hoursAgo).toBeLessThanOrEqual(2);
  });

  /**
   * Downstream outfalls are filtered out by the query (lng > locationLng),
   * so the mock returns an empty set — simulating correct DB filtering.
   */
  it('does NOT count a downstream outfall (query mock returns empty)', async () => {
    // The DB filters lng < locationLng; downstream rows never come back.
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG);
    expect(result.count).toBe(0);
  });

  /**
   * Outfalls outside the 48h window are filtered by the query.
   * Mock returns empty to simulate the DB-side effective_from > windowStart filter.
   */
  it('does NOT count an outfall outside the 48h window (query mock returns empty)', async () => {
    // The DB filters effective_from > windowStart; OLD rows never come back.
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG);
    expect(result.count).toBe(0);
  });

  /**
   * Non-mainstem outfalls are filtered by the query (affects_james_mainstem=false).
   * Mock returns empty to simulate the DB-side filter.
   */
  it('does NOT count an outfall with affects_james_mainstem=false (query mock returns empty)', async () => {
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG);
    expect(result.count).toBe(0);
  });

  it('returns multiple outfalls ordered by effective_from DESC (most recent first)', async () => {
    const older  = new Date(Date.now() - 10 * 3_600_000).toISOString();
    const newer  = new Date(Date.now() -  2 * 3_600_000).toISOString();
    // DB returns rows in DESC order already
    const rows = [
      makeRow('Manchester CSO', UPSTREAM_LNG, true, newer),
      makeRow('Belle Isle CSO', UPSTREAM_LNG - 0.01, true, older),
    ];
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient(rows) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG);

    expect(result.count).toBe(2);
    expect(result.mostRecentAt).toBe(newer);
    expect(result.outfalls[0].name).toBe('Manchester CSO');
    expect(result.outfalls[1].name).toBe('Belle Isle CSO');
    expect(result.outfalls[0].hoursAgo).toBeLessThan(result.outfalls[1].hoursAgo);
  });

  it('returns count=0 on Supabase query error (defensive)', async () => {
    vi.mocked(createServerClient).mockResolvedValue(
      makeMockClient([], { message: 'connection refused' }) as never,
    );
    const result = await getUpstreamCsoForLocation(LOCATION_LNG);
    expect(result.count).toBe(0);
    expect(result.mostRecentAt).toBeNull();
  });

  it('computes hoursAgo correctly for a 3-hour-old event', async () => {
    const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const rows = [makeRow('Test Outfall', UPSTREAM_LNG, true, threeHoursAgo)];
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient(rows) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG);
    // Math.floor — should be 3 (within ±1 due to ms timing in tests)
    expect(result.outfalls[0].hoursAgo).toBeGreaterThanOrEqual(2);
    expect(result.outfalls[0].hoursAgo).toBeLessThanOrEqual(4);
  });
});

// ── forSelectedDate mode ──────────────────────────────────────────────────────

describe('getUpstreamCsoForLocation — forSelectedDate', () => {
  afterEach(() => vi.clearAllMocks());

  it('returns outfalls when mock returns rows for the selected date', async () => {
    // effective_from overlapping the selected date
    const rows = [makeRow('Manchester CSO', UPSTREAM_LNG, true, RECENT)];
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient(rows) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG, 48, '2026-05-30');

    expect(result.count).toBe(1);
    expect(result.outfalls[0].name).toBe('Manchester CSO');
  });

  it('returns count=0 when mock returns empty rows for the selected date', async () => {
    // DB filters out advisories that don't overlap the selected date
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG, 48, '2026-06-01');

    expect(result.count).toBe(0);
    expect(result.mostRecentAt).toBeNull();
    expect(result.outfalls).toHaveLength(0);
  });

  it('returns count=0 on query error in forSelectedDate mode', async () => {
    vi.mocked(createServerClient).mockResolvedValue(
      makeMockClient([], { message: 'timeout' }) as never,
    );

    const result = await getUpstreamCsoForLocation(LOCATION_LNG, 48, '2026-05-30');

    expect(result.count).toBe(0);
    expect(result.mostRecentAt).toBeNull();
  });

  it('mostRecentAt reflects effective_from of the first (most recent) row', async () => {
    const older = new Date(Date.now() - 10 * 3_600_000).toISOString();
    const newer = new Date(Date.now() -  2 * 3_600_000).toISOString();
    const rows = [
      makeRow('Manchester CSO', UPSTREAM_LNG,       true, newer),
      makeRow('Belle Isle CSO', UPSTREAM_LNG - 0.01, true, older),
    ];
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient(rows) as never);

    const result = await getUpstreamCsoForLocation(LOCATION_LNG, 48, '2026-05-30');

    expect(result.count).toBe(2);
    expect(result.mostRecentAt).toBe(newer);
  });
});

// ── Overflow status unavailable (2026-11-30) ──────────────────────────────────

import {
  unreportedOutfalls, csoFeedUnavailable, csoActivityFlags, type CsoFeed,
} from './upstream-cso';

describe('unreportedOutfalls / csoFeedUnavailable', () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const fresh = '2026-12-01T06:00:40Z';  // 6 h old
  const stale = '2026-11-30T18:00:40Z';  // 18 h old — missed the 06:00 check
  const feed: CsoFeed = [
    { name: 'CSO 20', lng: -77.4945, observedAt: fresh },
    { name: 'CSO 15', lng: -77.4576, observedAt: stale },
    { name: 'CSO 6',  lng: -77.4318, observedAt: null },
  ];

  it('lists only upstream outfalls that are stale or never reported', () => {
    expect(unreportedOutfalls(feed, -77.47, NOW)).toEqual([]);              // Texas Beach: only CSO 20 upstream
    expect(unreportedOutfalls(feed, -77.4478, NOW)).toEqual(['CSO 15']);   // North Point Beach
    expect(unreportedOutfalls(feed, -77.40, NOW)).toEqual(['CSO 15', 'CSO 6']);
  });

  it('a spot with nothing upstream is never "unavailable" while the read works', () => {
    expect(unreportedOutfalls(feed, -77.55, NOW)).toEqual([]);
  });

  it('a failed read or an empty catalog can vouch for nothing', () => {
    expect(unreportedOutfalls(null, -77.47, NOW)).toBeNull();
    expect(unreportedOutfalls([], -77.47, NOW)).toBeNull();
    expect(csoFeedUnavailable(null, NOW)).toBe(true);
    expect(csoFeedUnavailable([], NOW)).toBe(true);
  });

  it('river-wide: any stale mainstem outfall makes the status unavailable', () => {
    expect(csoFeedUnavailable(feed, NOW)).toBe(true);
    expect(csoFeedUnavailable([feed[0]], NOW)).toBe(false);
  });

  it('13 h window: the 12-hourly scrape plus an hour of slack', () => {
    const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
    expect(unreportedOutfalls([{ name: 'A', lng: -77.5, observedAt: at(12.9) }], null, NOW)).toEqual([]);
    expect(unreportedOutfalls([{ name: 'A', lng: -77.5, observedAt: at(13.1) }], null, NOW)).toEqual(['A']);
  });
});

describe('getUpstreamCsoForLocation — statusUnavailable', () => {
  afterEach(() => vi.clearAllMocks());
  const freshFeed = (lng: number): Promise<CsoFeed> =>
    Promise.resolve([{ name: 'CSO X', lng, observedAt: new Date().toISOString() }]);
  const staleFeed = (lng: number): Promise<CsoFeed> =>
    Promise.resolve([{ name: 'CSO X', lng, observedAt: new Date(Date.now() - 20 * 3_600_000).toISOString() }]);

  it('confirmed clear: no rows and every upstream outfall reported', async () => {
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);
    const r = await getUpstreamCsoForLocation(LOCATION_LNG, 72, undefined, freshFeed(UPSTREAM_LNG));
    expect(r).toMatchObject({ count: 0, statusUnavailable: false });
  });

  it('an upstream outfall that missed the last check → unavailable, not "no overflows"', async () => {
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);
    const r = await getUpstreamCsoForLocation(LOCATION_LNG, 72, undefined, staleFeed(UPSTREAM_LNG));
    expect(r).toMatchObject({ count: 0, statusUnavailable: true });
  });

  it('a stale outfall DOWNSTREAM does not affect this spot', async () => {
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);
    const r = await getUpstreamCsoForLocation(LOCATION_LNG, 72, undefined, staleFeed(-77.40));
    expect(r.statusUnavailable).toBe(false);
  });

  it('a failed advisory read → unavailable (was a silent count 0)', async () => {
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([], { message: 'timeout' }) as never);
    const r = await getUpstreamCsoForLocation(LOCATION_LNG, 72, undefined, freshFeed(UPSTREAM_LNG));
    expect(r).toMatchObject({ count: 0, statusUnavailable: true });
  });

  it('a failed outfall read → unavailable', async () => {
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient([]) as never);
    const r = await getUpstreamCsoForLocation(LOCATION_LNG, 72, undefined, Promise.resolve(null));
    expect(r.statusUnavailable).toBe(true);
  });

  it('known overflows are still counted when another monitor is stale', async () => {
    const rows = [makeRow('CSO Y', UPSTREAM_LNG, true, RECENT)];
    vi.mocked(createServerClient).mockResolvedValue(makeMockClient(rows) as never);
    const r = await getUpstreamCsoForLocation(LOCATION_LNG, 72, undefined, staleFeed(UPSTREAM_LNG));
    expect(r).toMatchObject({ count: 1, statusUnavailable: true });
  });
});

describe('csoActivityFlags', () => {
  const sig = (count: number, statusUnavailable: boolean) =>
    ({ count, mostRecentAt: null, outfalls: [], statusUnavailable });

  it('a known overflow wins over an unknown status', () => {
    expect(csoActivityFlags(sig(2, true))).toEqual({ activeCSOAdvisory: true, csoStatusUnavailable: false });
  });
  it('unknown status with nothing known', () => {
    expect(csoActivityFlags(sig(0, true))).toEqual({ activeCSOAdvisory: false, csoStatusUnavailable: true });
  });
  it('confirmed clear (null signal)', () => {
    expect(csoActivityFlags(null)).toEqual({ activeCSOAdvisory: false, csoStatusUnavailable: false });
  });
});
