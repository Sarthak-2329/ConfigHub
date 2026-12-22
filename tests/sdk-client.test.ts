import { it, expect, vi, afterEach } from 'vitest';
import { ConfigHubClient, ConfigHubError, type ConfigView } from '../src/client/sdk';
import { retryDelay } from '../src/client/sdk/transport';
import { offline, options, response, snapshot, start } from './sdk-fixture';

afterEach(() => {
  vi.useRealTimers();
});

it('validates before replacement, coalesces refreshes, pins typed falsy values and accepts a version reset', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response());
  const client = new ConfigHubClient({ ...options, fetcher, now: () => start });
  expect(client.status().state).toBe('uninitialized');
  expect(() => client.view().get('limit', 'number', 2)).toThrow('unavailable');
  const events: ConfigView[] = [];
  client.onUpdate(() => {
    throw new Error('observer failure');
  });
  const unsubscribe = client.onUpdate((view) => events.push(view));
  const first = client.refresh();
  expect(client.refresh()).toBe(first);
  await first;
  expect(fetcher).toHaveBeenCalledTimes(1);
  const before = client.view();
  expect(Object.isFrozen(before)).toBe(true);
  expect(before.get('empty', 'string', 'fallback')).toBe('');
  expect(before.get('flag', 'boolean', true)).toBe(false);
  expect(before.get('limit', 'number', 10)).toBe(0);
  expect(before.get('absent', 'number', 4)).toBe(4);
  expect(() => before.get('missing')).toThrow('missing-key');
  expect(() => before.get('limit', 'boolean', false)).toThrow('wrong-type');
  let release!: (value: Response) => void;
  fetcher.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const next = client.refresh();
  expect(new Headers(fetcher.mock.calls.at(-1)![1]!.headers).get('If-None-Match')).toBe(
    response().headers.get('etag'),
  );
  expect(client.view().version).toBe('z');
  release(
    response({ ...snapshot('a'), settings: [{ key: 'limit', type: 'string', value: 'zero' }] }),
  );
  await next;
  expect(before.get('limit')).toBe(0);
  expect(client.view().get('limit', 'string')).toBe('zero');
  expect(() => client.view().get('limit', 'number', 123)).toThrow('wrong-type');
  expect(() => client.view().get('flag')).toThrow('missing-key');
  expect(events.map((v) => v.version)).toEqual(['z', 'a']);
  unsubscribe();
  fetcher.mockResolvedValueOnce(response(snapshot('1')));
  await client.refresh();
  expect(events).toHaveLength(2);
  await client.close();
  expect(() => before.get('limit')).toThrow('closed');
});

it('never installs incomplete, mistyped, unsupported or foreign payloads', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response());
  const client = new ConfigHubClient({ ...options, now: () => start, fetcher });
  const listener = vi.fn();
  client.onUpdate(listener);
  await client.initialize();
  const next = snapshot('new');
  for (const bad of [
    { ...next, tenantId: 'other' },
    { ...next, identity: 'other' },
    { ...next, protocol: 2 },
    { ...next, version: 17 },
    { ...next, settings: [...next.settings, next.settings[0]] },
    { ...next, settings: [{ key: 'a', type: 'number', value: '1' }] },
    {
      ...next,
      settings: [
        { key: 'b', type: 'number', value: 1 },
        { key: 'c', type: 'string', value: null },
      ],
    },
    { ...next, settings: [{ key: 'bad key', type: 'number', value: 1 }] },
    { ...next, generatedAt: 'tomorrow' },
    { ...next, authorizedUntil: new Date(start - 1).toISOString() },
    { ...next, maxAgeMs: 9999999 },
    { ...next, extra: true },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json(bad, { headers: response(next).headers }));
    await expect(client.refresh()).rejects.toMatchObject({
      code: bad.protocol === 2 ? 'protocol' : 'invalid',
    });
    expect(client.view().version).toBe('z');
  }
  for (const res of [
    new Response('{"protocol":1,', { headers: response().headers }),
    new Response(JSON.stringify(next), { headers: response().headers }),
    response(next, start, 304),
  ]) {
    fetcher.mockResolvedValueOnce(res);
    await expect(client.refresh()).rejects.toMatchObject({ code: 'invalid' });
  }
  expect(listener).toHaveBeenCalledOnce();
  expect(client.view().get('flag')).toBe(false);
  await client.close();
});

it('handles interrupted bodies and length mismatches and preserves the previous validator', async () => {
  const broken = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('{'));
      c.error(new Error('disconnected'));
    },
  });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(new Response(broken, { headers: response().headers }))
    .mockResolvedValueOnce(
      new Response('{}', {
        headers: { 'content-length': '999', 'content-type': 'application/json' },
      }),
    )
    .mockResolvedValueOnce(response(snapshot(), start, 304));
  const client = new ConfigHubClient({
    ...options,
    now: () => start,
    fetcher,
    offline: { maxAgeMs: 50000 },
  });
  await client.initialize();
  for (let i = 0; i < 2; i++) {
    await expect(client.refresh()).rejects.toMatchObject({ code: 'network', retryable: true });
    expect(client.view().version).toBe('z');
    expect(client.status().state).toBe('offline');
  }
  await expect(client.refresh()).resolves.toBe(false);
  expect(client.status().state).toBe('fresh');
  await client.close();
});

