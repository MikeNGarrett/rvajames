# Cold-season safety model: fall → winter

## Context

The rules engine was tuned for summer: heat, thunderstorms, CSOs, gage. It has no cold-season
model. On 2026-11-03 (Westham water **60.3°F**, air **56°F**) the live site said "Solid day for
the river — comfortable conditions for families," swimming **safe** ("wetsuits recommended for
kids staying in 30+ min"), kayaking **safe** ("beginner-friendly"). 60°F is the edge of the
maximum-cold-shock band.

From here to spring the hazards shift. In the water it is cold shock, then hypothermia. Near the
water it is icy rocks and trails, a fall into frigid water, wind chill, and snow or ice storms. On
the worst days the guidance has to become "stay away from the river area," not just "stay out of
the water."

The goal is a deterministic cold model, tunable in `thresholds.json`, with these properties:
- it is age-aware for water contact;
- it escalates to stay-away on ice and storm days;
- winter alerts never get storm or lightning copy, the same class of bug as the heat fix in `5474b3a`;
- the AI cannot contradict any of it.

**Also in scope: the bacteria-testing off-season.** James River Watch samples only Memorial Day →
Labor Day (2026: May 25 – Sep 7). The site has no real notion of that season:
- location pages show last season's final reading as if current (Pipeline Trail: "Exceeds VDH limit — 2,419.6" from Sep 11);
- everywhere else the reading silently vanishes;
- untested warm water reads swim **safe**;
- the AI is fed 53-day-old numbers.

## Sources

