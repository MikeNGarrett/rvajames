/**
 * Lazy AI generation helper.
 * Cache-first: checks Supabase for an existing result keyed by prompt_hash.
 * On a miss, calls Anthropic and persists the result.
 * Handles concurrent-write races via UNIQUE conflict → SELECT winner.
 * Stale-while-revalidate: returns the most recent prior row on API failure.
 *
 * Supports kind: 'location' (per-location detail interpretation)
 *            and kind: 'metro'  (homepage metro river summary).
 */

import crypto from 'crypto';
import { getAiClient, MODELS } from './client';
import { estimateCostUsd, totalInputTokens, usageFromResponse, type AiUsage } from './cost';
import { SYSTEM_PROMPT } from './system-prompt';
import {
  buildUserMessage,
  InterpretationSchema,
  type InterpretLocationInput,
  type Interpretation,
} from './prompts/interpret-location';
import {
  buildMetroUserMessage,
  metroActivityBaseline,
  MetroSummaryWriteSchema,
  PROMPT_VERSION,
  type MetroSummaryInput,
  type MetroSummary,
} from './prompts/summarize-metro';
import { aiAgreesWith, verdictSignature } from './verdict-override';
import { resolveWater } from '@/lib/safety/cold-season';
import { createServerClient } from '@/lib/supabase/server';
import { getAiDailyCostCeilingUsd } from '@/lib/env';

// ─── Types ─────────────────────────────────────────────────────────────────────

export type AgeBucket = '0-2' | '3-5' | '6-9' | '10-13' | '14+' | 'none';

export type GenerationSource = 'cache' | 'generated' | 'stale';

export interface GetOrGenerateLocationResult {
  kind: 'location';
  interpretation: Interpretation;
  source: GenerationSource;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  cacheCreated: number;
  cacheRead: number;
  model: string;
}

export interface GetOrGenerateMetroResult {
  kind: 'metro';
  summary: MetroSummary;
  source: GenerationSource;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  cacheCreated: number;
  cacheRead: number;
  model: string;
}

export type GetOrGenerateResult = GetOrGenerateLocationResult | GetOrGenerateMetroResult;

// ─── Internal helpers ─────────────────────────────────────────────────────────

