/**
 * Pure helpers in the CSO ingest: which status columns a scrape may stamp,
 * and how a partial scrape is reported. (The I/O path needs the BROWSER
 * binding and is covered by the live smoke test.)
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));

import { outfallStatusColumns, partialCoverageError } from './cso';

const NOW = '2026-12-01T06:00:00.000Z';

describe('outfallStatusColumns', () => {
  it('stamps status + observed-at for a site EmNet reported', () => {
    expect(outfallStatusColumns({ reported: true, overflow: false, csoLastOccurrence: null }, NOW))
      .toEqual({ current_overflow: false, current_overflow_observed_at: NOW });
  });

  it('writes nothing for an unreported site, so its observed-at ages out', () => {
    expect(outfallStatusColumns({ reported: false, overflow: null, csoLastOccurrence: null }, NOW)).toEqual({});
  });
});

describe('partialCoverageError', () => {
  const site = (name: string, reported: boolean, affectsJamesMainstem = true) =>
    ({ name, reported, affectsJamesMainstem });

  it('is null when every mainstem outfall reported', () => {
    expect(partialCoverageError([site('CSO 20', true), site('CSO 21', true)])).toBeNull();
  });

  it('names the mainstem outfalls that did not report', () => {
    expect(partialCoverageError([site('CSO 20', true), site('CSO 6', false), site('CSO 40', false)]))
      .toBe('Partial: 2 of 3 James mainstem outfalls did not report (CSO 6, CSO 40)');
  });

  it('ignores non-mainstem sites', () => {
    expect(partialCoverageError([site('CSO 20', true), site('Gillies Creek', false, false)])).toBeNull();
  });
});
