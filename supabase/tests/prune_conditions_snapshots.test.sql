-- pgTAP: retention selection rule of prune_conditions_snapshots() (migration 0023).
-- Run against the local stack: `supabase test db`. Everything happens inside one
-- transaction that is rolled back, and the fixture rows use test-only source
-- names, so a prod-mirrored local database is left exactly as it was.

begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into public.locations (id, slug, name, lat, lng, kind) values
  ('00000000-0000-4000-8000-00000000000a', 'pgtap-gauge-a', 'pgTAP gauge A', 37.5, -77.5, 'gauge'),
  ('00000000-0000-4000-8000-00000000000b', 'pgtap-gauge-b', 'pgTAP gauge B', 37.5, -77.5, 'gauge');

-- gage_ft doubles as a label: the row's age in days.
insert into public.conditions_snapshots (location_id, source, fetched_at, gage_ft) values
  ('00000000-0000-4000-8000-00000000000a', 'pgtap', now() - interval '40 days', 40),
  ('00000000-0000-4000-8000-00000000000a', 'pgtap', now() - interval '35 days', 35),
  ('00000000-0000-4000-8000-00000000000a', 'pgtap', now() - interval '31 days', 31),
  ('00000000-0000-4000-8000-00000000000a', 'pgtap', now() - interval '10 days', 10),
  ('00000000-0000-4000-8000-00000000000a', 'pgtap', now() - interval '1 day',    1),
  -- gauge B's ingest "stalled" 40 days ago: its newest row is past the window
  ('00000000-0000-4000-8000-00000000000b', 'pgtap', now() - interval '45 days', 45),
  ('00000000-0000-4000-8000-00000000000b', 'pgtap', now() - interval '40 days', 40.5),
  -- another source on the same location, also old
  ('00000000-0000-4000-8000-00000000000a', 'pgtap-other', now() - interval '50 days', 50),
  ('00000000-0000-4000-8000-00000000000a', 'pgtap-other', now() - interval '49 days', 49);

select is(
  public.prune_conditions_snapshots('pgtap', now() - interval '30 days', 2),
  2,
  'stops at p_max_rows'
);

select is(
  (select count(*) from public.conditions_snapshots where source = 'pgtap' and gage_ft in (45, 40)),
  0::bigint,
  'deletes oldest first (B 45 d, A 40 d)'
);

select is(
  public.prune_conditions_snapshots('pgtap', now() - interval '30 days'),
  2,
  'next call takes the rest of the backlog (A 35 d, A 31 d)'
);

select results_eq(
  $$ select gage_ft from public.conditions_snapshots where source = 'pgtap' order by fetched_at $$,
  array[40.5, 10, 1]::numeric[],
  'keeps rows inside the window, and a stalled location''s newest row even past it'
);

select is(
  public.prune_conditions_snapshots('pgtap', now() - interval '30 days'),
  0,
  'is idempotent once the backlog is gone'
);

select is(
  (select count(*) from public.conditions_snapshots where source = 'pgtap-other'),
  2::bigint,
  'never touches another source'
);

select throws_like(
  $$ select public.prune_conditions_snapshots('pgtap', now() - interval '1 day') $$,
  '%4-day floor%',
  'refuses a cutoff inside the 4-day floor (72 h sparkline)'
);

select ok(
  has_function_privilege('service_role', 'public.prune_conditions_snapshots(text, timestamptz, integer)', 'execute'),
  'service_role can execute'
);

select ok(
  not has_function_privilege('anon', 'public.prune_conditions_snapshots(text, timestamptz, integer)', 'execute'),
  'anon cannot execute'
);

select ok(
  not has_function_privilege('authenticated', 'public.prune_conditions_snapshots(text, timestamptz, integer)', 'execute'),
  'authenticated cannot execute'
);

select * from finish();
rollback;
