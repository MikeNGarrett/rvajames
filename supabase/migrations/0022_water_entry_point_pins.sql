-- Correct location pins to ground-truth points from the project owner
-- (2026-11-04 / 05). Full cross-checks: docs/water-entry-points.md.
--
-- Why it matters beyond the map: the live upstream-CSO model
-- (lib/safety/upstream-cso.ts, v1) treats an outfall as upstream of a
-- location when outfall.lng < locations.lng. A pin in the wrong place moves
-- that cut-off:
--
--   - texas-beach: the stored pin was 2.7 km WEST of the beach. No outfall
--     lies west of it, so Texas Beach never got an "overflow upstream — no
--     swimming" hold. At the real beach, CSO 20, 33, 19, 18 and 17 are
--     upstream.
--   - tredegar-rope-swing: the stored pin was ~490 m EAST of the swing
--     (which is at the Tredegar boat ramp), so CSO 10 and CSO 9 — downstream
--     of the swing — were counted as upstream.
--
-- The other three are pin accuracy (no change to which outfalls count as
-- upstream under v1):
--
--   - pony-pasture: 1.3 km off; moved to the dock, 15 m from JRA's own
--     Pony Pasture station (J23).
--   - pump-house: 3.8 km off; moved to the Pump House skate park.
--   - huguenot-flatwater: ~420 m off; moved to the boat ramp, 7 m from
--     JRA's Huguenot Flatwater station (J24).
--
-- Belle Isle is deliberately NOT moved: it's a ~1 km stretch (Mermaid Rock
-- → North Point Beach), and choosing how a stretch counts is part of the
-- river-distance rework, not a pin fix.
--
-- Earlier migrations are not modified (migrations are immutable).

BEGIN;

-- Texas Beach — the beach itself, on the north bank by Reedy Creek.
UPDATE public.locations
   SET lat = 37.529207, lng = -77.469137
 WHERE slug = 'texas-beach';

-- Tredegar rope swing — at the Tredegar boat ramp.
UPDATE public.locations
   SET lat = 37.534438, lng = -77.445573
 WHERE slug = 'tredegar-rope-swing';

-- Pony Pasture — the dock (main water entry).
UPDATE public.locations
   SET lat = 37.551561, lng = -77.520562
 WHERE slug = 'pony-pasture';

-- Pump House — the Pump House skate park.
UPDATE public.locations
   SET lat = 37.537064, lng = -77.489668
 WHERE slug = 'pump-house';

-- Huguenot Flatwater — the boat ramp.
UPDATE public.locations
   SET lat = 37.560467, lng = -77.545730
 WHERE slug = 'huguenot-flatwater';

COMMIT;
