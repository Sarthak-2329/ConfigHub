import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { vi, it, expect } from 'vitest';
import { MemoryCache, FileCache, ConfigHubClient } from '../src/client/sdk';
import { offline, options, response, snapshot, start } from './sdk-fixture';
import { encodeCache } from '../src/client/sdk/cache';
import { validator } from '../src/client/sdk/protocol';

const fault = vi.hoisted(() => ({ interrupt: false }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    rename: async (...args: Parameters<typeof fs.rename>) => {
      if (fault.interrupt) throw new Error('rename interrupted');
      return fs.rename(...args);
    },
  };
});

async function seed(cache: MemoryCache | FileCache, data = snapshot()) {
  const client = new ConfigHubClient({
    ...options,
    now: () => start,
    cache,
    fetcher: async () => response(data),
  });
  await client.initialize();
  await client.close();
}
const policy = { maxAgeMs: 60000 };

it('requires explicit offline policy and never renews age on restart or a failed check', async () => {
  const cache = new MemoryCache();
  let now = start;
  const connect = (enabled = true) =>
    new ConfigHubClient({
      ...options,
      now: () => now,
      cache,
      fetcher: offline,
      offline: enabled ? policy : undefined,
    });
  const cold = connect();
  await expect(cold.initialize()).rejects.toMatchObject({ code: 'network' });
  expect(() => cold.view().get('limit', 'number', 2)).toThrow('unavailable');
  await cold.close();
  await seed(cache);
  const strict = connect(false);
  await expect(strict.initialize()).rejects.toMatchObject({ code: 'network' });
  expect(strict.status().state).toBe('unavailable');
  await strict.close();
  now += 35000;
  const allowed = connect();
  await allowed.initialize();
  expect(allowed.status()).toMatchObject({ ageMs: 35000, state: 'offline' });
  const pinned = allowed.view();
  expect(pinned.get('limit')).toBe(0);
  now += 25000;
  expect(() => pinned.get('limit')).toThrow('unavailable');
  expect(allowed.status().state).toBe('unavailable');
  await allowed.close();
  const expired = connect();
  await expect(expired.initialize()).rejects.toMatchObject({ code: 'network' });
  await expired.close();
});

it('renews on authenticated 304 only, respects server age and expires pinned views independently', async () => {
  const cache = new MemoryCache();
  let now = start;
  await seed(cache);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => response(snapshot(), now, 304));
  const client = new ConfigHubClient({
    ...options,
    now: () => now,
    cache,
    fetcher,
    offline: { maxAgeMs: 999999 },
  });
  now += 16000;
  await client.initialize();
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('If-None-Match')).toBe(
    validator(snapshot()),
  );
  const pinned = client.view();
  now += 30000;
  expect(client.status().state).toBe('stale');
  await expect(client.refresh()).resolves.toBe(false);
  expect(client.status()).toMatchObject({ state: 'fresh', ageMs: 0 });
  now += 90000;
  expect(() => pinned.get('flag')).toThrow('unavailable');
  expect(client.view().get('flag')).toBe(false);
  now += 30000;
  expect(client.status().state).toBe('unavailable');
  await client.close();
});

