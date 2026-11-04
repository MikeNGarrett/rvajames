import { describe, it, expect } from 'vitest';
import { mergeAiNotes, aiAgreesWith, verdictSignature } from './verdict-override';

const det = [
  { slug: 'swimming', status: 'deny' as const, note: 'Water 60°F — too cold for kids to swim (cold-shock risk)' },
  { slug: 'hiking',   status: 'safe' as const, note: 'All riverside trails open' },
];

describe('mergeAiNotes (serve-time override)', () => {
  it('Nov 3: an AI "safe" swim at 60°F is served as deny with the engine reason', () => {
    const out = mergeAiNotes(det, [
      { slug: 'swimming', status: 'safe', note: 'Wetsuits recommended for kids staying in 30+ min' },
      { slug: 'hiking',   status: 'safe', note: 'Crisp fall hiking — leaves are turning' },
    ]);
    expect(out[0]).toEqual(det[0]);
    // Agreeing status keeps the AI's friendlier note.
    expect(out[1]).toEqual({ slug: 'hiking', status: 'safe', note: 'Crisp fall hiking — leaves are turning' });
  });

  it('keeps deterministic order, drops extra AI slugs, fills missing ones', () => {
    const out = mergeAiNotes(det, [
      { slug: 'kayak-rapids', status: 'safe', note: 'Beginner-friendly' },
      { slug: 'hiking', status: 'safe', note: '' },
    ]);
    expect(out.map((a) => a.slug)).toEqual(['swimming', 'hiking']);
    expect(out[1].note).toBe('All riverside trails open'); // empty AI note → engine note
  });

  it('with no AI activities (pre-b2 rows) serves the deterministic list as-is', () => {
    expect(mergeAiNotes(det, undefined)).toEqual(det);
  });
});

describe('aiAgreesWith (stale-row guard)', () => {
  it('true only when every deterministic slug has the same AI status', () => {
    expect(aiAgreesWith(det, [
      { slug: 'swimming', status: 'deny' }, { slug: 'hiking', status: 'safe' }, { slug: 'x', status: 'safe' },
    ])).toBe(true);
    expect(aiAgreesWith(det, [{ slug: 'swimming', status: 'safe' }, { slug: 'hiking', status: 'safe' }])).toBe(false);
    expect(aiAgreesWith(det, [{ slug: 'swimming', status: 'deny' }])).toBe(false);
    expect(aiAgreesWith(det, undefined)).toBe(false);
  });
});

describe('verdictSignature', () => {
  it('is order-sensitive slug:status', () => {
    expect(verdictSignature(det)).toBe('swimming:deny,hiking:safe');
  });
});