function computeHash(normalized: string): string {
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/**
 * SEC-3(b): quantize a sensor scalar for cache-keying ONLY — prompts still see
 * the raw values. Sensor ticks below the step no longer bust the cache, for
 * real 15-min USGS refreshes and attackers alike. Safe because the AI only
 * narrates; deterministic status (lib/safety/rules.ts) never reads these hashes.
 */
function quantize(value: number | null | undefined, step: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (step >= 1) return Math.round(value / step) * step;
  // Sub-1 steps: scale by the integer inverse to dodge float artifacts
  // (0.30000000000000004 would still hash deterministically, but keep it clean).
  const inv = Math.round(1 / step);
  return Math.round(value * inv) / inv;
}

// Quantization steps. Coarse enough to kill refresh-cycle churn, fine enough
// that the cached narrative stays accurate for the conditions it describes.
const QUANT = {
  gageFt: 0.25,
  dischargeCfs: 500,
  tempF: 2,
  precipIn: 0.1,
} as const;

// SEC-3(b): bump to orphan every cached row keyed under a previous hashing
// scheme. 'q1' = first quantized generation (2026-06-10). 'q2' (2026-11-03):
// cold-season model — keys add the system-prompt hash, the deterministic
// verdict signature, the cold tier and the water band.
const HASH_VERSION = 'q2' as const;

/**
 * Hash of the system prompt text. In every cache key so editing the prompt
 * (or thresholds.json, which renders into it) regenerates automatically —
 * previously a prompt edit kept serving narratives written under the old one.
 */
const SYSTEM_PROMPT_HASH = computeHash(SYSTEM_PROMPT).slice(0, 16);

// Stale-while-revalidate guard: a fallback row must be recent AND have been
// written under the same statuses as today's deterministic verdicts.
const STALE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_CANDIDATES = 5;

/** @internal Exported for hash-stability tests only. */
export function computeLocationHashForTest(input: InterpretLocationInput): string {
  return computeLocationHash(input);
}

function computeLocationHash(input: InterpretLocationInput): string {
  return computeHash(JSON.stringify({
    hashVersion: HASH_VERSION,
    systemPrompt: SYSTEM_PROMPT_HASH,
    // The narrative must agree with the statuses it was written under; the
    // 2°F temp quantization alone put 59.4°F and 60.3°F in one key.
    verdicts: verdictSignature(input.deterministicActivities ?? []),
    locationStatus: input.deterministicStatus?.status ?? null,
    severeTier: input.severeWeather?.tier ?? 'none',
    coldTier: input.cold?.tier ?? 'none',
    waterBand: input.water?.band ?? null,
    date: input.date,
    // mode + daysOut distinguish a Saturday forecast generated on Thursday from
    // a Saturday observation generated on Saturday — same date, different prompts.
    mode: input.mode,
    daysOut: input.daysOut,
    locationSlug: input.locationSlug,
    ageBucket: input.ageBucket,
    gageFt: quantize(input.gageFt, QUANT.gageFt),
    dischargeCfs: quantize(input.dischargeCfs, QUANT.dischargeCfs),
    waterTempF: quantize(input.waterTempF, QUANT.tempF),
    airTempF: quantize(input.airTempF, QUANT.tempF),
    precip24hIn: quantize(input.precip24hIn, QUANT.precipIn),
    advisories: [...input.activeAdvisoryHeadlines].sort(),
    // Water quality changes (new reading, stale→current) trigger regeneration.
    waterQuality: input.waterQuality ?? null,
    // CSO: two scalars — count + timestamp are enough to detect new events
    // without over-fragmenting the cache on outfall-array reorderings.
    upstreamCsoCount: input.upstreamCso?.count ?? 0,
    upstreamCsoMostRecentAt: input.upstreamCso?.mostRecentAt ?? null,
    // Present only when true, so confirmed-clear hashes (and their cached
    // narratives) are unchanged.
    ...(input.upstreamCso?.statusUnavailable ? { upstreamCsoUnavailable: true } : {}),
  }));
}

/** @internal Exported for hash-stability tests only. */
export function computeMetroHashForTest(input: MetroSummaryInput): string {
  return computeMetroHash(input);
}

function computeMetroHash(input: MetroSummaryInput): string {
  return computeHash(JSON.stringify({
    promptVersion: PROMPT_VERSION,        // bump orphans all pre-b2 cached rows
    hashVersion: HASH_VERSION,
    systemPrompt: SYSTEM_PROMPT_HASH,
    verdicts: verdictSignature(metroActivityBaseline(input)),
    severeTier: input.severeWeather?.tier ?? 'none',
    coldTier: input.cold?.tier ?? 'none',
    waterBand: resolveWater(input.metroState.upriver.waterTempF ?? null, input.date).band,
    waterQualityUntested: input.waterQualityUntested ?? false,
    date: input.date,
    // mode + daysOut ensure a Saturday forecast (generated Thursday) never collides
    // with a Saturday observation (generated Saturday).
    mode: input.mode,
    daysOut: input.daysOut,
    ageBucket: input.ageBucket,
    upriverGageFt: quantize(input.metroState.upriver.gageFt, QUANT.gageFt),
    upriverDischargeCfs: quantize(input.metroState.upriver.dischargeCfs, QUANT.dischargeCfs),
    upriverWaterTempF: quantize(input.metroState.upriver.waterTempF, QUANT.tempF),
    downriverGageFt: quantize(input.metroState.downriver.gageFt, QUANT.gageFt),
    airTempF: quantize(input.airTempF, QUANT.tempF),
    rain48hIn: quantize(input.rain48hIn ?? 0, QUANT.precipIn),
    activeCSOAdvisory: input.activeCSOAdvisory ?? false,
    // Only when true, so confirmed-clear hashes (and cached rows) don't change.
    ...(input.csoStatusUnavailable ? { csoStatusUnavailable: true } : {}),
    advisories: [...input.activeAdvisoryHeadlines].sort(),
    // Closure changes naturally invalidate the cache — no manual version bump needed
    closures: (input.activeClosures ?? [])
      .map((c) => `${c.locationSlug}:${c.kind}`)
      .sort(),
    // CSO: count-only shape (sub-goal 96). Outfall names are no longer in the
    // prompt input — counts + advisory windows are sufficient to detect changes
    // that warrant a fresh AI generation.
    csoActivelyDischargingCount: input.cso?.activelyDischarging.count ?? 0,
    csoAdvisoryCount: input.cso?.advisoriesOnSelectedDate.count ?? 0,
  }));
}

function parseJson<T>(text: string): T {
  const jsonText = text
    .replace(/^```(?:json)?\n?/, '')
    .replace(/\n?```$/, '')
    .trim();
  return JSON.parse(jsonText) as T;
}

// ─── SEC-3 cost controls: single-flight lock + daily circuit breaker ───────────

type ServiceClient = Awaited<ReturnType<typeof createServerClient>>;

// A winner holding the lock longer than this is presumed dead (eviction or
// crash mid-generation); the next requester clears the claim and takes over.
const LOCK_TTL_MS = 30_000;
// Losers poll for the winner's persisted row: 8 × 750ms ≈ 6s, which covers a
// typical Anthropic generation. Past that they fall back to stale content.
const POLL_INTERVAL_MS = 750;
const POLL_ATTEMPTS = 8;
// SEC-7: after a paid call for a key fails validation or persistence, serve
// stale for this long instead of paying for another attempt at that key.
const FAILURE_BACKOFF_MS = 15 * 60_000;

/**
 * SEC-3(a): claim the cache key before calling Anthropic. The PRIMARY KEY on
 * ai_generation_locks makes the INSERT a race with exactly one winner — N
 * concurrent misses for the same prompt_hash collapse to 1 API call.
 */
async function acquireGenerationLock(
  supabase: ServiceClient,
  promptHash: string,
): Promise<boolean> {
  // Clear an expired claim first (winner crashed or blew the TTL).
  await supabase
    .from('ai_generation_locks')
    .delete()
    .eq('prompt_hash', promptHash)
    .lt('claimed_at', new Date(Date.now() - LOCK_TTL_MS).toISOString());

  const { error } = await supabase
    .from('ai_generation_locks')
    .insert({ prompt_hash: promptHash });
  return !error;
}

async function releaseGenerationLock(
  supabase: ServiceClient,
  promptHash: string,
): Promise<void> {
  await supabase.from('ai_generation_locks').delete().eq('prompt_hash', promptHash);
}

/**
 * SEC-3(c): daily spend circuit breaker. Sums cost_usd across both AI tables
 * for the current UTC day via the daily_ai_spend_usd SQL function (migration
 * 0020) — a server-side SUM, so it can't be fooled past PostgREST row caps.
 * Fails OPEN: a broken breaker must not take AI content down.
 */
async function isDailyCostCeilingTripped(supabase: ServiceClient): Promise<boolean> {
  const ceiling = await getAiDailyCostCeilingUsd();
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);

  const { data, error } = await supabase.rpc('daily_ai_spend_usd', {
    day_start: dayStart.toISOString(),
  });
  const spend = typeof data === 'string' ? parseFloat(data) : data;
  if (error || typeof spend !== 'number' || !Number.isFinite(spend)) {
    console.error('[ai-cost-breaker] spend query failed — failing open:', error?.message);
    return false;
  }

  if (spend >= ceiling) {
    console.error(
      `[ai-cost-breaker] TRIPPED: $${spend.toFixed(4)} spent today >= $${ceiling} ceiling — ` +
      'serving stale/deterministic content, zero Anthropic calls until next UTC day',
    );
    return true;
  }
  return false;
}

