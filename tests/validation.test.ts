import { describe, it, expect } from 'vitest';
import { applyChanges, Resolver, seed } from '../src/core/model';

const key = 'booking.cutoffMinutes';
const setting = {
  type: 'number',
  key: 'quota',
  description: 'Limit',
  defaultValue: 5,
  min: 0,
  max: 10,
};
const child = { id: 'child', name: 'Child', parentId: 'blr' };
const add = { kind: 'tenant', tenant: child };
const define = { kind: 'definition', definition: setting };

describe('snapshot invariants', () => {
  it('resolves several generations, preserving zero, false and empty strings', () => {
    const next = applyChanges(seed, [
      add,
      { kind: 'tenant', tenant: { ...child, id: 'leaf', parentId: 'child' } },
      { kind: 'set', tenantId: 'global', key: 'support.region', value: '' },
      { kind: 'set', tenantId: 'northstar', key: 'booking.enabled', value: false },
      { kind: 'set', tenantId: 'child', key, value: 0 },
    ]);
    const resolver = new Resolver(next);
    expect(resolver.resolve('leaf', key)).toMatchObject({
      value: 0,
      source: 'child',
      inherited: true,
    });
    expect(resolver.resolve('leaf', 'booking.enabled')).toMatchObject({
      value: false,
      source: 'northstar',
    });
    expect(resolver.resolve('leaf', 'support.region')).toMatchObject({
      value: '',
      source: 'global',
    });
    const unset = { kind: 'unset', tenantId: 'child', key };
    const restored = applyChanges(next, [unset, unset, { ...unset, tenantId: 'blr' }]);
    expect(new Resolver(restored).resolve('leaf', key)).toMatchObject({
      value: 45,
      source: 'northstar',
    });
    expect(resolver.resolve('leaf', key).value).toBe(0);
  });
  it('allows earlier creations and last assignment in one batch at inclusive bounds', () => {
    const write = { kind: 'set', tenantId: child.id, key: setting.key, value: 0 };
    const next = applyChanges(seed, [define, add, write, { ...write, value: 10 }]);
    expect(next.version).toBe(2);
    expect(next.overrides.filter((o) => o.key === setting.key)).toHaveLength(1);
    expect(new Resolver(next).resolve(child.id, setting.key).value).toBe(10);
  });
  it('owns indexed data and freezes public definitions and new snapshots', () => {
    const snapshot = structuredClone(seed);
    const resolver = new Resolver(snapshot);
    Object.assign(snapshot.tenants[3], { parentId: 'global' });
    Object.assign(snapshot.definitions[0], { defaultValue: 999 });
    expect(resolver.resolve('global', key).value).toBe(60);
    expect(resolver.resolve('mum', key).value).toBe(45);
    expect(() => Object.assign(resolver.resolve('blr', key).definition, { min: -10 })).toThrow();
    const result = applyChanges(seed, [define]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.definitions)).toBe(true);
    expect(Object.isFrozen(result.definitions.at(-1))).toBe(true);
  });
  it.each([
    { min: 11 },
    { max: -1 },
    { min: '0' },
    { max: Infinity },
    { defaultValue: NaN },
    { defaultValue: '5' },
    { type: 'unknown' },
    { type: 'boolean', defaultValue: true },
    { type: 'string', defaultValue: 'x' },
    { description: 'x'.repeat(501) },
    { key: 'bad key' },
    { extra: 'untrusted' },
  ])('rejects invalid definitions %j', (patch) => {
    expect(() =>
      applyChanges(seed, [{ ...define, definition: { ...setting, ...patch } }]),
    ).toThrow();
  });
  it.each([null, undefined, '', NaN, -Infinity, -1, 181, false, [], {}])(
    'rejects numeric override %j',
    (value) => {
      expect(() => applyChanges(seed, [{ kind: 'set', tenantId: 'global', key, value }])).toThrow();
    },
  );
  it('rejects cycles, orphans, duplicates and references missing from snapshots', () => {
    for (const patch of [
      { tenants: [...seed.tenants, { ...child, parentId: 'child' }] },
      { tenants: [...seed.tenants, { ...child, parentId: 'lost' }] },
      { tenants: [...seed.tenants, seed.tenants[0]] },
      { tenants: [...seed.tenants, { ...child, parentId: null }] },
      { definitions: [...seed.definitions, seed.definitions[0]] },
      { overrides: [...seed.overrides, seed.overrides[0]] },
      { overrides: [{ ...seed.overrides[0], key: 'lost' }] },
      { overrides: [{ ...seed.overrides[0], tenantId: 'lost' }] },
    ])
      expect(() => new Resolver({ ...seed, ...patch })).toThrow();
  });
  it('rejects invalid and missing names, even without any definitions', () => {
    const r = new Resolver(seed);
    expect(() => r.resolve('lost', key)).toThrow('Tenant not found');
    expect(() => r.resolve('blr', 'lost')).toThrow('Setting not found');
    expect(() => r.resolve('blr', 'a/b')).toThrow('Invalid');
    expect(() => new Resolver({ ...seed, definitions: [], overrides: [] }).all('lost')).toThrow(
      'Tenant not found',
    );
  });
  it('rejects version overflow', () => {
    expect(() => applyChanges({ ...seed, version: Number.MAX_SAFE_INTEGER }, [define])).toThrow();
  });
});
