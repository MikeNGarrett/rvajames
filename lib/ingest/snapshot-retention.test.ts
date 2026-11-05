import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(),
}));

import { createServerClient } from '@/lib/supabase/server';
import {
  PRUNE_MAX_ROWS_PER_SOURCE,
  SNAPSHOT_RETENTION,
  retentionCutoff,
  runSnapshotRetention,
} from './snapshot-retention';

const NOW = new Date('2026-11-05T08:00:00Z'); // the 03:00 ET run

describe('SNAPSHOT_RETENTION', () => {
  it('covers every source that writes conditions_snapshots rows', () => {
    // usgs: lib/ingest/usgs.ts · nws_hourly: lib/ingest/nws.ts · noaa-ahps: lib/ingest/noaa-ahps.ts
    expect(SNAPSHOT_RETENTION.map((p) => p.source).sort())
      .toEqual(['noaa-ahps', 'nws_hourly', 'usgs']);
  });

  it('keeps at least the 72 h sparkline plus a day of margin', () => {
    for (const p of SNAPSHOT_RETENTION) expect(p.keepDays).toBeGreaterThanOrEqual(4);
  });
});

describe('retentionCutoff', () => {
  it('is keepDays before now, as an ISO timestamp', () => {
    expect(retentionCutoff(NOW, 30)).toBe('2026-10-06T08:00:00.000Z');
    expect(retentionCutoff(NOW, 4)).toBe('2026-11-01T08:00:00.000Z');
  });

  it('refuses a window that would cut into the 72 h sparkline', () => {
    expect(() => retentionCutoff(NOW, 3)).toThrow(/>= 4/);
    expect(() => retentionCutoff(NOW, Number.NaN)).toThrow(/>= 4/);
  });
});

describe('runSnapshotRetention', () => {
  const rpc = vi.fn();

  beforeEach(() => {
    rpc.mockReset();
    vi.mocked(createServerClient).mockResolvedValue({ rpc } as never);
  });

  it('prunes each source with its own cutoff and the per-run cap', async () => {
    rpc.mockResolvedValue({ data: 3, error: null });
    const result = await runSnapshotRetention(NOW, [
      { source: 'usgs', keepDays: 30 },
      { source: 'nws_hourly', keepDays: 7 },
    ]);

    expect(rpc).toHaveBeenNthCalledWith(1, 'prune_conditions_snapshots', {
      p_source: 'usgs', p_older_than: '2026-10-06T08:00:00.000Z', p_max_rows: PRUNE_MAX_ROWS_PER_SOURCE,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, 'prune_conditions_snapshots', {
      p_source: 'nws_hourly', p_older_than: '2026-10-29T08:00:00.000Z', p_max_rows: PRUNE_MAX_ROWS_PER_SOURCE,
    });
    expect(result).toEqual({ ok: true, rowsWritten: 6, error: undefined });
  });

  it('keeps going after one source fails and reports the failure', async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { message: 'Could not find the function' } })
      .mockResolvedValueOnce({ data: 24, error: null });
    const result = await runSnapshotRetention(NOW, [
      { source: 'usgs', keepDays: 30 },
      { source: 'noaa-ahps', keepDays: 30 },
    ]);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ok: false, rowsWritten: 24, error: 'usgs: Could not find the function' });
  });

  it('never calls the database with a window under the floor', async () => {
    const result = await runSnapshotRetention(NOW, [{ source: 'usgs', keepDays: 1 }]);
    expect(rpc).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^usgs: .*>= 4/);
  });

  it('logs when a source hits the cap (backlog drains on later runs)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    rpc.mockResolvedValue({ data: PRUNE_MAX_ROWS_PER_SOURCE, error: null });
    await runSnapshotRetention(NOW, [{ source: 'usgs', keepDays: 30 }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('hit the'));
    warn.mockRestore();
  });
});