it('rejects clock rollback on startup, elapsed authorization and inconsistent signed records', async () => {
  const cache = new MemoryCache();
  const capture = vi.spyOn(cache, 'write');
  const data = { ...snapshot(), authorizedUntil: new Date(start + 10000).toISOString() };
  await seed(cache, data);
  const [key, original] = capture.mock.calls[0];
  const sign = (serverTime: number) =>
    encodeCache(
      { snapshot: data, etag: validator(data), validatedAt: start, serverTime },
      key,
      options.apiKey,
    );
  for (const [raw, now] of [
    [original, start - 1],
    [original, start + 10000],
    [sign(start - 1), start],
    [sign(start + 9000), start],
    ['{truncated', start],
    [original.replace('30000', '30001'), start],
    [
      encodeCache(
        {
          snapshot: { ...data, protocol: 2 as 1 },
          etag: validator(data),
          validatedAt: start,
          serverTime: start,
        },
        key,
        options.apiKey,
      ),
      start,
    ],
  ] as const) {
    await cache.write(key, raw);
    const client = new ConfigHubClient({
      ...options,
      cache,
      offline: policy,
      now: () => now,
      fetcher: offline,
    });
    await expect(client.initialize()).rejects.toMatchObject({ code: 'network' });
    expect(client.status()).toMatchObject({ state: 'unavailable', cacheError: true });
    expect(await cache.read(key)).toBeNull();
    await client.close();
  }
});
it('does not extend a grant on a running clock rollback', async () => {
  let wall = start,
    tick = 0;
  const data = { ...snapshot(), authorizedUntil: new Date(start + 10000).toISOString() };
  const client = new ConfigHubClient({
    ...options,
    offline: policy,
    now: () => wall,
    monotonic: () => tick,
    fetcher: async () => response(data),
  });
  await client.initialize();
  wall -= 80000;
  tick += 10000;
  expect(() => client.view()).toThrow('unavailable');
  await client.close();
});

it('isolates origins, credentials and tenants even if a record is copied, and clears on denial', async () => {
  const cache = new MemoryCache();
  const capture = vi.spyOn(cache, 'write');
  await seed(cache);
  const [key, raw] = capture.mock.calls[0];
  const read = vi.spyOn(cache, 'read');
  const keys = new Set([key]);
  for (const changes of [
    { baseUrl: 'https://alt.test' },
    { apiKey: 'x'.repeat(43) },
    { tenantId: 'northstar' },
  ]) {
    for (let i = 0; i < 2; i++) {
      const client = new ConfigHubClient({
        ...options,
        ...changes,
        cache,
        offline: policy,
        now: () => start,
        fetcher: offline,
      });
      await expect(client.initialize()).rejects.toMatchObject({ code: 'network' });
      const id = read.mock.calls.at(-1)![0];
      keys.add(id);
      if (i === 0) await cache.write(id, raw);
      else expect(client.status().cacheError).toBe(true);
      await client.close();
    }
  }
  expect(keys.size).toBe(4);
  for (const status of [401, 403]) {
    await cache.write(key, raw);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(offline)
      .mockResolvedValueOnce(new Response(null, { status }));
    const client = new ConfigHubClient({
      ...options,
      cache,
      offline: policy,
      now: () => start,
      fetcher,
    });
    await client.initialize();
    const pinned = client.view();
    await expect(client.refresh()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(() => pinned.get('unknown', 'boolean', true)).toThrow('unauthorized');
    await expect(client.refresh()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(await cache.read(key)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    await client.close();
  }
});

it('retains the last complete file after an interrupted replacement and reports the fault', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'confighub-file-'));
  try {
    const cache = new FileCache(dir);
    await seed(cache);
    const [path] = await readdir(dir);
    const file = join(dir, path);
    const raw = await readFile(file, 'utf8');
    expect(raw).not.toContain(options.apiKey);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o077).toBe(0);
    const restarted = new ConfigHubClient({
      ...options,
      cache: new FileCache(dir),
      now: () => start + 5000,
      offline: policy,
      fetcher: offline,
    });
    await restarted.initialize();
    expect(restarted.view().version).toBe('z');
    expect(restarted.status()).toMatchObject({ state: 'offline', ageMs: 5000 });
    await restarted.close();
    fault.interrupt = true;
    const client = new ConfigHubClient({
      ...options,
      cache,
      now: () => start,
      fetcher: async () => response(snapshot('new')),
    });
    await client.initialize();
    expect(client.view().version).toBe('new');
    expect(client.status().cacheError).toBe(true);
    expect(await readFile(file, 'utf8')).toBe(raw);
    expect(await readdir(dir)).toEqual([path]);
    fault.interrupt = false;
    await client.refresh();
    expect(await readFile(file, 'utf8')).not.toBe(raw);
    await client.close();
  } finally {
    fault.interrupt = false;
    await rm(dir, { recursive: true, force: true });
  }
});