// ─── SEC-7: spend ledger + failure backoff ─────────────────────────────────────

type SpendOutcome = 'ok' | 'parse_error' | 'persist_error';

/** A completed, billed Anthropic call, before we know what became of it. */
interface PaidCall {
  kind: 'location' | 'metro';
  promptHash: string;
  model: string;
  usage: AiUsage;
  costUsd: number;
}

/**
 * SEC-7: one ai_spend_ledger row per billed Anthropic call, whatever happened
 * next. The daily ceiling sums this table (migration 0024), so a call whose
 * output failed validation still counts toward it. Never throws: a ledger
 * outage must not take AI content down, but it is logged loudly.
 */
async function recordSpend(
  supabase: ServiceClient,
  call: PaidCall,
  outcome: SpendOutcome,
): Promise<void> {
  const { error } = await supabase.from('ai_spend_ledger').insert({
    kind:               call.kind,
    prompt_hash:        call.promptHash,
    model:              call.model,
    outcome,
    input_tokens:       call.usage.inputTokens,
    cache_write_tokens: call.usage.cacheCreationTokens,
    cache_read_tokens:  call.usage.cacheReadTokens,
    output_tokens:      call.usage.outputTokens,
    cost_usd:           call.costUsd,
  });
  if (error) {
    console.error('[ai-spend-ledger] insert failed — this call is NOT counted toward the ceiling:', error.message);
  }
}

