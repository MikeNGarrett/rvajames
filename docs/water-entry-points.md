# Water entry points — where people actually get in the river

Ground-truth coordinates for the common swimming / wading entry points,
supplied by the project owner from local knowledge on 2026-11-04.

**Why this exists:** the upstream-CSO model needs to know where people enter
the water, not where a location's map pin happens to sit. v1 (`lib/safety/upstream-cso.ts`)
calls an outfall "upstream" when its longitude is smaller than the location's.
The James bends through the fall line, so longitude misorders some pairs
(CSO 20 vs Texas Beach). The planned rework measures distance *along the
river* (linear referencing on a clean river centerline), and a point that
isn't on the water projects onto the wrong stretch of river. See
`docs/cso-emnet-plan.md` ("Upstream determination v1").

These are **reference data only** — nothing reads this file yet, and the
stored `locations.lat/lng` values have not been changed (that's a production
data change for the rework, applied by the owner).

## Entry points

| Location slug | Entry point | Lat | Lng | Water activities |
|---|---|---|---|---|
| `pony-pasture` | Dock | 37.551561 | -77.520562 | swim, wade, snorkeling, tubing |
| `pony-pasture` | Rocks | 37.551202 | -77.518103 | swim, wade, snorkeling, tubing |
| `pony-pasture` | Trail end | 37.547724 | -77.509845 | swim, wade, snorkeling, tubing |
| `belle-isle` | Mermaid Rock | 37.527760 | -77.457532 | swim, wade |
| `belle-isle` | Hollywood Rapids | 37.529981 | -77.454422 | swim, wade |
| `belle-isle` | North Point Beach | 37.531522 | -77.447763 | swim, wade |
| `reedy-creek` | Reedy Creek Dock | 37.524339 | -77.469646 | (none listed in the app yet — bird watching, hiking) |
| `tredegar-boat-ramp` | Tredegar boat ramp | 37.534438 | -77.445573 | kayak (rapids) |

Multiple points per location define the **stretch** people use. For the
upstream test, an outfall affects a location when it is upstream of the
stretch's *downstream* end — any part of the stretch can be in the plume.

- Pony Pasture: dock → trail end spans ~1.0 km of river.
- Belle Isle: Mermaid Rock → North Point Beach spans ~1.0 km.

## Cross-checks (2026-11-04)

Distances are great-circle, from each entry point to the location's stored
pin (`locations.lat/lng` in prod) and to the nearest James River Watch
bacteria station (`lib/data/station-mapping.ts`).

| Entry point | To stored pin | Nearest JRA station |
|---|---|---|
| Pony Pasture, Dock | 1,315 m | J23 Pony Pasture — **15 m** |
| Pony Pasture, Rocks | 1,355 m | J23 — 207 m |
| Pony Pasture, trail end | 1,554 m | J23 — 1,025 m |
| Belle Isle, Mermaid Rock | 397 m | J21 Reedy Creek — 1,128 m |
| Belle Isle, Hollywood Rapids | 662 m | J20 Rope Swing at Tredegar — 935 m |
| Belle Isle, North Point Beach | 1,272 m | J20 — 382 m |
| Reedy Creek Dock | 165 m (stored `reedy-creek` pin) | J21 Reedy Creek — **8 m** |
| Tredegar boat ramp | **33 m** | J20 — **16 m** |

What this shows:

- **The stored Pony Pasture pin is wrong** — 1.3 km from the dock, which also
  sits 15 m from JRA's own Pony Pasture station. This is why Pony Pasture
  projected ~1.4 km off the river centerline in the first river-distance
  trial. Fix the pin (or use these entry points) before trusting any
  river-distance result for it.
- **Belle Isle's pin is a single point for a ~1 km stretch.** It's 0.4–1.3 km
  from the entry points; the rework should use the stretch, not the pin.
- **Tredegar boat ramp and Reedy Creek** agree with stored data and the JRA
  stations — good anchors for validating a centerline.

## Still missing

Water-contact locations with no ground-truth entry point yet:

- `texas-beach` (swim, wade). Open question from the first river-distance
  trial: the stored pin is at -77.4992, but EmNet and EPA place CSO 18/19 near
  -77.475 (the Reedy Creek area). Which is right decides whether CSO 19 is
  upstream of Texas Beach.
- `huguenot-flatwater` (swim, kayak-flatwater).
- `tredegar-rope-swing` (swim).
- `chapel-island` (kayak-flatwater).
- `north-bank-trail` — trail with rock-hopping; its extent along the river
  (start/end) was also asked for.

`pump-house` no longer needs one: the app lists hiking only there, so the
CSO swim gate doesn't apply.
