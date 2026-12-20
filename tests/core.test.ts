import { describe, it, expect } from 'vitest';
import { applyChanges, Resolver, seed } from '../src/core/model';
describe('hierarchical resolution', () => {
  it('prefers the closest override and falls back to inherited configuration', () => {
    const r = new Resolver(seed);
    expect(r.resolve('blr', 'booking.cutoffMinutes').value).toBe(30);
    expect(r.resolve('mum', 'booking.cutoffMinutes').value).toBe(45);
    expect(r.resolve('global', 'booking.cutoffMinutes').value).toBe(60);
  });
  it('reveals parent value after deleting an override', () => {
    const next = applyChanges(seed, [
      { kind: 'unset', tenantId: 'blr', key: 'booking.cutoffMinutes' },
    ]);
    expect(new Resolver(next).resolve('blr', 'booking.cutoffMinutes').value).toBe(45);
    expect(new Resolver(seed).resolve('blr', 'booking.cutoffMinutes').value).toBe(30);
  });
  it('updates only dependent children and preserves explicit overrides', () => {
    const next = applyChanges(seed, [
      { kind: 'set', tenantId: 'northstar', key: 'booking.cutoffMinutes', value: 55 },
    ]);
    const r = new Resolver(next);
    expect(r.resolve('blr', 'booking.cutoffMinutes').value).toBe(30);
    expect(r.resolve('mum', 'booking.cutoffMinutes').value).toBe(55);
  });
  it('rejects invalid atomic batch without mutating the input', () => {
    const before = structuredClone(seed);
    expect(() =>
      applyChanges(seed, [
        { kind: 'set', tenantId: 'blr', key: 'booking.cutoffMinutes', value: 20 },
        { kind: 'set', tenantId: 'blr', key: 'booking.cutoffMinutes', value: 999 },
      ]),
    ).toThrow();
    expect(seed).toEqual(before);
  });
  it('preserves falsy overrides', () => {
    const n = applyChanges(seed, [
      { kind: 'set', tenantId: 'blr', key: 'booking.enabled', value: false },
    ]);
    expect(new Resolver(n).resolve('blr', 'booking.enabled').value).toBe(false);
  });
  it('disallows unknown parents', () =>
    expect(() =>
      applyChanges(seed, [
        { kind: 'tenant', tenant: { id: 'bad', name: 'Bad', parentId: 'missing' } },
      ]),
    ).toThrow());
});
