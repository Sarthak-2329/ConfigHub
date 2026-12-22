import { describe, it, expect } from 'vitest';
import { applyChanges, seed, type Change } from '../src/core/model';
import { compare } from '../src/core/comparison';
import { classify } from '../src/core/conflicts';
import { changeAt, rebase, tentative, type Batch } from '../web/src/draft';
const key = 'booking.cutoffMinutes';
const set = (tenantId: string, value: number): Change => ({ kind: 'set', tenantId, key, value });
const unset: Change = { kind: 'unset', tenantId: 'blr', key };
describe('authorized comparisons', () => {
  it('ignores array order and distinguishes falsy additions, absence, and removals', () => {
    const next = applyChanges(seed, [
      set('mum', 0),
      { kind: 'set', tenantId: 'mum', key: 'booking.enabled', value: false },
      { kind: 'set', tenantId: 'mum', key: 'support.region', value: '' },
    ]);
    const shuffled = {
      ...next,
      tenants: [...next.tenants].reverse(),
      definitions: [...next.definitions].reverse(),
      overrides: [...next.overrides].reverse(),
    };
    expect(compare(seed, shuffled)).toEqual(compare(seed, next));
    expect(compare(shuffled, next).affected).toEqual([]);
    expect(compare(seed, next).overrides.map((d) => d.after?.value)).toEqual([0, false, '']);
    expect(compare(next, seed).overrides.every((d) => d.after === null)).toBe(true);
  });
  it('tracks descendant inheritance, nearest protective overrides and source-only changes', () => {
    const branch = applyChanges(seed, [
      { kind: 'tenant', tenant: { id: 'leaf', name: 'Leaf', parentId: 'blr' } },
    ]);
    const diff = compare(branch, applyChanges(branch, [set('northstar', 0)]));
    expect(diff.affected).toEqual(['mum', 'northstar']);
    expect(diff.protected.map((t) => [t.tenantId, t.source])).toEqual([
      ['blr', 'blr'],
      ['leaf', 'blr'],
    ]);
    const same = applyChanges(branch, [set('northstar', 30)]);
    const removed = compare(same, applyChanges(same, [unset]));
    expect(removed.effective[1]).toEqual({
      tenantId: 'leaf',
      key,
      before: { value: 30, source: 'blr' },
      after: { value: 30, source: 'northstar' },
    });
    expect(removed.overrides[0].after).toBeNull();
  });
  it('compares additions and removals in both structural and effective state', () => {
    const expanded = applyChanges(seed, [
      { kind: 'tenant', tenant: { id: 'n', name: 'New', parentId: 'mum' } },
      {
        kind: 'definition',
        definition: { key: 'new', type: 'string', description: '', defaultValue: '' },
      },
    ]);
    const diff = compare(expanded, seed);
    expect(diff.tenants[0].after).toBeNull();
    expect(diff.definitions[0].after).toBeNull();
    expect(diff.effective).toHaveLength(11);
    expect(diff.effective.every((d) => d.after === null)).toBe(true);
  });
  it('validates revised defaults and all overrides and rejects removal and implicit conversion', () => {
    const revise = (fields: object) =>
      applyChanges(seed, [{ kind: 'revise', definition: { ...seed.definitions[0], ...fields } }]);
    expect(revise({ defaultValue: 0 }).definitions[0].defaultValue).toBe(0);
    expect(() => revise({ max: 40, defaultValue: 1 })).toThrow('at most');
    expect(() => revise({ min: 80 })).toThrow('at least');
    expect(() =>
      revise({ type: 'string', defaultValue: '4', min: undefined, max: undefined }),
    ).toThrow('type');
    expect(() => applyChanges(seed, [{ kind: 'remove-definition', key }])).toThrow('unsupported');
  });
});
describe('three-way review', () => {
  const draft: Batch = { base: { snapshot: seed, history: [] }, reason: 'example', changes: [] };
  it('supports ordered local add, edit and remove without modifying live data', () => {
    const one = changeAt(draft, 0, set('mum', 0));
    const two = changeAt(one, 1, unset);
    const updated = changeAt(two, 0, set('mum', 32));
    expect(tentative(updated).overrides.at(-1)?.value).toBe(32);
    expect(tentative(one).overrides.at(-1)?.value).toBe(0);
    expect(changeAt(two, 1)).toEqual(one);
    expect(tentative(draft)).toBe(seed);
    expect(seed.overrides).toHaveLength(3);
  });
  it('requires explicit choices, excludes identical changes and retains independent edits', () => {
    const batch = { ...draft, changes: [set('mum', 0), set('blr', 2), set('horizon', 4)] };
    const latest = applyChanges(seed, [set('mum', 3), set('blr', 2)]);
    const result = {
      latestVersion: 2,
      items: classify(seed, latest, tentative(batch), batch.changes),
    };
    expect(result.items.map((i) => i.status)).toEqual(['conflict', 'identical', 'compatible']);
    const workspace = { snapshot: latest, history: [] };
    expect(() => rebase(batch, workspace, result, {})).toThrow('Choose');
    expect(rebase(batch, workspace, result, { 0: 'keep' }).changes).toEqual([
      set('mum', 0),
      set('horizon', 4),
    ]);
    expect(rebase(batch, workspace, result, { 0: 'latest' }).changes).toEqual([set('horizon', 4)]);
    expect(() => rebase(batch, draft.base, result, { 0: 'cancel' })).toThrow('moved');
  });
  it('detects inherited edits, masked fallbacks, missing tenants and changed constraints', () => {
    const latest = applyChanges(seed, [set('northstar', 20)]);
    const ops = [set('mum', 10), unset];
    expect(classify(seed, latest, applyChanges(seed, ops), ops).map((c) => c.reason)).toEqual([
      'Inherited value or source changed',
      'Inherited fallback changed',
    ]);
    const changed = applyChanges(seed, [
      { kind: 'revise', definition: { ...seed.definitions[0], max: 120 } },
    ]);
    expect(classify(seed, changed, applyChanges(seed, ops), ops)[0].reason).toMatch(/constraints/);
    const prior = applyChanges(seed, [
      { kind: 'tenant', tenant: { id: 'office', name: 'Office', parentId: 'blr' } },
    ]);
    const local = [set('office', 2)];
    expect(classify(prior, seed, applyChanges(prior, local), local)[0]).toMatchObject({
      status: 'conflict',
      canKeep: false,
    });
  });
});

it('never resurrects intermediate writes when the final override was applied concurrently', () => {
  const ops = [set('mum', 2), set('mum', 8)];
  const result = classify(seed, applyChanges(seed, [ops[1]]), applyChanges(seed, ops), ops);
  expect(result.map((row) => row.status)).toEqual(['identical', 'identical']);
});
it('detects concurrent overrides that make a proposed constraint unsafe', () => {
  const ops: Change[] = [{ kind: 'revise', definition: { ...seed.definitions[0], max: 65 } }];
  const result = classify(seed, applyChanges(seed, [set('mum', 90)]), applyChanges(seed, ops), ops);
  expect(result[0]).toMatchObject({
    status: 'conflict',
    reason: expect.stringContaining('constraints'),
  });
});
