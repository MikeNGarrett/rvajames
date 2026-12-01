# USGS Water Data API migration + graceful missing data

Started 2026-11-30.

## Why now

USGS is retiring the legacy WaterServices API (`waterservices.usgs.gov`):

- **February 1, 2027:** requests are deliberately slowed (delay rising to 60 s per request).
- **~February 15–17, 2027:** requests are redirected to a notice page for ~48 h.
- **February 22, 2027:** WaterServices is decommissioned.
- USGS's own guidance was to migrate before November 16, 2026.

Sources: [USGS degradation notice](https://waterdata.usgs.gov/blog/wdfn-waterservices-degradation),
[dataRetrieval issue #934](https://github.com/DOI-USGS/dataRetrieval/issues/934),
[migration guide](https://api.waterdata.usgs.gov/docs/ogcapi/migration).

This app calls two legacy endpoints, both of which go away:

| Today | Used for | Replacement |
|---|---|---|
| `nwis/iv` (every 15 min) | Westham gage height + discharge, City Locks elevation, Cartersville water temp | `ogcapi/v1/collections/latest-continuous/items` |
| `nwis/stat` (daily) | Day-of-year discharge percentiles ("normal for this date") | `statistics/v0/observationNormals` (BETA) |

## Verified against the live API (2026-11-30)

- `latest-continuous` accepts comma-separated `monitoring_location_id`
  (`USGS-02037500,USGS-02037705,USGS-02035000`) and `parameter_code` in one GET.
  GeoJSON FeatureCollection; one feature per time series; `value` is a
  **string** ("6.19"), `time` is UTC ISO, `unit_of_measure` ("ft", "ft^3/s",
  "degC"), `statistic_id` "00011" = instantaneous. Missing data is `null`.
- Values match what the legacy ingest stored at the same time (Westham 6.19 ft,
  9,000 cfs; Cartersville 10.2 °C). City Locks 62620 is ~1 h fresher.
- Westham has no water-temperature series in `latest-continuous` — the
  Cartersville proxy (02035000) stays.
- `observationNormals?monitoring_location_id=USGS-02037500&parameter_code=00060&normal_type=DOY&computation_type=percentile`
  returns one feature with 366 day-of-year entries (`time_of_year` "MM-DD",
  including "02-29"), `percentiles` ["5","10","25","50","75","90","95"] paired
  with string `values`, and `sample_count`. Values track the legacy table
  closely (two more years of record: n=91 vs 89).
- API keys are optional (`X-Api-Key` header or `api_key` param, from
  api.data.gov). Keyless use is meant for "a few queries per hour"; the 15-min
  cron is 96/day from shared Cloudflare egress IPs, so a key is recommended.
  The ingest sends `X-Api-Key` when `USGS_API_KEY` is set and works without it.

## Decisions (owner, 2026-11-30)

- **River level unavailable** (Westham not reporting, or its reading older than
  3 h): in-water activities — swimming, wading, tubing, snorkeling, paddling,
  rock-hopping — are **caution**: "River level unavailable — check the current
  before getting in." Nothing may substitute 0 ft or a "normal" 3 ft.
- **Overflow data unavailable** (failed read, or an upstream overflow monitor
  that didn't report in the latest check): replace "No overflows upstream" with
  "Overflow status unavailable" and cap swimming/wading at **caution** there.

## Sub-goals

1. **Live readings → `latest-continuous`** (`lib/ingest/usgs.ts`): parse
   GeoJSON, string values → numbers, prefer statistic 00011 and the newest
   time per site+parameter, optional API key, readings older than the freshness
   window stored as provenance but not as typed values.
2. **Percentiles → `observationNormals`** (`lib/ingest/usgs-percentiles.ts`):
   same `usgs_percentiles` rows (p10–p90, record_count); a failure keeps the
   rows already stored.
3. **River level unavailable**: no `?? 0` / `?? 3.0` substitutes; readers treat
   a latest snapshot older than the window as unavailable; verdicts, cards,
   swim tile, river panel ("River level unavailable" band), metro AI and rapids
   class all handle null.
4. **Overflow status unavailable**: the upstream query reports a failed read
   and upstream outfalls that are unknown or missed the last check; the CSO
   ingest stops stamping unreported outfalls as freshly observed and records a
   partial run; the status page shows partial runs as degraded.

## Status (2026-12-01)

| Sub-goal | Commit | Verification |
|---|---|---|
| 1. Live readings → `latest-continuous` | `080c572` | Unit tests on the verified response shape; one-off run against the live API matched the legacy ingest (Westham 6.19 ft, 9,000 cfs; Cartersville 10.2 °C). |
| 2. Percentiles → `observationNormals` | `080c572` | Parser + pagination tests; live run returned 366 day-of-year rows tracking the legacy table. `dayOfYear` fixed to UTC (366 unique days under `TZ=America/New_York`). |
| 3. River level unavailable | `4392a8f` | Tests: unavailable band, in-water cautions, swim tile "Wade only", card "Level unavailable", metro prompt and rapids class. |
| 4. Overflow status unavailable | `245c1fe` | Tests: freshness window, failed reads, upstream-only scoping, card/chips/row copy, AI prompt + cache keys, ingest stamping and partial-run text. |

Gate at `245c1fe`: `tsc --noEmit` clean; vitest 59 files / 1,139 tests
pass; eslint clean outside `.claude/worktrees/` (stale worktree copies
that `pnpm lint` also scans).

**Notes for later**

- Freshness is now part of correctness for CSO: if EmNet ever drops a
  mainstem outfall permanently, every location downstream of it will read
  "Overflow status unavailable" until the row is retired from
  `cso_outfalls` (an owner data change). `/status` shows the partial-run
  text that names it.
- On deploy, all 24 mainstem outfalls were reporting (prod, 2026-12-01
  06:00 UTC run), so nothing changes on the live site until a scrape
  actually misses.

## Handoff (owner)

- Sign up for a free key at https://api.waterdata.usgs.gov/signup/ and add it
  to the Worker as the secret `USGS_API_KEY`. Not required for the code to work.
- One deploy at the end of the round. No migrations, no new cron triggers.
