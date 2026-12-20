import { it, expect, vi } from 'vitest';
import { createApp } from '../src/server/app';
import { VersionStream } from '../src/server/stream';
import { MemoryStore } from '../src/persistence/memory';
import { EventEmitter, once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Response as ExpressResponse } from 'express';

async function subscribe(base: string, last?: string) {
  const response = await fetch(base + '/api/stream', {
    signal: AbortSignal.timeout(4000),
    headers: last ? { 'Last-Event-ID': last } : undefined,
  });
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    async expectVersion(version: number) {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Stream ended early');
        buffer += value;
      }
      const end = buffer.indexOf('\n\n');
      expect(buffer.slice(0, end)).toBe(`id: ${version}\ndata: {"latestVersion":${version}}`);
      buffer = buffer.slice(end + 2);
    },
    cancel: () => reader.cancel(),
  };
}

it('streams the initial head, successful commits and rollback, then catches up on reconnect', async () => {
  const store = new MemoryStore();
  const stream = new VersionStream(store);
  const http = createApp(store, stream).listen(0, '127.0.0.1');
  await once(http, 'listening');
  const base = 'http://127.0.0.1:' + (http.address() as AddressInfo).port;
  const post = async (path: string, body: object) =>
    (
      await fetch(base + '/api/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).status;
  const change = { kind: 'set', tenantId: 'northstar', key: 'booking.cutoffMinutes', value: 70 };
  const body = { expectedVersion: 1, reason: 'SSE test', changes: [change] };
  try {
    const client = await subscribe(base);
    await client.expectVersion(1);
    expect(await post('changes', { ...body, changes: [change, null] })).toBe(400);
    expect(await post('changes', body)).toBe(201);
    await client.expectVersion(2);
    expect(await post('changes', body)).toBe(409);
    expect(await post('rollback/1', { expectedVersion: 2, reason: 'restore' })).toBe(201);
    await client.expectVersion(3);
    await client.cancel();
    expect(await post('changes', { ...body, expectedVersion: 3 })).toBe(201);
    const reconnect = await subscribe(base, '3');
    await reconnect.expectVersion(4);
    await reconnect.cancel();
  } finally {
    stream.close();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
});

function response() {
  return Object.assign(new EventEmitter(), {
    set: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(() => true),
    destroy: vi.fn(),
    end: vi.fn(),
  });
}
it('shares one fallback poll and cleans up disconnected and shutting down streams', async () => {
  vi.useFakeTimers();
  const store = new MemoryStore();
  const latest = vi.spyOn(store, 'latestVersion');
  const stream = new VersionStream(store);
  const a = response(),
    b = response();
  try {
    stream.connect(a as unknown as ExpressResponse);
    stream.connect(b as unknown as ExpressResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(latest).toHaveBeenCalledTimes(2);
    latest.mockResolvedValue(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(latest).toHaveBeenCalledTimes(3);
    expect(a.write).toHaveBeenLastCalledWith(expect.stringContaining('id: 3'));
    a.emit('close');
    stream.publish(4);
    stream.publish(2);
    expect(a.write).toHaveBeenCalledTimes(2);
    expect(b.write).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(13000);
    expect(b.write).toHaveBeenLastCalledWith(': heartbeat\n\n');
    stream.close();
    expect(a.end).not.toHaveBeenCalled();
    expect(b.end).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stream.close();
    vi.useRealTimers();
  }
});
it('does not write after disconnect during a failed storage read', async () => {
  vi.useFakeTimers();
  const store = new MemoryStore();
  vi.spyOn(store, 'latestVersion').mockRejectedValue(new Error('offline'));
  const stream = new VersionStream(store);
  const client = response();
  try {
    stream.connect(client as unknown as ExpressResponse);
    client.emit('close');
    await vi.advanceTimersByTimeAsync(16000);
    expect(client.write).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stream.close();
    vi.useRealTimers();
  }
});

it('closes a backpressured socket and releases both timers', async () => {
  vi.useFakeTimers();
  const stream = new VersionStream(new MemoryStore());
  const slow = response();
  slow.write.mockReturnValue(false);
  slow.destroy.mockImplementation(() => slow.emit('close'));
  try {
    stream.connect(slow as unknown as ExpressResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(slow.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stream.close();
    vi.useRealTimers();
  }
});
