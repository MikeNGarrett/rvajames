# Water entry points and location reference points

Ground-truth coordinates supplied by the project owner from local knowledge
(2026-11-04 and 2026-11-05).

**Why this exists:** the upstream-CSO model needs to know where people enter
the water, not where a location's map pin happens to sit. v1
(`lib/safety/upstream-cso.ts`) calls an outfall "upstream" when its
longitude is smaller than the location's stored `lng`. The James bends
through the fall line, so longitude misorders some pairs, and a pin that
isn't where people are puts the cut-off in the wrong place. The planned
rework measures distance *along the river* (linear referencing on a clean
river centerline). See `docs/cso-emnet-plan.md` ("Upstream determination v1").

These are **reference data only** — nothing reads this file yet, and the
stored `locations.lat/lng` values have not been changed. Changing them is a
production data change (a migration the owner applies).

## Water entry points

Where people get into the water. Several points for one location define the
**stretch** people use; for the upstream test an outfall affects a location
when it's upstream of the stretch's *downstream* end.

| Location slug | Entry point | Lat | Lng | Water activities in the app |
|---|---|---|---|---|
| `pony-pasture` | Dock | 37.551561 | -77.520562 | swim, wade, snorkeling, tubing |
| `pony-pasture` | Rocks | 37.551202 | -77.518103 | swim, wade, snorkeling, tubing |
| `pony-pasture` | Trail end | 37.547724 | -77.509845 | swim, wade, snorkeling, tubing |
| `texas-beach` | Texas Beach | 37.529207 | -77.469137 | swim, wade |
| `reedy-creek` | Reedy Creek Dock | 37.524339 | -77.469646 | none yet (bird watching, hiking) |
| `belle-isle` | Mermaid Rock | 37.527760 | -77.457532 | swim, wade |
| `belle-isle` | Hollywood Rapids | 37.529981 | -77.454422 | swim, wade |
| `belle-isle` | North Point Beach | 37.531522 | -77.447763 | swim, wade |
| `tredegar-boat-ramp` | Tredegar boat ramp | 37.534438 | -77.445573 | kayak (rapids) |
| `tredegar-rope-swing` | Rope swing (at the boat ramp) | 37.534438 | -77.445573 | swim |
| `huguenot-flatwater` | Boat ramp | 37.560467 | -77.545730 | swim, kayak (flatwater) |
| `chapel-island` | Chapel Island | 37.525487 | -77.421744 | kayak (flatwater) |
| `ancarrows-landing` | Ancarrow's boat ramp | 37.519854 | -77.418822 | none (fishing) |

Stretches: Pony Pasture dock → trail end ≈ 1.0 km; Belle Isle Mermaid Rock →
North Point Beach ≈ 1.0 km.

## Trail and location reference points

Not water entry points: where a trail or land location actually is, for
pins, maps and station mapping.

| Location slug | Point | Lat | Lng | Notes |
|---|---|---|---|---|
| `north-bank-trail` | West end | 37.535044 | -77.482829 | Trail extent ≈ 3.0 km |
| `north-bank-trail` | East end | 37.534904 | -77.448569 | |
| `buttermilk-trail` | Nickel Bridge | 37.530631 | -77.484809 | |
| `reedy-creek` | Reedy Creek Trail | 37.524397 | -77.465297 | |
| `pump-house` | Pump House skate park | 37.537064 | -77.489668 | |
| — | Archer's Island | 37.527545 | -77.479627 | Not a location in the app |

## Cross-checks

Great-circle distances from each point to the location's stored pin
(`locations.lat/lng` in prod, 2026-11-05) and to the nearest James River
Watch bacteria station (`lib/data/station-mapping.ts`).