/** Parse a paid response; on failure, record the spend before rethrowing. */
async function parseOrRecordFailure<T>(
  supabase: ServiceClient,
  call: PaidCall,
  parse: () => T,
): Promise<T> {
  try {
    return parse();
  } catch (err) {
    await recordSpend(supabase, call, 'parse_error');
    console.error(
      `[get-or-generate] ${call.kind} output failed validation (${call.model}, key ${call.promptHash.slice(0, 12)}) — ` +
      `backing off this key for ${FAILURE_BACKOFF_MS / 60_000} min:`,
      err instanceof Error ? err.message : err,
    );
    throw err;
  }
}

/**
 * SEC-7: true when this key had a failed paid call within FAILURE_BACKOFF_MS.
 * Without this, a key whose inputs reliably produce invalid output costs one
 * Anthropic call per request. Fails OPEN on a query error, like the breaker.
 */
async function hasRecentGenerationFailure(
  supabase: ServiceClient,
  promptHash: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from('ai_spend_ledger')
    .select('id')
    .eq('prompt_hash', promptHash)
    .neq('outcome', 'ok')
    .gte('created_at', new Date(Date.now() - FAILURE_BACKOFF_MS).toISOString())
    .limit(1);
  if (error) {
    console.error('[ai-spend-ledger] backoff check failed — failing open:', error.message);
    return false;
  }
  return (data?.length ?? 0) > 0;
}

/**
 * Orchestrates a cache-miss: circuit breaker → failure backoff → single-flight
 * lock → generate. Fully injected so the race logic is unit-testable without
 * Supabase/Anthropic.
 *
 * @internal Exported for tests only — production callers are getOrGenerate /
 * getOrGenerateMetro below.
 */
export interface GenerationGate<T> {
  isCeilingTripped: () => Promise<boolean>;
  /** SEC-7: this key failed recently — serve stale, don't pay again. */
  isInFailureBackoff?: () => Promise<boolean>;
  tryAcquire: () => Promise<boolean>;
  release: () => Promise<void>;
  readCache: () => Promise<T | null>;
  generate: () => Promise<T>;
  readStale: () => Promise<T | null>;
  /** Test seam — defaults to real setTimeout. */
  sleep?: (ms: number) => Promise<void>;
}

export async function runGenerationGate<T>(gate: GenerationGate<T>): Promise<T | null> {
  const sleep =
    gate.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  // (c) Above the daily ceiling: stale/deterministic only, no Anthropic.
  if (await gate.isCeilingTripped()) return gate.readStale();

  // SEC-7: a key that just produced a failed paid call waits out its backoff.
  if (gate.isInFailureBackoff && (await gate.isInFailureBackoff())) return gate.readStale();

  // (a) Single flight. Losers wait for the winner's row instead of generating.
  if (!(await gate.tryAcquire())) {
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      await sleep(POLL_INTERVAL_MS);
      const result = await gate.readCache();
      if (result) return result;
    }
    return gate.readStale();
  }

  try {
    // Double-checked: a previous winner may have persisted its row between our
    // cache miss and our claim.
    const cached = await gate.readCache();
    if (cached) return cached;
    return await gate.generate();
  } catch {
    // Generation/parse failure → stale-while-revalidate, as before SEC-3.
    return gate.readStale();
  } finally {
    await gate.release();
  }
}

// ─── Location interpretation ───────────────────────────────────────────────────

/** Exact cache read for one (date, location, age, prompt_hash). Null on miss
 *  or legacy-format row (logged) — caller falls through to generate. */
async function readLocationCache(
  supabase: ServiceClient,
  input: InterpretLocationInput,
  locationId: string,
  promptHash: string,
): Promise<GetOrGenerateLocationResult | null> {
  const { data: exact } = await supabase
    .from('ai_interpretations')
    .select('body_md, tokens_in, tokens_out, cost_usd, model')
    .eq('date', input.date)
    .eq('location_id', locationId)
    .eq('age_bucket', input.ageBucket)
    .eq('prompt_hash', promptHash)
    .maybeSingle();

  if (!exact) return null;
  try {
    return {
      kind: 'location',
      interpretation: InterpretationSchema.parse(parseJson(exact.body_md)),
      source: 'cache',
      tokensIn: exact.tokens_in,
      tokensOut: exact.tokens_out,
      costUsd: exact.cost_usd,
      cacheCreated: 0,
      cacheRead: 0,
      model: exact.model,
    };
  } catch (parseErr) {
    // Legacy row with incompatible body_md format — fall through to regenerate.
    console.error('[get-or-generate] cache parse failed for', input.locationSlug, parseErr);
    return null;
  }
}