it('respects Retry-After, applies exponential jitter once, then resets on success', async () => {
  vi.useFakeTimers({ now: start });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(offline)
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockImplementationOnce(async () => response(snapshot(), Date.now()))
    .mockImplementationOnce(offline);
  const errors: ConfigHubError[] = [];
  const client = new ConfigHubClient({
    ...options,
    sync: 'poll',
    now: Date.now,
    random: () => 0,
    pollMs: 4000,
    fetcher,
    onError: (e) => errors.push(e),
  });
  await expect(client.initialize()).rejects.toMatchObject({ code: 'network' });
  expect(client.status().retryInMs).toBe(250);
  await vi.advanceTimersByTimeAsync(250);
  expect(client.status().retryInMs).toBe(2000);
  await vi.advanceTimersByTimeAsync(1999);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(client.status().retryInMs).toBe(1000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(client.view().version).toBe('z');
  await vi.advanceTimersByTimeAsync(4000);
  expect(client.status().retryInMs).toBe(250);
  expect(client.status().state).toBe('unavailable');
  expect(errors.map((e) => e.code)).toEqual(['network', 'rate-limit', 'server', 'network']);
  expect(JSON.stringify(errors)).not.toContain(options.apiKey);
  expect(retryDelay(0, () => 0.5)).toBe(375);
  expect(retryDelay(40, () => 1)).toBe(30000);
  expect(retryDelay(40, () => 0, 80000)).toBe(60000);
  await client.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('caps HTTP-date delays and stops automatic retries on permanent errors', async () => {
  vi.useFakeTimers({ now: start });
  for (const res of [
    new Response(null, { status: 400 }),
    new Response(null, { status: 401 }),
    new Response(null, { status: 403 }),
    Response.json({ ...snapshot(), protocol: 9 }),
  ]) {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 503,
          headers: { 'retry-after': new Date(Date.now() + 90000).toUTCString() },
        }),
      )
      .mockResolvedValueOnce(res);
    const client = new ConfigHubClient({ ...options, sync: 'poll', now: Date.now, fetcher });
    await expect(client.initialize()).rejects.toMatchObject({ retryAfterMs: 60000 });
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    await client.close();
  }
});
it('cancels timed out requests and cannot commit late completions after close', async () => {
  vi.useFakeTimers({ now: start });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
  const client = new ConfigHubClient({
    ...options,
    sync: 'poll',
    now: Date.now,
    random: () => 0,
    timeoutMs: 500,
    fetcher,
  });
  const first = expect(client.initialize()).rejects.toMatchObject({ code: 'timeout' });
  await vi.advanceTimersByTimeAsync(500);
  await first;
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  let release!: (value: Response) => void;
  fetcher.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(250);
  const second = expect(client.refresh()).rejects.toMatchObject({ code: 'closed' });
  await client.close();
  await second;
  release(response());
  await vi.advanceTimersByTimeAsync(60000);
  expect(client.status().state).toBe('closed');
  expect(vi.getTimerCount()).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it('rejects ambiguous origins, credential URLs and invalid synchronization options', () => {
  for (const extra of [
    { baseUrl: 'http://example.org' },
    { baseUrl: 'https://example.org/?token=bad' },
    { baseUrl: 'https://user:password@example.org' },
    { tenantId: 'a/b' },
    { apiKey: '' },
    { timeoutMs: 0 },
    { pollMs: NaN },
    { streamIdleMs: -1 },
  ])
    expect(() => new ConfigHubClient({ ...options, ...extra })).toThrow('options');
});

it('requires a prior validated body for a 304 and accepts changed content after a version collision', async () => {
  const recreated = {
    ...snapshot(),
    settings: [{ key: 'flag', value: true, type: 'boolean' as const }],
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response(snapshot(), start, 304))
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response(recreated))
    .mockResolvedValueOnce(response(recreated, start, 304));
  const client = new ConfigHubClient({ ...options, now: () => start, fetcher });
  await expect(client.initialize()).rejects.toMatchObject({ code: 'invalid' });
  expect(() => client.view()).toThrow('unavailable');
  await client.refresh();
  const pinned = client.view();
  await expect(client.refresh()).resolves.toBe(true);
  expect(client.view().get('flag')).toBe(true);
  expect(pinned.get('flag')).toBe(false);
  await expect(client.refresh()).resolves.toBe(false);
  await client.close();
});

it('keeps a failed-closed grant blocked until a successful check even after a second malformed response', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response())
    .mockImplementationOnce(offline)
    .mockResolvedValueOnce(Response.json({ protocol: 8 }))
    .mockResolvedValueOnce(response(snapshot(), start, 304));
  const client = new ConfigHubClient({ ...options, now: () => start, fetcher });
  await client.initialize();
  const pinned = client.view();
  await expect(client.refresh()).rejects.toMatchObject({ code: 'network' });
  await expect(client.refresh()).rejects.toMatchObject({ code: 'protocol' });
  expect(() => pinned.get('flag')).toThrow('unavailable');
  await client.refresh();
  expect(client.view().get('flag')).toBe(false);
  await client.close();
});
