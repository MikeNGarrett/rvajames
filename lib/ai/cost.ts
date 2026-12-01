/**
 * Anthropic usage → USD cost (SEC-6, security audit 2026-12-01; task #52).
 *
 * The previous estimateCost() in get-or-generate.ts computed
 * `(input_tokens − cache_read) × price`. Anthropic's `input_tokens` is
 * ALREADY exclusive of cached tokens — cache reads and cache writes are
 * reported as separate counts — so the subtraction went negative on nearly
 * every call (the cached system prompt is ~14k tokens vs a ~460-token
 * uncached delta). Cache writes were never priced at all. Every cost_usd row
 * was wrong, and SEC-3's daily ceiling (which sums cost_usd) could never trip.
 *
 * Correct cost is a plain sum of four independently-billed token counts:
 *
 *   input×in + cacheWrite×write + cacheRead×read + output×out
 *
 * Rates are USD per million tokens, Anthropic first-party API. Cache writes
 * use the 5-minute TTL rate (1.25× input), matching `cache_control:
 * { type: 'ephemeral' }` with no ttl. Cache reads are 0.1× input.
 */

import type { MODELS } from './client';

export interface ModelPricing {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

type ConfiguredModel = (typeof MODELS)[keyof typeof MODELS];

// Keyed by every model MODELS can select — adding a model to MODELS without
// pricing it here is a compile error, not a silently mis-costed breaker.
export const MODEL_PRICING: Record<ConfiguredModel, ModelPricing> = {
  'claude-haiku-4-5':  { input: 1, output: 5,  cacheWrite: 1.25, cacheRead: 0.1 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
};

// Unknown model strings (legacy DB rows, a hand-edited model id) are costed at
// the most expensive configured rate: the breaker over-counts rather than
// under-counts.
const FALLBACK_PRICING: ModelPricing = Object.values(MODEL_PRICING).reduce(
  (max, p) => (p.input > max.input ? p : max),
);

export interface AiUsage {
  /** Uncached input tokens (Anthropic `input_tokens`). */
  inputTokens: number;
  outputTokens: number;
  /** Tokens written to the prompt cache (`cache_creation_input_tokens`). */
  cacheCreationTokens: number;
  /** Tokens served from the prompt cache (`cache_read_input_tokens`). */
  cacheReadTokens: number;
}

/** Normalize the SDK's usage object; absent cache counts are 0. */
export function usageFromResponse(usage: {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}): AiUsage {
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
  };
}

/** Every input token the request consumed, cached or not. */
export function totalInputTokens(usage: AiUsage): number {
  return usage.inputTokens + usage.cacheCreationTokens + usage.cacheReadTokens;
}

export function pricingFor(model: string): ModelPricing {
  const known = (MODEL_PRICING as Record<string, ModelPricing>)[model];
  if (known) return known;
  console.error(`[ai-cost] no pricing for model "${model}" — using highest configured rate`);
  return FALLBACK_PRICING;
}

/** USD cost of one Messages API call. Never negative. */
export function estimateCostUsd(model: string, usage: AiUsage): number {
  const p = pricingFor(model);
  return (
    usage.inputTokens * p.input +
    usage.cacheCreationTokens * p.cacheWrite +
    usage.cacheReadTokens * p.cacheRead +
    usage.outputTokens * p.output
  ) / 1_000_000;
}
