import { vi, it, afterEach, expect } from 'vitest';
import { ConfigHubClient, MemoryCache } from '../src/client/sdk';
import { options, response, snapshot, start } from './sdk-fixture';

afterEach(() => {
  vi.useRealTimers();
});

function harness(cache = new MemoryCache()) {
  vi.useFakeTimers({ now: start });
  let latest = snapshot();
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  let deny: Promise<Response> | undefined;
  const send = (frame: string) => streams.at(-1)!.enqueue(new TextEncoder().encode(frame));
  const hint = (n: number) => send('id: ' + n + '\r\ndata: ' + n + '\r\n\r\n');
  const get = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
    const unchanged =
      new Headers(init?.headers).get('If-None-Match') === response(latest).headers.get('etag');
    return response(latest, Date.now(), unchanged ? 304 : 200);
  });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (!String(url).endsWith('/api/stream')) return get(url, init);
    if (deny) return deny;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          streams.push(c);
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  const client = new ConfigHubClient({
    ...options,
    cache,
    offline: { maxAgeMs: 60000 },
    sync: 'sse',
    pollMs: 2000,
    streamIdleMs: 3000,
    now: Date.now,
    random: () => 0,
    fetcher,
  });
  const events = vi.fn();
  client.onUpdate(events);
  return {
    client,
    events,
    fetcher,
    streams,
    get,
    hint,
    send,
    deny(res: Promise<Response>) {
      deny = res;
    },
    change() {
      latest = snapshot('a');
    },
  };
}
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

it('uses authenticated hints, coalesces bursts and does not apply old or duplicate events as data', async () => {
  const { client, events, fetcher, get, hint, change, send } = harness();
  await client.initialize();
  await advance();
  hint(1);
  await advance(2);
  expect(client.status().stream).toBe('connected');
  expect(get).toHaveBeenCalledTimes(2);
  send(': heartbeat\n\n');
  hint(1);
  hint(1);
  await advance(2);
  expect(get).toHaveBeenCalledTimes(2);
  change();
  hint(2);
  hint(3);
  hint(4);
  await advance(2);
  expect(get).toHaveBeenCalledTimes(3);
  expect(client.view().version).toBe('a');
  hint(1);
  await advance(2);
  expect(events).toHaveBeenCalledTimes(2);
  expect(client.view().version).toBe('a');
  for (const [url, init] of fetcher.mock.calls) {
    expect(url).not.toContain(options.apiKey);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + options.apiKey);
    expect(init?.redirect).toBe('error');
  }
  await client.close();
  expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
it('recovers lost notifications by polling and detects idle streams even with successful GETs', async () => {
  const { client, hint, change, streams } = harness();
  await client.initialize();
  await advance();
  hint(1);
  await advance(2);
  change();
  await advance(2000);
  expect(client.view().version).toBe('a');
  await advance(998);
  expect(client.status()).toMatchObject({ stream: 'disconnected', streamError: 'timeout' });
  await advance(250);
  expect(streams).toHaveLength(2);
  hint(2);
  await advance(2);
  expect(client.status()).toMatchObject({ state: 'fresh', stream: 'connected' });
  await client.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('revalidates after EOF and reconnect even if the first hint is identical', async () => {
  const { client, streams, hint, get, change } = harness();
  await client.initialize();
  await advance();
  hint(1);
  await advance(2);
  streams[0].close();
  await advance(2);
  expect(get).toHaveBeenCalledTimes(3);
  change();
  await advance(248);
  expect(streams).toHaveLength(2);
  hint(1);
  await advance(2);
  expect(get).toHaveBeenCalledTimes(4);
  expect(client.view().version).toBe('a');
  await client.close();
});
it('rechecks once when hints arrive during a slow refresh', async () => {
  const { client, hint, change, get } = harness();
  await client.initialize();
  await advance();
  hint(1);
  await advance(2);
  let release!: (res: Response) => void;
  get.mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = r;
      }),
  );
  const pending = client.refresh();
  change();
  hint(8);
  hint(9);
  await advance(1);
  expect(get).toHaveBeenCalledTimes(3);
  release(response(snapshot(), Date.now(), 304));
  await pending;
  await advance(2);
  expect(get).toHaveBeenCalledTimes(4);
  expect(client.view().version).toBe('a');
  await client.close();
});
it('a denied stream cancels an outstanding download and invalidates even pinned readers and disk data', async () => {
  const cache = new MemoryCache();
  const writes = vi.spyOn(cache, 'write');
  const { client, events, streams, hint, deny, get } = harness(cache);
  await client.initialize();
  await advance();
  hint(1);
  await advance(2);
  const pinned = client.view();
  streams[0].close();
  await advance(2);
  let rejectStream!: (res: Response) => void;
  deny(
    new Promise((r) => {
      rejectStream = r;
    }),
  );
  await advance(248);
  let release!: (res: Response) => void;
  get.mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = r;
      }),
  );
  const failure = expect(client.refresh()).rejects.toMatchObject({ code: 'unauthorized' });
  rejectStream(new Response(null, { status: 403 }));
  await advance(2);
  await failure;
  expect(client.status().state).toBe('unauthorized');
  expect(() => pinned.get('limit')).toThrow('unauthorized');
  expect(await cache.read(writes.mock.calls[0][0])).toBeNull();
  release(response(snapshot('late'), Date.now()));
  await advance(30000);
  expect(events).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  await client.close();
});

it('waits out a stream rate limit and serializes revocation after an unfinished cache write', async () => {
  const cache = new MemoryCache();
  const original = cache.write.bind(cache);
  let denied!: (r: Response) => void;
  let release!: () => void;
  const writes = vi.spyOn(cache, 'write');
  const { client, hint, streams, deny, fetcher } = harness(cache);
  await client.initialize();
  await advance();
  hint(1);
  await advance(2);
  deny(Promise.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '1' } })));
  streams[0].close();
  await advance(250);
  expect(client.status()).toMatchObject({ streamError: 'rate-limit', retryInMs: 1000 });
  const attempts = fetcher.mock.calls.length;
  deny(
    new Promise((r) => {
      denied = r;
    }),
  );
  await advance(999);
  expect(fetcher).toHaveBeenCalledTimes(attempts);
  await advance(1);
  writes.mockImplementationOnce(async (key, entry) => {
    await new Promise<void>((r) => {
      release = r;
    });
    await original(key, entry);
  });
  const pending = expect(client.refresh()).rejects.toMatchObject({ code: 'unauthorized' });
  await advance(1);
  denied(new Response(null, { status: 401 }));
  await advance(1);
  expect(client.status().state).toBe('unauthorized');
  expect(() => client.view()).toThrow('unauthorized');
  release();
  await pending;
  await client.close();
  expect(await cache.read(writes.mock.calls[0][0])).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
