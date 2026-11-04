import { describe, it, expect } from 'vitest';
import { SYSTEM_PROMPT } from './system-prompt';
import { HEADLINES } from '@/lib/safety/rules';

describe('SYSTEM_PROMPT — cold-season model (2026-11-03)', () => {
  it('no longer calls 60–75°F water "Comfortable"', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/60–75: Comfortable/);
    expect(SYSTEM_PROMPT).not.toMatch(/wetsuit recommended; limit immersion time/);
  });

  it('renders the cold-water band table and matrix from thresholds.json', () => {
    expect(SYSTEM_PROMPT).toContain('cool   60–69.9°F');
    expect(SYSTEM_PROMPT).toContain('cold (cold-shock risk)');
    expect(SYSTEM_PROMPT).toMatch(/swim\s+cool: deny 0–5, 6–9, 10–13; caution 14\+/);
    expect(SYSTEM_PROMPT).toMatch(/tubing\s+cool: deny all/);
  });

  it('lists every deterministic headline verbatim (and no retired ones)', () => {
    for (const h of Object.values(HEADLINES)) expect(SYSTEM_PROMPT).toContain(`"${h}"`);
    expect(SYSTEM_PROMPT).not.toContain('Great day on land — skip the water');
  });

  it('has a winter / cold block that rules out storm wording', () => {
    expect(SYSTEM_PROMPT).toContain('WINTER / COLD');
    expect(SYSTEM_PROMPT).toMatch(/Never mention lightning, thunderstorms, flash flooding or "seek shelter"\s+for winter, cold or freeze alerts/);
  });

  it('defines the bacteria season once, as Memorial Day–Labor Day', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/May through September/);
    expect(SYSTEM_PROMPT).not.toMatch(/Off-season \(Oct–May\)|In-season \(June–Sept\)/);
    expect(SYSTEM_PROMPT).toMatch(/Memorial Day through Labor Day ONLY/);
  });

  it('tells Schema A to copy deterministic statuses verbatim', () => {
    expect(SYSTEM_PROMPT).toContain('deterministic_activities');
    expect(SYSTEM_PROMPT).toContain('Copy deterministic_location_status');
  });

  it('quotes the swim gage rule the engine applies (deny above 5.5 ft, not 8)', () => {
    expect(SYSTEM_PROMPT).toContain('Swim safe ≤ 4 ft | caution ≤ 5.5 ft | deny > 5.5 ft');
    expect(SYSTEM_PROMPT).not.toMatch(/adults with strong river experience only/);
    expect(SYSTEM_PROMPT).not.toMatch(/Gage ceiling for recreational swimming: 8/);
  });

  it('never presents Pump House as a swim spot (it lists hiking only)', () => {
    const i = SYSTEM_PROMPT.indexOf('PUMP HOUSE / JAMES RIVER PARK HQ');
    const block = SYSTEM_PROMPT.slice(i, SYSTEM_PROMPT.indexOf('PIPELINE TRAIL', i));
    expect(block).not.toMatch(/swimming hole|first-river-swim|Activities: swimming/);
    expect(block).toMatch(/Never recommend swimming/);
  });
});