| Point | To stored pin | Nearest JRA station |
|---|---|---|
| Pony Pasture, Dock | 1,315 m | J23 Pony Pasture — **15 m** |
| Pony Pasture, Rocks | 1,355 m | J23 — 207 m |
| Pony Pasture, trail end | 1,554 m | J23 — 1,025 m |
| Texas Beach | **2,686 m** | J21 Reedy Creek — 536 m (J22 — 638 m) |
| Reedy Creek Dock | 165 m | J21 Reedy Creek — **8 m** |
| Reedy Creek Trail | 509 m | J21 — 379 m |
| Belle Isle, Mermaid Rock | 397 m | J21 — 1,128 m |
| Belle Isle, Hollywood Rapids | 662 m | J20 Rope Swing at Tredegar — 935 m |
| Belle Isle, North Point Beach | 1,272 m | J20 — 382 m |
| Tredegar boat ramp | **33 m** | J20 — **16 m** |
| Tredegar rope swing (= boat ramp) | 491 m (stored `tredegar-rope-swing` pin, east) | J20 — **16 m** |
| Huguenot Flatwater boat ramp | 420 m | J24 Huguenot Flatwater — **7 m** |
| Chapel Island | 206 m | J41 Chapel Island — **8 m** |
| Ancarrow's boat ramp | 353 m | J08 Rocketts Landing — 241 m |
| North Bank Trail, West | 1,124 m | J22 — 1,112 m |
| North Bank Trail, East | 1,915 m | J20 — 285 m |
| Buttermilk Trail, Nickel Bridge | 410 m | J22 — 909 m |
| Pump House skate park | **3,806 m** | J22 — 1,679 m |
| Archer's Island | — | J22 — 356 m |

## Findings

- **Texas Beach's stored pin is 2.7 km west of the beach** (−77.4992 vs
  −77.4691). Under v1 that matters *today*: no outfall is west of the stored
  pin, so Texas Beach gets **no** upstream-overflow warnings. At the real
  location, five mainstem outfalls are upstream by v1's own rule — CSO 20,
  33, 19, 18 and 17 — so an overflow at any of them should put Texas Beach
  swimming on hold for 72 h and currently doesn't. This also resolves the
  open question from the first river-distance trial: Texas Beach is by
  Reedy Creek, and CSO 18/19 are upstream of it.
- **Pony Pasture's stored pin is 1.3 km from the dock**, which sits 15 m
  from JRA's own Pony Pasture station — the cause of its ~1.4 km off-river
  projection in the river-distance trial. No v1 effect: no outfalls lie
  between the two longitudes.
- **Belle Isle is a ~1 km stretch, not a point.** Using its downstream end
  (North Point Beach), CSO 16, 15 and 11 become upstream in addition to the
  five the stored pin already counts. Whether those three really reach the
  swimming rocks is exactly the question the river-distance rework answers.
- **Pump House's stored pin is 3.8 km off.** It's hiking-only, so the swim
  gate doesn't apply, but its water-quality panel uses J26 Robious Landing
  (~10 mi upstream) because the station was chosen from the wrong pin; J22
  is the nearest station to the real location.
- **Anchors that agree:** Tredegar boat ramp (33 m), Reedy Creek dock and
  Chapel Island (8 m from their JRA stations). Good control points for
  validating a river centerline.

- **The rope swing's stored pin was ~490 m east of the swing**, which is at
  the Tredegar boat ramp. Under v1 that counted CSO 10 and CSO 9 — both
  downstream of the swing — as upstream.

## Corrections (migration 0022)

Migration `supabase/migrations/0022_water_entry_point_pins.sql` (applied to
production by the owner in Supabase Studio) moves the
stored pins for `texas-beach`, `tredegar-rope-swing`, `pony-pasture` (to the
dock), `pump-house` (skate park) and `huguenot-flatwater` (boat ramp) to the
points above. `lib/data/station-mapping.ts` moves Pump House's bacteria
station from J26 Robious Landing to J22. Belle Isle is left alone until the
river-distance rework decides how a stretch counts.

Every water-contact location now has a ground-truth entry point.
`pump-house` doesn't need one: the app lists hiking only there, so the
overflow swim hold doesn't apply.