/**
 * Stale-while-revalidate read: the most recent prior row for this
 * location+age written within the last 7 days under the SAME activity
 * statuses as today. Without the guard a summer narrative ("great swimming
 * day") could be served in November whenever generation failed.
 */
async function readLocationStale(
  supabase: ServiceClient,
  locationId: string,
  ageBucket: AgeBucket,
  expected: { slug: string; status: string }[],
): Promise<GetOrGenerateLocationResult | null> {
  const { data: rows } = await supabase
    .from('ai_interpretations')
    .select('body_md, tokens_in, tokens_out, cost_usd, model')
    .eq('location_id', locationId)
    .eq('age_bucket', ageBucket)
    .gte('created_at', new Date(Date.now() - STALE_MAX_AGE_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(STALE_CANDIDATES);
  for (const stale of rows ?? []) {
    try {
      const interpretation = InterpretationSchema.parse(parseJson(stale.body_md));
      if (!aiAgreesWith(expected, interpretation.activities)) continue;
      return {
        kind: 'location',
        interpretation,
        source: 'stale',
        tokensIn: stale.tokens_in,
        tokensOut: stale.tokens_out,
        costUsd: stale.cost_usd,
        cacheCreated: 0,
        cacheRead: 0,
        model: stale.model,
      };
    } catch {
      // Legacy format — skip it.
    }
  }
  return null;
}

/**
 * @param escalate use the escalated model — callers set this only for a storm
 *   watch/warning or a winter stay-home day (not for any high-severity row:
 *   every Freeze Warning and bacteria exceedance used to escalate).
 */
export async function getOrGenerate(
  input: InterpretLocationInput,
  locationId: string,
  escalate: boolean,
): Promise<GetOrGenerateLocationResult | null> {
  const supabase = await createServerClient('service');
  const promptHash = computeLocationHash(input);
  const model = escalate ? MODELS.escalated : MODELS.default;

  // ── 1. Cache hit ─────────────────────────────────────────────────────────
  const cached = await readLocationCache(supabase, input, locationId, promptHash);
  if (cached) return cached;

  // ── 2. Cache miss: breaker → single-flight → generate (SEC-3) ────────────
  return runGenerationGate<GetOrGenerateLocationResult>({
    isCeilingTripped: () => isDailyCostCeilingTripped(supabase),
    isInFailureBackoff: () => hasRecentGenerationFailure(supabase, promptHash),
    tryAcquire: () => acquireGenerationLock(supabase, promptHash),
    release: () => releaseGenerationLock(supabase, promptHash),
    readCache: () => readLocationCache(supabase, input, locationId, promptHash),
    readStale: () => readLocationStale(
      supabase, locationId, input.ageBucket, input.deterministicActivities ?? [],
    ),
    generate: () => generateLocation(supabase, input, locationId, promptHash, model),
  });
}

/** The Anthropic call + persist + UNIQUE-race handling. Throws on API/parse
 *  failure — runGenerationGate catches and serves stale. */
async function generateLocation(
  supabase: ServiceClient,
  input: InterpretLocationInput,
  locationId: string,
  promptHash: string,
  model: string,
): Promise<GetOrGenerateLocationResult> {
  {
    const ai = await getAiClient();
    const response = await ai.messages.create({
      model,
      max_tokens: 1024,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: buildUserMessage(input) }],
    });

    // The call is billed from here on. SEC-7: cost it before parsing so a
    // validation failure is still recorded in the spend ledger.
    // SEC-6: tokens_in persists TOTAL input (uncached + cache write + cache
    // read) so /status reconciles with the Anthropic bill.
    const usage = usageFromResponse(response.usage);
    const tokensIn = totalInputTokens(usage);
    const tokensOut = usage.outputTokens;
    const cacheCreated = usage.cacheCreationTokens;
    const cacheRead = usage.cacheReadTokens;
    const costUsd = estimateCostUsd(model, usage);
    const paid: PaidCall = { kind: 'location', promptHash, model, usage, costUsd };

    const rawText = response.content[0]?.type === 'text' ? response.content[0].text : '';
    const interpretation = await parseOrRecordFailure(supabase, paid, () =>
      InterpretationSchema.parse(parseJson(rawText)),
    );

    // ── 3. Persist with race handling ────────────────────────────────────
    const { error: insertErr } = await supabase.from('ai_interpretations').insert({
      date: input.date,
      location_id: locationId,
      age_bucket: input.ageBucket,
      model,
      prompt_hash: promptHash,
      body_md: JSON.stringify(interpretation),
      prep_items: interpretation.prep_items as unknown as string[],
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost_usd: costUsd,
    });

    // UNIQUE conflict → another writer won; return its row. Any other insert
    // error (or an unreadable winner) leaves the key uncached, so the call is
    // recorded as persist_error and the key backs off instead of regenerating
    // on every request (SEC-7). Either way we return the fresh result.
    const winner = insertErr
      ? await readLocationCache(supabase, input, locationId, promptHash)
      : null;
    if (insertErr && !winner) {
      console.error('[get-or-generate] location persist failed:', insertErr.message);
    }
    await recordSpend(supabase, paid, !insertErr || winner ? 'ok' : 'persist_error');
    if (winner) return winner;

    return { kind: 'location', interpretation, source: 'generated', tokensIn, tokensOut, costUsd, cacheCreated, cacheRead, model };
  }
}

