import { afterEach, expect, it, vi } from 'vitest';
import { initialRevision, Resolver, seed } from '../src/core/model';
import { loadWorkspace, publication, type Draft } from '../web/src/workspace';
import { listenOptions, storageUrl } from '../src/server/options';

const first = initialRevision();
const second = { ...first, version: 2, parentVersion: 1, snapshot: { ...seed, version: 2 } };
const base = { snapshot: seed, history: [first] };
const newer = { snapshot: second.snapshot, history: [second, first] };
const draft: Draft = {
  base,
  tenant: 'mum',
  operation: { type: 'edit', setting: new Resolver(seed).resolve('mum', 'support.region') },
};
afterEach(() => {
  vi.unstubAllGlobals();
});

it('pins history to its revision and discards stale reads', async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(newer.history))
    .mockResolvedValueOnce(Response.json(second))
    .mockResolvedValueOnce(Response.json([first]));
  vi.stubGlobal('fetch', mock);
  const signal = new AbortController().signal;
  const result = await loadWorkspace(base, signal);
  expect(mock.mock.calls[1][0]).toBe('/api/revisions/2');
  expect(result).toEqual(newer);
  expect(await loadWorkspace(result, signal)).toBe(result);
  expect(mock).toHaveBeenCalledTimes(3);
});
it('refuses mismatched history and snapshots', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(newer.history))
      .mockResolvedValueOnce(Response.json(first)),
  );
  await expect(loadWorkspace(base, new AbortController().signal)).rejects.toThrow('Inconsistent');
});
it('binds drafts to the original tenant and version and supports empty strings', () => {
  const form = { value: '', reason: 'clear' };
  expect(publication(draft, base, form).body).toEqual({
    expectedVersion: 1,
    reason: 'clear',
    changes: [{ kind: 'set', tenantId: 'mum', key: 'support.region', value: '' }],
  });
  expect(publication(draft, base, { ...form, mode: 'inherit' }).body).toMatchObject({
    changes: [{ kind: 'unset', tenantId: 'mum', key: 'support.region' }],
  });
  expect(() => publication(draft, newer, form)).toThrow('Configuration changed');
  expect(() =>
    publication({ ...draft, operation: { type: 'rollback', target: 1 } }, newer, form),
  ).toThrow('Configuration changed');
  expect(() =>
    publication(draft, { ...base, history: [{ ...first, timestamp: 'different' }] }, form),
  ).toThrow('Configuration changed');
  expect(() =>
    publication({ ...draft, operation: { type: 'definition' } }, base, { ...form, type: 'number' }),
  ).toThrow('finite');
});
it('keeps the preview on loopback and validates the port', () => {
  expect(listenOptions({})).toEqual({ host: '127.0.0.1', port: 4000 });
  expect(listenOptions({ PORT: '4099', HOST: '::1' })).toEqual({ port: 4099, host: '::1' });
  expect(() => listenOptions({ HOST: '0.0.0.0' })).toThrow();
  for (const PORT of ['0', '65536', 'abc', '1.1']) expect(() => listenOptions({ PORT })).toThrow();
});

it('forces demo mode to stay ephemeral and development-only', () => {
  expect(storageUrl({ DATABASE_URL: 'configured' }, true)).toBeUndefined();
  expect(storageUrl({ DATABASE_URL: 'configured' }, false)).toBe('configured');
  for (const demo of [false, true])
    expect(() => storageUrl({ NODE_ENV: 'production' }, demo)).toThrow('development-only');
});
