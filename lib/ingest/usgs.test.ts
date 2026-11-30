import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(),
}));

import { createServerClient } from '@/lib/supabase/server';
import { buildUsgsSnapshotRows, latestContinuousUrl, runUsgsIngestion } from './usgs';

// ─── fixture: USGS Water Data API `latest-continuous` (shape verified live 2026-11-30) ──

const NOW = new Date('2026-11-05T14:30:00Z');
const AT = '2026-11-05T14:15:00+00:00';

function feature(
  site: string,
  param: string,
  value: string | null,
  opts: { time?: string; statistic?: string; unit?: string } = {},
) {
  return {
    type: 'Feature',
    properties: {
      monitoring_location_id: `USGS-${site}`,
      parameter_code: param,
      statistic_id: opts.statistic ?? '00011',
      time: opts.time ?? AT,
      value,
      unit_of_measure: opts.unit ?? 'ft',
    },
  };
}

function response(opts: { westhamTempC?: string; tidal?: string | null; westhamTime?: string } = {}) {
  const features = [
    feature('02037500', '00065', '3.20', { time: opts.westhamTime }),
    feature('02037500', '00060', '3010', { time: opts.westhamTime, unit: 'ft^3/s' }),
    feature('02037705', '62620', opts.tidal === undefined ? '1.45' : opts.tidal),
    feature('02035000', '00010', '12.5', { unit: 'degC' }),     // Cartersville temp proxy
    feature('02035000', '00060', '2800', { unit: 'ft^3/s' }),   // proxy discharge — never stored
  ];
  if (opts.westhamTempC) features.push(feature('02037500', '00010', opts.westhamTempC, { unit: 'degC' }));
  return { type: 'FeatureCollection' as const, features, numberReturned: features.length };
}

const GAUGES = [
  { id: 'loc-westham', usgs_station_id: '02037500' },
  { id: 'loc-locks',   usgs_station_id: '02037705' },
];

// ─── latestContinuousUrl ──────────────────────────────────────────────────────

describe('latestContinuousUrl', () => {
  it('asks the Water Data API for every site and parameter in one request', () => {
    const url = new URL(latestContinuousUrl(['02037500', '02037705'], ['00065', '62620']));
    expect(url.origin + url.pathname)
      .toBe('https://api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/items');
    expect(url.searchParams.get('monitoring_location_id')).toBe('USGS-02037500,USGS-02037705');
    expect(url.searchParams.get('parameter_code')).toBe('00065,62620');
    expect(url.searchParams.get('f')).toBe('json');
    expect(url.toString()).not.toContain('waterservices.usgs.gov');
  });
});

// ─── buildUsgsSnapshotRows ────────────────────────────────────────────────────

