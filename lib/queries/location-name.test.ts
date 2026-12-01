/**
 * SEC-8 (security audit 2026-12-01): getLocationNameBySlug is the gate that
 * keeps attacker-controlled URL text off the per-location share card and out
 * of page titles. Non-slug input must be rejected without a DB round-trip;
 * slug-shaped input is looked up (published access points only).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(),
}));

import { createServerClient } from '@/lib/supabase/server';
import { getLocationNameBySlug } from './location';

function mockLocationsQuery(row: { name: string } | null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  const chain = { select: vi.fn(), eq: vi.fn(), maybeSingle };
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  const client = { from: vi.fn().mockReturnValue(chain) };
  vi.mocked(createServerClient).mockResolvedValue(client as never);
  return { client, chain };
}

describe('getLocationNameBySlug — SEC-8 slug gate', () => {
  beforeEach(() => vi.mocked(createServerClient).mockReset());

  it.each([
    'AUDIT TEST - not real',                       // decoded spaces + capitals
    'belle isle closed sewage spill',
    'Belle-Isle',                                  // uppercase
    'x',                                           // too short
    'a'.repeat(65),                                // too long
    '../admin',
    '<script>',
  ])('rejects %j without querying the database', async (slug) => {
    expect(await getLocationNameBySlug(slug)).toBeNull();
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it('returns the published name for a known slug', async () => {
    const { chain } = mockLocationsQuery({ name: 'Belle Isle' });
    expect(await getLocationNameBySlug('belle-isle')).toBe('Belle Isle');
    expect(chain.eq).toHaveBeenCalledWith('slug', 'belle-isle');
    expect(chain.eq).toHaveBeenCalledWith('published', true);
  });

  it('returns null (not the slug) for a slug-shaped but unknown location', async () => {
    mockLocationsQuery(null);
    expect(await getLocationNameBySlug('river-closed-sewage-spill')).toBeNull();
  });
});
