import { afterEach, expect, it, vi } from 'vitest';
import { initialRevision, seed } from '../src/core/model';
import { loadWorkspace } from '../web/src/workspace';
import { parseValue, publication, restoration, type Batch } from '../web/src/draft';
import { listenOptions, storageUrl } from '../src/server/options';

const first = initialRevision();
const second = { ...first, version: 2, parentVersion: 1, snapshot: { ...seed, version: 2 } };
const base = { snapshot: seed, history: [first] };
const newer = { snapshot: second.snapshot, history: [second, first] };
const draft: Batch = {
  base,
  reason: 'clear',
  changes: [
    { kind: 'set', tenantId: 'mum', key: 'support.region', value: parseValue('', 'string') },
  ],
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
  expect(publication(draft, base, 'review')).toEqual({
    expectedVersion: 1,
    reason: 'clear',
    previewToken: 'review',
    changes: [{ kind: 'set', tenantId: 'mum', key: 'support.region', value: '' }],
  });
  const changes = [{ kind: 'unset', tenantId: 'mum', key: 'support.region' }] as const;
  expect(publication({ ...draft, changes: [...changes] }, base, 'review')).toMatchObject({
    changes,
  });
  expect(() => publication(draft, newer, 'review')).toThrow('Configuration changed');
  expect(() => restoration(1, 2, 'restore', true, 'review')).toThrow('Configuration changed');
  expect(() => restoration(2, 2, 'restore', false, 'review')).toThrow('Confirm');
  expect(() =>
    publication(draft, { ...base, history: [{ ...first, timestamp: 'different' }] }, 'review'),
  ).toThrow('Configuration changed');
  expect(() => parseValue('', 'number')).toThrow('finite');
});
it('does not replace a newer view when a bounded history page has a different oldest row', async () => {
  const stalePage = [{ ...first, timestamp: 'different' }];
  const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(stalePage));
  vi.stubGlobal('fetch', mock);
  expect(await loadWorkspace(newer, new AbortController().signal)).toBe(newer);
  expect(mock).toHaveBeenCalledTimes(1);
});
it('keeps the preview on loopback and validates the port', () => {
  expect(listenOptions({})).toEqual({ host: '127.0.0.1', port: 4000 });
  expect(listenOptions({ PORT: '4099', HOST: '::1' })).toEqual({ port: 4099, host: '::1' });
  expect(() => listenOptions({ HOST: '0.0.0.0' })).toThrow();
  for (const PORT of ['0', '65536', 'abc', '1.1']) expect(() => listenOptions({ PORT })).toThrow();
});

it('forces demo mode to stay ephemeral and development-only', () => {
  expect(storageUrl({ DATABASE_URL: 'configured' }, true)).toBeUndefined();
  const DATABASE_URL = 'postgresql://localhost/configured';
  expect(storageUrl({ DATABASE_URL }, false)).toBe(DATABASE_URL);
  expect(() => storageUrl({ DATABASE_URL: 'configured' }, false)).toThrow('DATABASE_URL');
  for (const demo of [false, true])
    expect(() => storageUrl({ NODE_ENV: 'production' }, demo)).toThrow('development-only');
});