describe('buildUsgsSnapshotRows — Water Data API', () => {
  it('writes one row per gauge; string values become numbers', () => {
    const rows = buildUsgsSnapshotRows(response(), GAUGES, NOW);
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

  it('stores only the latest reading per series, with the USGS observation time (UTC)', () => {
    const [westham] = buildUsgsSnapshotRows(response(), GAUGES, NOW);
    expect(westham.payload).toEqual({
      format: 'usgs-latest-v2',
      site: '02037500',
      readings: [
        { site: '02037500', param: '00065', value: 3.2,  at: AT },
        { site: '02037500', param: '00060', value: 3010, at: AT },
        // provenance of water_temp_f: the proxy station, raw °C
        { site: '02035000', param: '00010', value: 12.5, at: AT },
      ],
    });
  });

  it('never stores other stations\' series', () => {
    const rows = buildUsgsSnapshotRows(response(), GAUGES, NOW);
    for (const row of rows) {
      const json = JSON.stringify(row.payload);
      expect(json).not.toContain('2800');               // proxy discharge
      expect(json.length).toBeLessThan(500);
    }
    expect(rows[1].payload.readings.map((r) => `${r.site}:${r.param}`))
      .toEqual(['02037705:62620', '02035000:00010']);
  });

  it('prefers a gauge\'s own temperature sensor and then omits the proxy reading', () => {
    const [westham, locks] = buildUsgsSnapshotRows(response({ westhamTempC: '10.0' }), GAUGES, NOW);
    expect(westham.water_temp_f).toBe(50);
    expect(westham.payload.readings.filter((r) => r.param === '00010'))
      .toEqual([{ site: '02037500', param: '00010', value: 10, at: AT }]);
    expect(locks.water_temp_f).toBe(54.5);
  });

  it('keeps a null value as a null reading so the gap is visible', () => {
    const [, locks] = buildUsgsSnapshotRows(response({ tidal: null }), GAUGES, NOW);
    expect(locks.gage_ft).toBeNull();
    expect(locks.payload.readings[0]).toEqual({ site: '02037705', param: '62620', value: null, at: AT });
  });

  it('a Westham reading older than 3 h is NOT stored as the current level (provenance kept)', () => {
    const old = '2026-11-05T10:00:00+00:00'; // 4.5 h before NOW
    const [westham] = buildUsgsSnapshotRows(response({ westhamTime: old }), GAUGES, NOW);
    expect(westham.gage_ft).toBeNull();
    expect(westham.discharge_cfs).toBeNull();
    expect(westham.payload.readings[0]).toEqual({ site: '02037500', param: '00065', value: 3.2, at: old });
  });

  it('prefers the instantaneous statistic and the newest time when a site has two series', () => {
    const r = response();
    r.features.push(feature('02037500', '00065', '9.99', { statistic: '00003', time: '2026-11-05T14:29:00+00:00' }));
    r.features.push(feature('02037500', '00065', '3.10', { time: '2026-11-05T13:00:00+00:00' }));
    const [westham] = buildUsgsSnapshotRows(r, GAUGES, NOW);
    expect(westham.gage_ft).toBe(3.2);
  });

  it('writes an empty-readings row for a gauge USGS returned nothing for', () => {
    const rows = buildUsgsSnapshotRows(
      { type: 'FeatureCollection', features: [] },
      [...GAUGES, { id: 'loc-none', usgs_station_id: null }],
      NOW,
    );
    expect(rows.map((r) => r.location_id)).toEqual(['loc-westham', 'loc-locks']);
    expect(rows[0]).toMatchObject({ gage_ft: null, discharge_cfs: null, water_temp_f: null });
    expect(rows[0].payload).toEqual({ format: 'usgs-latest-v2', site: '02037500', readings: [] });
  });
});

// ─── runUsgsIngestion: what actually reaches the insert ───────────────────────

describe('runUsgsIngestion', () => {
  let inserted: unknown[] | null;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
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
    fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(response()), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('calls the Water Data API (not WaterServices) and inserts the slim payload', async () => {
    const result = await runUsgsIngestion();
    expect(result).toEqual({ ok: true, rowsWritten: 2 });
    const [url] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous');
    expect(String(url)).toContain('USGS-02035000'); // temp proxy requested alongside
    expect(inserted).toHaveLength(2);
    for (const row of inserted as { payload: unknown }[]) {
      expect(row.payload).toMatchObject({ format: 'usgs-latest-v2' });
    }
  });

  it('sends X-Api-Key only when USGS_API_KEY is set', async () => {
    await runUsgsIngestion();
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).not.toHaveProperty('X-Api-Key');

    vi.stubEnv('USGS_API_KEY', 'test-key');
    await runUsgsIngestion();
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toMatchObject({ 'X-Api-Key': 'test-key' });
  });

  it('reports an HTTP failure without writing rows', async () => {
    fetchMock.mockResolvedValueOnce(new Response('busy', { status: 429 }));
    const result = await runUsgsIngestion();
    expect(result).toMatchObject({ ok: false, error: 'USGS Water Data API HTTP 429' });
    expect(inserted).toBeNull();
  });
});
