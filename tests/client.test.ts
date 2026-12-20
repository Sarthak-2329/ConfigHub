import { afterEach, expect, it, vi } from 'vitest';
import { ConfigClient } from '../src/client/config-client';
import { seed } from '../src/core/model';

afterEach(() => {
  vi.useRealTimers();
});

it('coalesces syncs, ignores older snapshots and keeps valid views on failures', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...seed, version: 2 }))
    .mockResolvedValueOnce(Response.json(seed))
    .mockResolvedValueOnce(Response.json({ ...seed, version: 2, overrides: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ ...seed, version: 3, overrides: [{ ...seed.overrides[0], value: false }] }),
    )
    .mockResolvedValueOnce(
      Response.json({ ...seed, version: 4, tenants: seed.tenants.filter((t) => t.id !== 'mum') }),
    )
    .mockResolvedValueOnce(Response.json({ ...seed, version: '5' }));
  const client = new ConfigClient('http://test/', 'mum', fetcher);
  expect(() => client.view()).toThrow('No configuration');
  const pending = client.sync();
  expect(client.sync()).toBe(pending);
  await expect(pending).resolves.toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(client.sync()).resolves.toBe(false);
  await expect(client.sync()).resolves.toBe(false);
  for (let i = 0; i < 4; i++) await expect(client.sync()).rejects.toThrow();
  expect(client.view().version).toBe(2);
  expect(client.view().get('booking.cutoffMinutes')).toBe(45);
  expect(Object.isFrozen(client.view())).toBe(true);
});

it('polls immediately, retries after failure and stops until restarted', async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json(seed))
    .mockResolvedValueOnce(Response.json({ ...seed, version: 2 }));
  const client = new ConfigClient('http://test', 'blr', fetcher);
  for (const ms of [0, -1, 1.1, NaN, Infinity, 2147483648])
    expect(() => client.startPolling(ms)).toThrow();
  client.startPolling(50);
  client.startPolling(50);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(50);
  expect(client.version).toBe(1);
  client.close();
  client.close();
  await vi.advanceTimersByTimeAsync(500);
  expect(fetcher).toHaveBeenCalledTimes(2);
  client.startPolling();
  await vi.advanceTimersByTimeAsync(0);
  expect(client.version).toBe(2);
  client.close();
});

it('ignores late completion after close, even if fetch ignores abort', async () => {
  vi.useFakeTimers();
  let complete!: (value: Response) => void;
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    )
    .mockResolvedValueOnce(Response.json(seed));
  const client = new ConfigClient('http://test', 'blr', fetcher);
  client.startPolling(10);
  const old = client.sync();
  await vi.advanceTimersByTimeAsync(100);
  expect(fetcher).toHaveBeenCalledTimes(1);
  client.close();
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await client.sync();
  complete(Response.json({ ...seed, version: 3 }));
  await expect(old).rejects.toThrow();
  expect(client.version).toBe(1);
});