- National Center for Cold Water Safety, [water temperature guide](https://www.coldwatersafety.org/water-temperature-safety-guide):
  - below 70°F, treat with caution;
  - **60–70°F is dangerous** (breath control degrades);
  - **50–60°F is "immediately life-threatening"** (maximum cold shock);
  - below 50°F is the same;
  - below 45°F is painful.
- For immersion, only water temperature matters. The Center rejects the "120 rule" ([air vs water](https://www.coldwatersafety.org/air-water-temperature)).
- Children cool faster in water ([GSSI SSE #51](https://gssiweb.org/en-ca/Article/sse-51-children's-responses-to-exercise-in-cold-climates-health-implications)).
- JRPS ([river safety](https://jamesriverpark.org/take-me-to-the-river-safely/)): the James never fully freezes, breaking through ice traps you, and hypothermia sets in within minutes.
- NWS (Oct 2024) renamed its cold alerts:
  - Wind Chill Advisory → **Cold Weather Advisory**
  - Wind Chill Watch/Warning → **Extreme Cold Watch/Warning**
  - Hard Freeze → Freeze Watch/Warning

## What's wrong today (verified in code + prod)

1. **Four disagreeing cold thresholds.**
   - Location cards (`waterTempStatus`, rules.ts ~80): <50 is danger and <60 is caution, applied to *every* location, so paved walks go red with a "no swimming" reason.
   - Swim chip (~164): <60 gives caution only, never deny.
   - Swim tile (`swimToday` ~751): a hardcoded 60/70.
   - The AI prompt calls 60–75°F "Comfortable" and 50–59°F "wetsuit recommended."
2. **Age never touches temperature.**
3. **Stub verdicts.** wade, tubing, snorkeling, fishing, rock-climbing, and bird-watching always return `safe`.
4. **Cold can't move the headline.** Temperature penalties cap at −45, so 45°F water with 35°F air reads "Fair day to be out." A test asserts that 40°F water scores `good`.
5. **Alerts are mis-tiered.**
   - Freeze and Winter Storm Warning/Watch are CAP *Severe*, so they land in the storm gate ("seek shelter," every chip denied, AI told "lightning").
   - Winter Weather, Cold Weather, and Heat Advisory are *Moderate*, so they're ignored. Prod shows **Heat Advisory ×21 this summer, all missed by the heat tier.**
   - Card step 3 reads raw severity, so a Severe Thunderstorm *Watch* turns cards red while the chips say caution.
6. **Status/copy can disagree by construction.**
   - Homepage chips are AI output rendered verbatim.
   - Detail-page activity statuses are AI-decided; it gets only slugs.
   - The stale-cache fallback serves the newest row with no date or conditions check, so a summer narrative can appear in November.
   - Card step 6 raises the status without changing the reason ("Use caution — Gage 3.1 ft normal range").
   - The cache hash rounds water to 2°F, so 59.4°F and 60.3°F share a key.
7. **Wrong forecast point and weak weather inputs.**
   - NWS hourly comes from grid `AKQ/36,78` (Short Pump, ~14 mi west); the river grid is `AKQ/45,76`.
   - Wind chill is skipped when humidity is null.
   - Missing air temperature defaults to 75°F.
   - FeelsLikeTile shows "Heat stress: Normal" at any cold.
   - The outlook turns "Freezing Rain" into "Rain likely" and "Snow Likely" into "Chance of precipitation."
   - Forecast days null the water temp, so chips read *safe* on Nov 4–6 regardless.
8. **Two definitions of "swim location."** The `swimming` tag disagrees with real activities:
   - Pump House is tagged but has only hike;
   - Huguenot Flatwater and the rope swing have `swim` but no tag.
9. **Bacteria season is defined five ways and enforced nowhere.**
   - The prompt says May–Sept, June–Sept, and June–Aug; `WaterQualityPanel` says Oct–May (by server UTC month); the copy says Memorial Day–Labor Day.
   - The panel's off-season box still renders the old value, the "Exceeds/Within VDH limit" badge, and the gauge.
   - The homepage card and the Richmond "Quality" strip drop the reading after 14 days with no "not tested" state (`WaterQualityIcon` has only safe/caution).
   - Missing data is neutral, so warm water off-season reads swim safe.
   - The AI gets raw stale values and must infer the season.
   - Station mapping (`lib/data/station-mapping.ts`): J41 *is* Chapel Island and J24 *is* Huguenot Flatwater, yet neither location maps to its own station.
   - In season, the homepage applies every water-quality advisory to every card, so one bad station turns all cards red.

## Decisions

**From you:**
- **Cool water, 60–69°F:** no swimming under 14; wading OK (caution under 6); teens and adults get caution.
- **"Stay away from the river area":** only on ice, snow/sleet/freezing rain, winter-storm/ice-storm/extreme-cold alerts, or dangerous wind chill. Dry cold days keep trails open with layers and "stay off rocks at the water's edge."
- **Untested water caps swim and wade at caution** off-season: "No bacteria testing until Memorial Day — skip swimming for 3 days after rain or sewer overflows."
- **Last season's reading is hidden** on location pages: an off-season card with dates only, and no value, badge, or gauge.

**My calls (each is one config cell, easy to change):**
- Tubing in cool water is denied for everyone, because it means sustained immersion.
- Frigid-water kayaking is caution only for adults-only (`none`): "drysuit + cold-water skills, never alone." It is denied for every bucket with kids or teens.
- Fishing gets caution for ages 0–5 in cold water.
- User-facing band labels: 60–69 is "cold (cold-shock risk)," 50–59 is "very cold," <50 is "dangerously cold." "Cool" sounds pleasant.

## Design

**Architecture**
- **One alert classifier.** `classifyNwsAlert(headline)` returns `{family: storm|flood|heat|winter|cold|other, level: warning|watch|advisory}`. It works from the event name and ignores CAP severity. Every raw-alert reader uses it: card step 3, `AdvisoriesBanner`, the happiness `maxSeverity`, and model escalation.
- **Two gates, bundled.** `severeWeatherStatus` (storm, flood, heat) and a new `coldExposureStatus` (winter/cold alerts plus water band now, day summary in Phase 2) travel together as `WeatherGates {severe, cold}`. That way no consumer can see one gate without the other.
- **One composition helper.** `combineVerdicts([...contributions])` takes the worst status and picks the reason and label from the highest-ranked contributor at that status. Ranking:
  1. closure
  2. storm/flood warning
  3. winter stay-home
  4. flood stage / gage deny
  5. CSO / water quality
  6. cold water
  7. ice / cold air
  8. untested water (off-season) — *revised during P1 verification, see below*
  9. storm/winter watch
  10. heat
  11. gage caution

  It is used by the chips, the non-riverwide verdicts, the card, and the swim tile. The `else-if` chains become worst-of.
- **Water contact comes from `location_activities`, not tags.** Immersion means swim, wade, tubing, snorkeling, or kayak-*. Water's edge means rock-hop, fishing, or beach-access. Card step 4 (CSO) switches too:
  - Pump House drops a false "no swimming";
  - Huguenot Flatwater and the rope swing gain CSO protection.
- **Cards stay age-independent; age lives in the chips.** Cold water caps the card at **caution**, and only where there are immersion activities. Red is reserved for hazards to being there at all: flood, storm, winter stay-home.

**Ladder 1: water band × age**

Bands: warm ≥70, cool 60–69.9, cold 50–59.9, frigid <50.

| Activity | cool 60–69 | cold 50–59 | frigid <50 |
|---|---|---|---|
| swim · snorkeling | ≤13 deny · 14+/adults caution | deny all | deny all |
| tubing | deny all | deny all | deny all |
| wade | 0–5 caution · 6+ safe (note) | ≤9 deny · 10+ caution | deny all |
| kayak (rapids + flatwater) | caution ("dress for immersion") | ≤13 deny · 14+ caution (wetsuit/drysuit) | deny; adults-only caution (drysuit) |
| rock-hop | — | caution | deny |
| fishing | — | 0–5 caution | caution ("stay back from the edge") |

- Warm water keeps the existing rules.
- The matrix lives in `thresholds.json` `coldSeason` and is validated by zod at load (cells are `{status, noteKey}`, with copy kept in code).
- Tests check exhaustiveness and monotonicity: colder or younger is never less strict.
- The same JSON renders the AI prompt's table.
- **Null water temperature:**
  1. use the last reading within 72h as a proxy;
  2. otherwise fall back to a month default: Dec–Mar frigid, Nov/Apr cold, Oct/May cool.
- **Forecast days** carry the latest observed band forward through a shared `buildVerdictContext(mode, date)`, used by `today.ts`, `metro-summary.ts`, and `location.ts`.
- **The swim tile is derived from these verdicts:**
  - Recommended if swimming is safe;
  - Wade only if swimming is not safe but wading is OK;
  - Avoid otherwise.

**Ladder 2: near-river exposure** (Phase 2 data; the tiers are defined now)

| Tier | Trigger (tunable) | Effect |
|---|---|---|
| chilly | daylight feels-like ≤45°F | notes only |
| frost | overnight low ≤32°F that thaws by day; Freeze/Frost alerts | rock-hop deny; hike, bridge, and climbing caution ("slick until rocks warm"); amber banner |
| **icy → stay away** | daylight stays ≤32°F; snow, sleet, or freezing rain; Winter Weather, Cold Weather, or Freezing Fog Advisory; daylight feels-like ≤20°F | river-edge and unpaved-trail cards **danger** ("stay away from the river area"); paved walks caution |
| **severe → stay home** | Winter Storm, Ice Storm, Blizzard, Extreme Cold, or Snow Squall Warning; feels-like ≤10°F | every card danger, every activity deny, red banner, "stay home" headline |

- Location exposure is derived from activities: any immersion or water's-edge activity makes it river-edge, otherwise it's a trail.
- A short `pavedLocations` list in `thresholds.json` covers Canal Walk, Floodwall Walk, and the Capital Trail.
- **Winter watches are banner-only.** The forecast data for each day drives the statuses.

**Bacteria testing season**

- One pure `samplingSeason(date)` (new `lib/safety/water-quality-season.ts`): Memorial Day = last Monday of May, Labor Day = first Monday of September, computed per year in America/New_York. Returns in/out of season, current season bounds, next start.
- One `waterQualityState(reading, date)` used by every surface: **fresh** (sample ≤7 d) · **recent** (8–14 d) — shown in or out of season, so late-trailing samples (J41 on Sep 11) still count · **stale-in-season** (amber "no recent sample") · **off-season** (neutral). Replaces the 14-day checks in `today.ts`, `richmond-conditions.ts`, `derive-water-quality-advisories.ts`, and the panel's month check.
- **Verdicts:** off-season contributes an `untested` contribution to `combineVerdicts` that caps swim, wade, tubing, snorkeling at caution. In cold months the cold-water deny wins.
  - *Revised 2026-11-03 (P1 verification):* originally ranked with CSO/water quality. The scenario run showed adults in 60–69°F November water getting "No bacteria testing until Memorial Day" as the swim reason instead of the cold-shock warning (both caution). `untested` is a season-long standing caution, so it now ranks below cold water and ice (source `untested`, rank 8); it still explains warm September water on its own.
- **Surfaces:** panel off-season card ("Bacteria testing runs Memorial Day–Labor Day. Next results around May 31, 2027. Last sampled Sep 3.") with no value, badge, or gauge; homepage card + Richmond "Quality" strip get a neutral "Not tested (off-season)" state (new `WaterQualityIcon` variant), shown only where there are water-contact activities.
- **Scoping fix:** water-quality advisories apply only to their `location_ids` on the homepage, via the shared classifier.
- **Mapping fix:** chapel-island → J41, huguenot-flatwater → J24; audit every location with water-contact activities and either map it or mark it "not tested"; fix the `thresholds.json` comments that contradict the mapping.
- **AI:** one season definition in the prompt (Memorial Day–Labor Day); interpret-location receives `waterQualityState` and, off-season, **no stale values at all**: "Bacteria testing is off-season (resumes ~May 31) — after rain or sewer overflows assume bacteria are elevated."

**Status/copy enforced in code, not asked of the AI**
- Serve-time override in `getMetroSummary` and `getLocationDetail`, for both fresh and stale rows: AI activity statuses are replaced by the deterministic verdicts. An AI note is kept only when its status matches; otherwise the engine's `baseReason` is shown.
- Cache hashes add four things:
  - a hash of the system prompt text, so prompt edits regenerate automatically;
  - the verdict signature (`slug:status`);
  - the cold tier;
  - the water band.
- Stale rows are served only when their statuses match the current ones.
- A single `HEADLINES` constant in rules.ts renders the prompt's headline list, so it can't go stale.
- The detail-page activity matrix renders server-side from the deterministic verdicts, with AI notes merged in. This also removes its pop-in.

## Phase 1: ship now (existing data)

**P1.0 Plan doc**
- Write `docs/cold-season-plan.md` and add both phases to `docs/audit-reconciliation.md`.
- Re-verify the NWS grid via `/points`.

**P1.1 Foundations**
- `lib/safety/thresholds.json`: add a `coldSeason` block. Remove `swim.cold_water_*`, `swimming.tempMinF`, and `richmondConditions.swim`.
- New `lib/safety/cold-season.ts`: `waterBand`, `ageClass`, `coldWaterVerdict`, `coldAirZone`, and the zod schema.
- New `lib/safety/alerts.ts`: `classifyNwsAlert`.
- `combineVerdicts` in `lib/safety/rules.ts`.

**P1.2 Engine wiring** (`ageBucket` becomes a required param, so the compiler finds every caller)
- rules.ts:
  - `riverWideActivityStatuses` gets `ageBucket` and `WeatherGates`;
  - `nonRiverwideActivityVerdict` gets wade/tubing/snorkeling/fishing/kayak-flatwater/rock-hop;
  - `combinedLocationStatus` takes a context object with activity slugs, a tier-driven step 3, and an activity-based step 4;
  - `severeWeatherStatus` routes through the classifier (Heat Advisory goes to heat at any severity; winter alerts go out);
  - new `coldExposureStatus`;
  - delete `waterTempStatus`;
  - `riverConditionSummary` becomes band-aware.
- Also: `lib/safety/location-activities.ts`; `lib/queries/today.ts` (both paths); `lib/queries/location.ts` (select `min_age_override`, add `computeLocationActivities`, use the shared context); `lib/queries/river-segment.ts`.

**P1.3 Richmond Conditions**
- `swimToday` is derived from verdicts.
- `lib/queries/richmond-conditions.ts` becomes `(date, metroState, ageBucket)`, with:
  - wind chill computed without humidity (falling back to the NWS `windSpeed`);
  - no 75°F default;
  - classified alerts in `maxSeverity`.
- `app/page.tsx` passes the age.
- `happinessIndex` gets cold apparent-temperature and water-band penalties.
- Headline wording is cold-aware in every band, from `HEADLINES`.
- `nextHoursOutlook` priority: thunder > freezing rain/drizzle > sleet > snow > rain.
- `components/richmond/FeelsLikeTile.tsx` shows a thermal zone (cold *and* heat) and handles null.
- `SwimTodayTile.tsx` copy.

**P1.4 Banners**
- New `components/banners/ColdWeatherBanner.tsx`.
- `AlertStack.tsx` order: storm > winter > CSO.
- `app/locations/[slug]/page.tsx`.
- `components/tiles/AdvisoriesBanner.tsx` uses the classifier.

**P1.5 AI**
- `lib/ai/system-prompt.ts`:
  - band table rendered from JSON;
  - a WINTER/COLD block with no lightning wording ("kids lose heat faster; stay off shelf ice");
  - the storm block scoped to storms;
  - forecast mode may use band words but never numbers;
  - rewritten FALL/WINTER seasonal text;
  - cold prep items;
  - Schema A: copy statuses verbatim.
- `lib/ai/prompts/summarize-metro.ts` (export `metroActivityBaseline`) and `interpret-location.ts`: verdict lines and cold blocks.
- `lib/ai/get-or-generate.ts`: the hash additions above, the stale guard, model escalation only for storm or stay-home, and a `b5`/`q2` bump.
- Serve-time override in `lib/queries/metro-summary.ts` and `location.ts`.
- `components/location/LocationInterpretationSections.tsx` renders the matrix server-side.

**P1.6** Wind-chill/75°F fix and NWS grid → `AKQ/45,76` (`lib/ingest/nws.ts`, `lib/utils/apparent-temp.ts`).

**P1.7 Bacteria testing season** (lands before P1.5's hash and override work, so all the AI changes ship together)
- New `lib/safety/water-quality-season.ts` with `samplingSeason` and `waterQualityState`.
- Wire into:
  - `lib/queries/water-quality.ts`;
  - `today.ts` (`computeWaterQualityBadge`);
  - `richmond-conditions.ts` (`waterQualityStatus`, and a scoped `bacterialAdvisoryActive`);
  - `lib/ingest/derive-water-quality-advisories.ts`;
  - `location.ts` (the AI input).
- rules.ts: the untested-water contribution.
- UI:
  - `components/location/WaterQualityPanel.tsx`: the off-season card, no value;
  - `components/richmond/RichmondConditionsSection.tsx`, `WaterQualityIcon`, and `components/tiles/LocationStatusRow.tsx`: the not-tested state.
- `lib/data/station-mapping.ts`: J41, J24, and the audit.
- AI: system-prompt season text and the interpret-location off-season block.

**Ship:** run verification, then **one deploy** for Phase 1.

## Phase 2: before December (new data, no new cron, no migration)

**P2.1** In `lib/ingest/nws.ts`, add Open-Meteo `daily=` to the request the cron already makes:
- fields: `temperature_2m_min`, `apparent_temperature_min/max`, `snowfall_sum`, `weather_code`, with `forecast_days=4`;
- WMO 56/57/66/67 = freezing precipitation, 71–77/85/86 = snow;
- a pure `summarizeWeatherDays()` uses real America/New_York day boundaries;
- results are stored as `payload.daily_summary` on the existing `nws_hourly` row.

This is much lighter than the raw NWS gridpoint payload, which is hundreds of KB.

**P2.2** NWS ingest sets `effective_from = onset ?? effective`, so alerts pin to the days they actually cover.
- `coldExposureStatus` gains the day summary.
- Advisory queries select `effective_from` for forecast-day overlap.

**P2.3** Consumers:
- rock-hop, hike, bridge, climbing, fishing, and beach verdicts;
- card escalation by exposure class;
- happiness and headline tiers;
- data-driven banner tiers;
- AI day-summary lines.

**P2.4** Scenarios, then **one deploy** for Phase 2.

**Phase 2 status (2026-11-04):** P2.1–P2.3 implemented and verified locally
(cron writes `daily_summary`; simulated frost / snow / freezing-rain /
dangerous-cold days render the expected banner, cards, chips, headline and
AI). Decisions made while building:
- "Daylight feels-like" = the day's apparent-temperature **maximum** (a
  midday figure), so a cold dawn alone never closes the river.
- Snow counts as icy at ≥ 0.1" (`icySnowfallIn`) or a moderate/heavy snow
  code; flurries without accumulation don't.
- Wording follows what set the tier: bitter cold reads "Bitter cold",
  forecast-driven stay-home reads "Dangerous cold" (never "Winter warning"
  without a warning).
- `effective_to` stays `expires` (not `ends`) so a cancelled alert can't
  linger longer than it does today.
- Alerts at the same tier as the forecast keep their official wording; the
  forecast line rides along as detail.

## Constraints (CLAUDE.md)

- No migrations. `conditions_snapshots.source` and `payload` are free-form.
- No new cron triggers.
- No AI calls outside `get-or-generate.ts`.
- Lighthouse stays 100/100/100/100: the new banner and server-rendered matrix are deterministic and outside Suspense.
- Commit per sub-goal as `feat(cold-season N): …`.

## Verification

- **Gate:** `pnpm tsc --noEmit`, `pnpm test`, `pnpm lint`, `pnpm build:cf`.
- **Unit tests:**
  - `lib/safety/cold-season.test.ts`: band edges at 49.9/50/59.9/60/69.9/70, null and month fallbacks, exhaustiveness, monotonicity.
  - `lib/safety/alerts.test.ts`: every winter/cold event name, legacy Wind Chill names, a Moderate Heat Advisory, Severe Thunderstorm Watch/Warning.
  - `rules.test.ts`:
    - **Nov 3 regression**: 60.3°F at `6-9` gives swim deny and kayak caution; at `none` swim is caution.
    - Composition: storm + frigid gives the storm reason; CSO + cold gives the CSO reason.
    - A trail-only card at 42°F stays safe.
    - A Freeze Warning is never storm and never danger.
    - A coherence grid: the reason's source always matches the final status.
    - The 40°F→`good` test is replaced.
  - `apparent-temp.test.ts`: NWS chart pairs and null humidity.
  - `water-quality-season.test.ts`: Memorial Day / Labor Day for 2026 (May 25, Sep 7), 2027 (May 31, Sep 6), and a year where May 31 is Monday; state transitions incl. a sample 4 days after Labor Day counting as fresh; off-season swim at 75°F → caution with the untested reason.
  - New `WaterQualityPanel.test.tsx`: off-season renders no value, badge, or gauge; in-season stale renders amber.
  - Interpret-location: off-season message contains no CFU values.
  - Homepage: a high water-quality advisory at one station doesn't turn other cards red.
  - Prompt tests: no "lightning" in winter scenarios; a 59.4°F vs 60.3°F hash difference; stale rows with mismatched verdicts rejected; an AI `safe` swim at 60°F is served as deny.
- **Scenario harness** (`scripts/scenarios/` against local Supabase): add fall-cool-water (Nov 3), cold-water 55°F, frigid-dry 42°F/40°F, freeze-warning, winter-storm-warning, heat-advisory-moderate, water-temp-null-winter, wq-off-season-warm (Sep 15, water 74°F, last samples Sep 3 incl. one >1000), and wq-in-season-one-bad-station, plus Phase 2 icy-morning and snow-day. For each, curl SSR at `?age=` `0-2`, `3-5`, `6-9`, `10-13`, `14+`, `none`, on the homepage, a location page, and tomorrow's date. Check that:
  - chips match the matrix;
  - none of "Solid day," "good for wading" (cold), "seek shelter," or "lightning" (winter) appears;
  - the cold banner and headline appear where expected;
  - after clearing the local AI caches, `/api/metro-summary` and `/api/location-interpretation` serve deterministic statuses.
- **Live after each deploy:** curl rvajames.org SSR and warm the AI cache, as done for the heat fix.

## Separate fixes (not in this plan)

- **DST bug, live now.** `richmondUtcOffset` (`lib/utils/date-tz.ts`, duplicated in `cso-emnet.ts`) treats DST as running Mar 14–Nov 7. 2026 DST ended Nov 1, so Nov 2–7 are off by an hour for advisory date filters and upstream-CSO windows. This is a small fix, recommended first and separately.
- ~~NWS Update/Cancel messages leave stale advisory rows until `expires`.~~ **Fixed**: the hourly NWS ingest now closes (`effective_to = now`) open `source='nws'` rows that are absent from the active feed (only when every alert-point fetch succeeded) or named in an active Update/Cancel's `references`; Cancel messages are never stored. Pure logic in `lib/ingest/nws-reconcile.ts`.
- wade, tubing, and fishing still lack gage and CSO gates (only the cold gate after this plan).
- ~~`rain48hIn` is hardcoded to 0 (backlog #51).~~ **Done** (see "Measured rain → post-rain hold (#51)" below). Matters more off-season, when rain is the main bacteria signal left.
- JRA ingest pulls the full 2,000-record history daily year-round and reports every row as written; could short-circuit Dec–Apr.

## Measured rain → post-rain hold (#51)

`rain48hIn` was hardcoded 0 in `verdict-context.ts` and `metro-summary.ts`. It now comes from measured rainfall.

- **Source:** Open-Meteo hourly `precipitation` (inches), added to the request the hourly NWS cron already makes, with `past_days=2`. No new cron, no migration. Verified against the live API (2026-11-04): hours stamped ≤ now are modelled-observed (e.g. 2.21" on 2026-09-12T17:00); the same array also carries forecast hours (a ~3.7" storm on Nov 6), so "observed" means "stamped ≤ now", never "the whole array". The value stamped H is the total for the hour *ending* at H. It is rain + showers + snow water-equivalent (conservative for a runoff hold; winter water contact is already cold-gated).
- **Stored on the `nws_hourly` snapshot** beside `daily_summary`: `payload.rain_48h_in` (total at fetch time, `null` = precipitation missing, `0` = dry) and `payload.rain_hourly` (`[{time:'YYYY-MM-DDTHH:00', inches}]`, hours that had rain only, last 48 h). `past_days=2` prepends 48 h to every array, so the ingest re-anchors the stored hourly list and the daily summary to today's midnight (unchanged shape).
- **DST:** with `timezone=America/New_York` the array is a wall-clock label grid — 192 entries for 8 days that include the 25-hour fall-back day, no repeated 01:00. "The last 48 entries" is therefore not 48 real hours. Windows are computed on ET hour keys (`etHourKeyFromDate`, `lib/safety/rainfall.ts`), tested across both DST changes.
- **Read:** `getStoredWeather()` (`lib/queries/weather-days.ts`) → `buildMetroVerdictContext({ rainHours })` → `MetroVerdictContext.rain48hIn` → `activityContextFor` (chips, location cards' activity list, swim tile), `combinedLocationStatus` (`metro.precip48hIn`, card "Recent rain" caution at swim spots) and the metro AI input.
- **Forecast days:** the window is the 48 h ending at *noon of that day*, counting only rain that has actually been measured. Tomorrow keeps most of today's hold, and it ages out by day +2/+3. Neither "carry today's total forward" (keeps a hold the water no longer has) nor "0" (waves families in the morning after a downpour). **Forecast rain is deliberately not counted**: 2–3-day QPF is too uncertain for a hard deny. A "rain expected" note is a possible follow-up.
- **Missing data:** no snapshot / no `rain_hourly` → 0" (the pre-#51 behaviour), not a hold.
- **AI cache:** metro hash = verdict signature (flips at the 0.5" trigger) + quantized `rain48hIn`; location hash = verdict signature of the deterministic activities + location status. Both tested to change when the hold flips.
