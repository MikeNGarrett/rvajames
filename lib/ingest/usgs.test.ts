import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(),
}));

import { createServerClient } from '@/lib/supabase/server';
import { buildUsgsSnapshotRows, runUsgsIngestion } from './usgs';

// ─── fixture ──────────────────────────────────────────────────────────────────

/** 24 h of 15-minute values ending at `last`, like the real period=P1D reply. */
function series(site: string, param: string, last: string, values: string[] = []) {
  const end = new Date('2026-11-05T14:15:00Z').getTime();
  const filler = Array.from({ length: 95 }, (_, i) => ({
    value: '1.00',
    dateTime: new Date(end - (95 - i) * 900_000).toISOString().replace('Z', '-00:00'),
  }));
  const tail = [...values, last].map((v, i, all) => ({
    value: v,
    dateTime: i === all.length - 1 ? '2026-11-05T09:15:00.000-05:00' : '2026-11-05T09:00:00.000-05:00',
  }));
  return {
    variable: { variableCode: [{ value: param }] },
    values: [{ value: [...filler, ...tail] }],
    sourceInfo: { siteCode: [{ value: site }] },
  };
}

function response(opts: { westhamTempC?: string; tidal?: string } = {}) {
  const ts = [
    series('02037500', '00065', '3.20'),
    series('02037500', '00060', '3010'),
    series('02037705', '62620', opts.tidal ?? '1.45'),
    series('02035000', '00010', '12.5'),   // Cartersville temp proxy
    series('02035000', '00060', '2800'),   // proxy discharge — never stored
  ];
  if (opts.westhamTempC) ts.push(series('02037500', '00010', opts.westhamTempC));
  return { value: { timeSeries: ts } };
}

const GAUGES = [
  { id: 'loc-westham', usgs_station_id: '02037500' },
  { id: 'loc-locks',   usgs_station_id: '02037705' },
];

// ─── buildUsgsSnapshotRows ────────────────────────────────────────────────────

describe('buildUsgsSnapshotRows — slim payload', () => {
  it('writes one row per gauge with the typed columns unchanged', () => {
    const rows = buildUsgsSnapshotRows(response(), GAUGES);
    expect(rows).toHaveLength(2);

    const [westham, locks] = rows;
    expect(westham).toMatchObject({
      location_id: 'loc-westham', source: 'usgs',
      gage_ft: 3.2, discharge_cfs: 3010, water_temp_f: 54.5, // 12.5 °C proxied
    });
    expect(locks).toMatchObject({
      location_id: 'loc-locks', source: 'usgs',
      gage_ft: 1.45, discharge_cfs: null, water_temp_f: 54.5,
    });
  });

  it('stores only the latest reading per series, with the USGS observation time', () => {
    const [westham] = buildUsgsSnapshotRows(response(), GAUGES);
    expect(westham.payload).toEqual({
      format: 'usgs-latest-v1',
      site: '02037500',
      readings: [
        { site: '02037500', param: '00065', value: 3.2,  at: '2026-11-05T09:15:00.000-05:00' },
        { site: '02037500', param: '00060', value: 3010, at: '2026-11-05T09:15:00.000-05:00' },
        // provenance of water_temp_f: the proxy station, raw °C
        { site: '02035000', param: '00010', value: 12.5, at: '2026-11-05T09:15:00.000-05:00' },
      ],
    });
  });

  it('never stores the raw response or other stations\' series', () => {
    const raw = response();
    const rows = buildUsgsSnapshotRows(raw, GAUGES);
    for (const row of rows) {
      const json = JSON.stringify(row.payload);
      expect(json).not.toContain('timeSeries');
      expect(json).not.toContain('2800');               // proxy discharge
      expect(json.length).toBeLessThan(500);            // was ~69 kB per row
      expect(json.length * 50).toBeLessThan(JSON.stringify(raw).length);
    }
    // City Locks row carries only its own series + the temp proxy
    expect(rows[1].payload.readings.map((r) => `${r.site}:${r.param}`))
      .toEqual(['02037705:62620', '02035000:00010']);
  });

  it('prefers a gauge\'s own temperature sensor and then omits the proxy reading', () => {
    const [westham, locks] = buildUsgsSnapshotRows(response({ westhamTempC: '10.0' }), GAUGES);
    expect(westham.water_temp_f).toBe(50);
    expect(westham.payload.readings.filter((r) => r.param === '00010'))
      .toEqual([{ site: '02037500', param: '00010', value: 10, at: '2026-11-05T09:15:00.000-05:00' }]);
    // the other gauge still falls back to the proxy
    expect(locks.water_temp_f).toBe(54.5);
  });

  it('keeps the no-data sentinel as a null reading so the gap is visible', () => {
    const [, locks] = buildUsgsSnapshotRows(response({ tidal: '-999999' }), GAUGES);
    expect(locks.gage_ft).toBeNull();
    expect(locks.payload.readings[0]).toEqual({
      site: '02037705', param: '62620', value: null, at: '2026-11-05T09:15:00.000-05:00',
    });
  });

  it('writes an empty-readings row for a gauge USGS returned nothing for', () => {
    const rows = buildUsgsSnapshotRows(
      { value: { timeSeries: [] } },
      [...GAUGES, { id: 'loc-none', usgs_station_id: null }],
    );
    expect(rows.map((r) => r.location_id)).toEqual(['loc-westham', 'loc-locks']);
    expect(rows[0]).toMatchObject({ gage_ft: null, discharge_cfs: null, water_temp_f: null });
    expect(rows[0].payload).toEqual({ format: 'usgs-latest-v1', site: '02037500', readings: [] });
  });
});

// ─── runUsgsIngestion: what actually reaches the insert ───────────────────────

describe('runUsgsIngestion', () => {
  let inserted: unknown[] | null;

  beforeEach(() => {
    inserted = null;
    const client = {
      from: vi.fn((table: string) => {
        if (table === 'locations') {
          return {
            select: () => ({
              eq: () => Promise.resolve({
                data: GAUGES.map((g) => ({ ...g, slug: g.id })),
                error: null,
              }),
            }),
          };
        }
        return {
          insert: vi.fn((rows: unknown[]) => {
            inserted = rows;
            return Promise.resolve({ error: null });
          }),
        };
      }),
    };
    vi.mocked(createServerClient).mockResolvedValue(client as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify(response()), { status: 200 }),
    ));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('inserts the slim payload, not the fetched response', async () => {
    const result = await runUsgsIngestion();
    expect(result).toEqual({ ok: true, rowsWritten: 2 });
    expect(inserted).toHaveLength(2);
    for (const row of inserted as { payload: unknown }[]) {
      expect(row.payload).toMatchObject({ format: 'usgs-latest-v1' });
      expect(JSON.stringify(row.payload)).not.toContain('timeSeries');
    }
  });
});
