import { strict as assert } from 'node:assert';
import { cpus, release } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { ConfigHubClient } from '../src/client/sdk/index.js';
import { exampleHost } from './sdk-host.js';

const rounds = 20;
const host = await exampleHost();
const { baseUrl, apiKey, tenantId } = host;
console.log(process.platform, release(), process.arch, cpus()[0]?.model, process.version);
async function retrieve(tag?: string) {
  const begin = performance.now();
  const res = await fetch(baseUrl + '/api/sdk/v1/tenants/mum/snapshot', {
    headers: {
      Authorization: 'Bearer ' + apiKey,
      ...(tag && { 'If-None-Match': tag }),
    },
  });
  const body = await res.arrayBuffer();
  const ms = performance.now() - begin;
  const etag = res.headers.get('etag');
  assert(etag);
  return { status: res.status, etag, bytes: body.byteLength, ms };
}
async function compare(count: number) {
  const warm = await retrieve();
  assert.equal(warm.status, 200);
  let tag = warm.etag;
  for (const group of ['full', 'unchanged', 'changed']) {
    const samples: number[] = [];
    let bytes = 0;
    for (let i = 0; i < rounds; i++) {
      if (group === 'changed') await host.change(i % 2 ? 45 : 55);
      const result = await retrieve(group === 'full' ? undefined : tag);
      assert.equal(result.status, group === 'unchanged' ? 304 : 200);
      assert.equal(result.bytes, group === 'unchanged' ? 0 : warm.bytes);
      tag = result.etag;
      bytes += result.bytes;
      samples.push(result.ms);
    }
    samples.sort((a, b) => a - b);
    const median = (samples[rounds / 2 - 1] + samples[rounds / 2]) / 2;
    console.log(count, group, {
      rounds,
      bytes,
      each: bytes / rounds,
      medianMs: +median.toFixed(2),
    });
  }
}
async function live() {
  let changedAt = 0;
  function participant(sync: 'poll' | 'sse', pollMs: number) {
    const stats = {
      full: 0,
      unchanged: 0,
      streams: 0,
      snapshotBytes: 0,
      streamBytes: 0,
      delayMs: 0,
    };
    const fetcher: typeof fetch = async (url, init) => {
      const res = await fetch(url, init);
      if (res.status === 304) {
        stats.unchanged++;
        return res;
      }
      assert.equal(res.status, 200);
      if (String(url).endsWith('/stream')) {
        stats.streams++;
        const stream = res.body!.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, c) {
              stats.streamBytes += chunk.byteLength;
              c.enqueue(chunk);
            },
          }),
        );
        return new Response(stream, { headers: res.headers });
      }
      stats.full++;
      const body = await res.arrayBuffer();
      stats.snapshotBytes += body.byteLength;
      return new Response(body, { headers: res.headers });
    };
    const client = new ConfigHubClient({ baseUrl, apiKey, tenantId, sync, pollMs, fetcher });
    client.onUpdate((view) => {
      if (view.get('booking.cutoffMinutes', 'number') === 55)
        stats.delayMs = +(performance.now() - changedAt).toFixed(2);
    });
    return { client, stats };
  }
  const poll = participant('poll', 200);
  const sse = participant('sse', 2000);
  const both = [poll.client, sse.client];
  const begin = performance.now();
  try {
    await Promise.all(both.map((client) => client.initialize()));
    while (sse.stats.unchanged === 0) {
      if (performance.now() - begin > 3000)
        throw new Error('Timed out waiting for initial stream check');
      await wait(5);
    }
    await wait(500);
    changedAt = performance.now();
    await host.change(55);
    await wait(1900);
    for (const client of both) assert.equal(client.view().get('booking.cutoffMinutes'), 55);
  } finally {
    await Promise.all(both.map((client) => client.close()));
  }
  assert(poll.stats.delayMs > 0 && sse.stats.delayMs > 0);
  console.log(
    'live ms',
    Math.round(performance.now() - begin),
    'change at ms',
    Math.round(changedAt - begin),
  );
  console.log('poll', poll.stats, 'sse', sse.stats);
}
try {
  let count = host.count;
  for (const target of [5, 50, 500]) {
    while (count < target) {
      const size = Math.min(100, target - count);
      await host.publish(
        Array.from({ length: size }, (_, i) => ({
          kind: 'definition',
          definition: {
            key: 'experiment.flag.' + String(count + i).padStart(3, '0'),
            type: 'boolean',
            defaultValue: false,
            description: 'Synthetic flag',
          },
        })),
      );
      count += size;
    }
    await compare(count);
    if (count === 50) await live();
    if (count === 50) await host.change(45);
  }
} finally {
  await host.stop();
}
