import { describe, it, expect, vi } from 'vitest';
import {
  estimateCostUsd,
  usageFromResponse,
  totalInputTokens,
  MODEL_PRICING,
} from './cost';
import { MODELS } from './client';

// Usage shapes taken from the prod profile (2026-12-01): ~460 uncached input
// tokens, ~476 output, ~14k-token cached system prompt.
const coldCache = usageFromResponse({
  input_tokens: 460,
  output_tokens: 476,
  cache_creation_input_tokens: 14_000,
  cache_read_input_tokens: 0,
});
const warmCache = usageFromResponse({
  input_tokens: 460,
  output_tokens: 476,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 14_000,
});

describe('estimateCostUsd (SEC-6 / task #52)', () => {
  it('prices a cold-cache Haiku call as input + cache write + output', () => {
    // 460×1 + 14000×1.25 + 476×5 = 460 + 17500 + 2380 = 20340 → $0.02034
    expect(estimateCostUsd(MODELS.default, coldCache)).toBeCloseTo(0.02034, 6);
  });

  it('prices a warm-cache Haiku call as input + cache read + output', () => {
    // 460×1 + 14000×0.1 + 476×5 = 460 + 1400 + 2380 = 4240 → $0.00424
    expect(estimateCostUsd(MODELS.default, warmCache)).toBeCloseTo(0.00424, 6);
  });

  it('prices Sonnet at its own rates', () => {
    // 460×3 + 14000×3.75 + 476×15 = 1380 + 52500 + 7140 = 61020 → $0.06102
    expect(estimateCostUsd(MODELS.escalated, coldCache)).toBeCloseTo(0.06102, 6);
  });

  it('is never negative, however large the cache read (the #52 regression)', () => {
    const usage = usageFromResponse({
      input_tokens: 10,
      output_tokens: 0,
      cache_read_input_tokens: 1_000_000,
    });
    expect(estimateCostUsd(MODELS.default, usage)).toBeGreaterThan(0);
  });

  it('costs an unknown model at the highest configured rate, and logs', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(estimateCostUsd('claude-legacy-x', coldCache))
      .toBeCloseTo(estimateCostUsd(MODELS.escalated, coldCache), 9);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });

  it('has pricing for every configured model', () => {
    for (const model of Object.values(MODELS)) {
      expect(MODEL_PRICING[model]).toBeDefined();
    }
  });
});

describe('usageFromResponse / totalInputTokens', () => {
  it('treats absent or null cache counts as 0', () => {
    const u = usageFromResponse({
      input_tokens: 5,
      output_tokens: 7,
      cache_creation_input_tokens: null,
    });
    expect(u).toEqual({ inputTokens: 5, outputTokens: 7, cacheCreationTokens: 0, cacheReadTokens: 0 });
  });

  it('sums uncached, cache-write and cache-read input', () => {
    expect(totalInputTokens(coldCache)).toBe(14_460);
    expect(totalInputTokens(warmCache)).toBe(14_460);
  });
});
