/**
 * runNwsIngestion — alert reconcile wiring (stale-row closing).
 * Supabase and fetch are mocked; the pure rules live in nws-reconcile.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));

import { createServerClient } from '@/lib/supabase/server';
import { runNwsIngestion } from './nws';

interface Row { id: string; source_id: string; effective_to: string | null }

function makeSupabase(open: Row[]) {
  const inserted: Array<Record<string, unknown>> = [];
  const closedIds: string[][] = [];
  const advisories = {
    // select('id') for the upsert lookup, select('id, source_id') for reconcile
    select: (cols: string) => {
      if (cols === 'id') {
        const chain: Record<string, unknown> = {};
        chain.eq = () => chain;
        chain.maybeSingle = async () => ({ data: null });
        return chain;
      }
      const chain: Record<string, unknown> = {};
      chain.eq = () => chain;
      chain.not = () => chain;
      chain.or = async () => ({ data: open, error: null });
      return chain;
    },
    insert: async (row: Record<string, unknown>) => { inserted.push(row); return { error: null }; },
    update: (patch: Record<string, unknown>) => ({
      eq: async () => ({ error: null }),
      in: async (_c: string, ids: string[]) => {
        expect(patch.effective_to).toEqual(expect.any(String));
        closedIds.push(ids);
        return { error: null };
      },
    }),
  };
  const client = {
    from: (t: string) =>
      t === 'advisories'
        ? advisories
        : { select: () => ({ eq: () => ({ single: async () => ({ data: null }) }) }), insert: async () => ({ error: null }) },
  };
  return { client, inserted, closedIds };
}

const alert = (id: string, over: Record<string, unknown> = {}) => ({
  properties: {
    id, event: 'Winter Storm Warning', severity: 'Severe', headline: 'h', description: 'd',
    effective: '2026-12-01T00:00:00Z', onset: null, expires: '2026-12-02T00:00:00Z', areaDesc: 'Richmond',
    messageType: 'Alert', references: [], ...over,
  },
});

function stubFetch(perPoint: Array<unknown | 'fail'>) {
  let alertCall = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/alerts/active')) {
      const r = perPoint[alertCall++];
      if (r === 'fail') return new Response('nope', { status: 503 });
      return new Response(JSON.stringify({ features: r }), { status: 200 });
    }
    return new Response('{}', { status: 500 }); // hourly + Open-Meteo: skipped
  }));
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('runNwsIngestion alert reconcile', () => {
  const open: Row[] = [
    { id: 'r-live', source_id: 'urn:LIVE', effective_to: null },
    { id: 'r-stale', source_id: 'urn:STALE', effective_to: null },
  ];

  it('keeps live alerts open and closes stale ones when all points succeed', async () => {
    const s = makeSupabase(open);
    vi.mocked(createServerClient).mockResolvedValue(s.client as never);
    stubFetch([[alert('urn:LIVE')], [alert('urn:LIVE')]]);
    await runNwsIngestion();
    expect(s.closedIds).toEqual([['r-stale']]);
  });

  it('closes nothing by absence when one point fetch fails', async () => {
    const s = makeSupabase(open);
    vi.mocked(createServerClient).mockResolvedValue(s.client as never);
    stubFetch([[alert('urn:LIVE')], 'fail']);
    await runNwsIngestion();
    expect(s.closedIds).toEqual([]);
  });

  it('closes rows referenced by an Update even after a partial failure', async () => {
    const s = makeSupabase(open);
    vi.mocked(createServerClient).mockResolvedValue(s.client as never);
    stubFetch([[alert('urn:LIVE', { messageType: 'Update', references: [{ identifier: 'urn:STALE' }] })], 'fail']);
    await runNwsIngestion();
    expect(s.closedIds).toEqual([['r-stale']]);
  });

  it('never stores a Cancel message, but closes what it references', async () => {
    const s = makeSupabase(open);
    vi.mocked(createServerClient).mockResolvedValue(s.client as never);
    stubFetch([[alert('urn:CANCEL', { messageType: 'Cancel', references: [{ identifier: 'urn:LIVE' }] })], []]);
    await runNwsIngestion();
    expect(s.inserted).toEqual([]);
    expect(s.closedIds).toEqual([['r-live', 'r-stale']]);
  });
});