// ─── Metro summary ─────────────────────────────────────────────────────────────

const METRO_ROW_COLUMNS =
  'body_md, headline, top_concerns, best_bets, activities, rapids_class, rapids_note, richmond_microcopy, tokens_in, tokens_out, cost_usd, model';

interface MetroRow {
  body_md: string;
  headline: string;
  top_concerns: unknown;
  best_bets: unknown;
  activities: unknown;
  rapids_class: unknown;
  rapids_note: string | null;
  richmond_microcopy: string | null;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  model: string;
}

/** metro_summaries stores structured columns; spread b2/b3 fields only when
 *  non-null (pre-version rows have NULL, treated as absent by the schema). */
function metroRowToResult(row: MetroRow, source: GenerationSource): GetOrGenerateMetroResult {
  return {
    kind: 'metro',
    summary: {
      headline:        row.headline,
      body_md:         row.body_md,
      top_concerns:    row.top_concerns as string[],
      best_bets_today: row.best_bets as MetroSummary['best_bets_today'],
      disclaimer_kind: 'standard',
      ...(row.activities         != null && { activities:         row.activities         as MetroSummary['activities'] }),
      ...(row.rapids_class       != null && { rapids_class:       row.rapids_class       as MetroSummary['rapids_class'] }),
      ...(row.rapids_note        != null && { rapids_note:        row.rapids_note }),
      ...(row.richmond_microcopy != null && { richmond_microcopy: row.richmond_microcopy }),
    },
    source,
    tokensIn: row.tokens_in,
    tokensOut: row.tokens_out,
    costUsd: row.cost_usd,
    cacheCreated: 0,
    cacheRead: 0,
    model: row.model,
  };
}

/** Exact cache read for one (date, age, prompt_hash). */
async function readMetroCache(
  supabase: ServiceClient,
  input: MetroSummaryInput,
  promptHash: string,
): Promise<GetOrGenerateMetroResult | null> {
  const { data: exact } = await supabase
    .from('metro_summaries')
    .select(METRO_ROW_COLUMNS)
    .eq('date', input.date)
    .eq('age_bucket', input.ageBucket)
    .eq('prompt_hash', promptHash)
    .maybeSingle();
  return exact ? metroRowToResult(exact, 'cache') : null;
}

/**
 * Stale-while-revalidate read: the most recent row for this age bucket from
 * the last 7 days whose river-wide statuses match today's baseline (see
 * readLocationStale for why).
 */
