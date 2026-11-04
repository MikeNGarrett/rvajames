import { describe, it, expect } from 'vitest';
import { reconcileNwsAdvisories } from './nws-reconcile';

const row = (id: string, source_id: string | null) => ({ id, source_id });

describe('reconcileNwsAdvisories', () => {
  it('keeps open rows that are still in the active feed', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: ['urn:A', 'urn:B'],
        referencedIds: [],
        openRows: [row('1', 'urn:A'), row('2', 'urn:B')],
        allFetchesSucceeded: true,
      }),
    ).toEqual([]);
  });

  it('closes open rows absent from the active feed (cancelled / expired early)', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: ['urn:A'],
        referencedIds: [],
        openRows: [row('1', 'urn:A'), row('2', 'urn:GONE')],
        allFetchesSucceeded: true,
      }),
    ).toEqual(['2']);
  });

  it('closes everything when the feed is legitimately empty and all fetches succeeded', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: [],
        referencedIds: [],
        openRows: [row('1', 'urn:A'), row('2', 'urn:B')],
        allFetchesSucceeded: true,
      }),
    ).toEqual(['1', '2']);
  });

  it('closes nothing by absence when any point fetch failed', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: ['urn:A'],
        referencedIds: [],
        openRows: [row('1', 'urn:A'), row('2', 'urn:ONLY_ON_FAILED_POINT')],
        allFetchesSucceeded: false,
      }),
    ).toEqual([]);
  });

  it('closes nothing when every fetch failed (empty active set must not wipe live alerts)', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: [],
        referencedIds: [],
        openRows: [row('1', 'urn:A')],
        allFetchesSucceeded: false,
      }),
    ).toEqual([]);
  });

  it('closes rows referenced by an Update/Cancel even after a partial fetch failure', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: ['urn:A2'],
        referencedIds: ['urn:A1'],
        openRows: [row('1', 'urn:A1'), row('2', 'urn:A2'), row('3', 'urn:OTHER')],
        allFetchesSucceeded: false,
      }),
    ).toEqual(['1']);
  });

  it('closes a referenced row even while it is still listed in the active feed', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: ['urn:A1', 'urn:A2'],
        referencedIds: ['urn:A1'],
        openRows: [row('1', 'urn:A1'), row('2', 'urn:A2')],
        allFetchesSucceeded: true,
      }),
    ).toEqual(['1']);
  });

  it('never touches rows without a source_id', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: [],
        referencedIds: [],
        openRows: [row('1', null)],
        allFetchesSucceeded: true,
      }),
    ).toEqual([]);
  });

  it('does not double-list a row that is both referenced and absent', () => {
    expect(
      reconcileNwsAdvisories({
        activeIds: ['urn:A2'],
        referencedIds: ['urn:A1'],
        openRows: [row('1', 'urn:A1')],
        allFetchesSucceeded: true,
      }),
    ).toEqual(['1']);
  });
});