async function readMetroStale(
  supabase: ServiceClient,
  ageBucket: AgeBucket,
  expected: { slug: string; status: string }[],
): Promise<GetOrGenerateMetroResult | null> {
  const { data: rows } = await supabase
    .from('metro_summaries')
    .select(METRO_ROW_COLUMNS)
    .eq('age_bucket', ageBucket)
    .gte('created_at', new Date(Date.now() - STALE_MAX_AGE_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(STALE_CANDIDATES);
  for (const row of rows ?? []) {
    const result = metroRowToResult(row, 'stale');
    if (aiAgreesWith(expected, result.summary.activities)) return result;
  }
  return null;
}

/** @param escalate see getOrGenerate. */
export async function getOrGenerateMetro(
  input: MetroSummaryInput,
  escalate: boolean,
): Promise<GetOrGenerateMetroResult | null> {
  const supabase = await createServerClient('service');
  const promptHash = computeMetroHash(input);
  const model = escalate ? MODELS.escalated : MODELS.default;

  // ── 1. Cache hit ─────────────────────────────────────────────────────────
  const cached = await readMetroCache(supabase, input, promptHash);
  if (cached) return cached;

  // ── 2. Cache miss: breaker → single-flight → generate (SEC-3) ────────────
  return runGenerationGate<GetOrGenerateMetroResult>({
    isCeilingTripped: () => isDailyCostCeilingTripped(supabase),
    isInFailureBackoff: () => hasRecentGenerationFailure(supabase, promptHash),
    tryAcquire: () => acquireGenerationLock(supabase, promptHash),
    release: () => releaseGenerationLock(supabase, promptHash),
    readCache: () => readMetroCache(supabase, input, promptHash),
    readStale: () => readMetroStale(supabase, input.ageBucket, metroActivityBaseline(input)),
    generate: () => generateMetro(supabase, input, promptHash, model),
  });
}

/** The Anthropic call + persist + UNIQUE-race handling. Throws on API/parse
 *  failure — runGenerationGate catches and serves stale. */
async function generateMetro(
  supabase: ServiceClient,
  input: MetroSummaryInput,
  promptHash: string,
  model: string,
): Promise<GetOrGenerateMetroResult> {
  {
    const ai = await getAiClient();
    const response = await ai.messages.create({
      model,
      max_tokens: 1500,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: buildMetroUserMessage(input) }],
    });

    // Billed from here on — cost it before parsing (SEC-7; see generateLocation).
    const usage = usageFromResponse(response.usage);
    const tokensIn = totalInputTokens(usage);
    const tokensOut = usage.outputTokens;
    const cacheCreated = usage.cacheCreationTokens;
    const cacheRead = usage.cacheReadTokens;
    const costUsd = estimateCostUsd(model, usage);
    const paid: PaidCall = { kind: 'metro', promptHash, model, usage, costUsd };

    const rawText = response.content[0]?.type === 'text' ? response.content[0].text : '';
    // Strict validation — all b2 fields (activities, rapids_class, rapids_note) are required.
    // If the AI omits them, this throws and the page renders without a metro summary.
    const summary = await parseOrRecordFailure(supabase, paid, () =>
      MetroSummaryWriteSchema.parse(parseJson(rawText)),
    );

    // ── 3. Persist with race handling ────────────────────────────────────
    const { error: insertErr } = await supabase.from('metro_summaries').insert({
      date:         input.date,
      age_bucket:   input.ageBucket,
      model,
      prompt_hash:  promptHash,
      headline:     summary.headline,
      body_md:      summary.body_md,
      top_concerns: summary.top_concerns as unknown as string[],
      best_bets:    summary.best_bets_today as unknown as string[],
      // b2 fields — required by Write schema, always present on fresh generations.
      activities:         summary.activities   as unknown as string[],
      rapids_class:       summary.rapids_class,
      rapids_note:        summary.rapids_note,
      // b3 richmond_microcopy — optional on Write schema (sub-goal 91
      // hotfix). When the AI omits it the column gets null and the UI
      // degrades cleanly; ?? null keeps the column nullable-correct.
      richmond_microcopy: summary.richmond_microcopy ?? null,
      tokens_in:    tokensIn,
      tokens_out:   tokensOut,
      cost_usd:     costUsd,
    });

    // Same conflict / persist_error handling as generateLocation (SEC-7).
    const winner = insertErr ? await readMetroCache(supabase, input, promptHash) : null;
    if (insertErr && !winner) {
      console.error('[get-or-generate] metro persist failed:', insertErr.message);
    }
    await recordSpend(supabase, paid, !insertErr || winner ? 'ok' : 'persist_error');
    if (winner) return winner;

    return { kind: 'metro', summary, source: 'generated', tokensIn, tokensOut, costUsd, cacheCreated, cacheRead, model };
  }
}
