import { expect, describe, it, vi } from 'vitest';
import { ConfigHubClient, MemoryCache } from '../src/client/sdk';
import { MemoryStore } from '../src/persistence/memory';
import type { Store } from '../src/application/store';
import { sdkServer } from './sdk-server';
import { database, url } from './database';
import { headers } from './session';
import { decode, fingerprint, sha256, validator, entityTag } from '../src/client/sdk/protocol';

async function exercise(store: Store, reader?: Store) {
  const s = await sdkServer(store, reader);
  const path = s.baseUrl + '/api/sdk/v1/tenants/';
  const get = (id = 'mum', tag = '', key = s.credential.token) =>
    fetch(path + id + '/snapshot', {
      headers: { Authorization: 'Bearer ' + key, ...(tag && { 'If-None-Match': tag }) },
    });
  try {
    const first = await get();
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect(first.headers.get('vary')).toContain('Authorization');
    const wire = await first.text();
    expect(entityTag(wire)).toBe(first.headers.get('etag'));
    const snapshot = decode(JSON.parse(wire), 'mum', fingerprint(sha256(s.credential.token)));
    const tag = validator(snapshot);
    expect(first.headers.get('etag')).toBe(tag);
    expect(snapshot.settings[0]).toEqual({
      key: 'booking.cutoffMinutes',
      type: 'number',
      value: 45,
    });
    expect(JSON.stringify(snapshot)).not.toMatch(
      /global|horizon|northstar|author"|revision|binding/,
    );
    expect(snapshot.version).toHaveLength(64);
    const same = await get('mum', '"older", W/' + tag);
    expect(same.status).toBe(304);
    expect(same.headers.get('etag')).toBe(tag);
    expect(same.headers.get('confighub-validated-at')).toBeTruthy();
    expect(await same.text()).toBe('');
    expect((await get('mum', '*')).status).toBe(304);
    expect((await get('horizon', tag)).status).toBe(403);
    expect(
      (await fetch(path + 'mum/snapshot', { headers: { ...headers, 'If-None-Match': tag } }))
        .status,
    ).toBe(403);
    expect((await fetch(path + 'mum/snapshot', { headers: { 'If-None-Match': tag } })).status).toBe(
      401,
    );
    const other = await s.issue();
    expect((await get('mum', tag, other.token)).status).toBe(200);
    await s.change('horizon', 12);
    expect((await get('mum', tag)).status).toBe(304);
    expect(await (await get()).json()).toEqual(snapshot);
    await s.change('northstar', 0);
    const changed = await get('mum', tag);
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(tag);
    expect((await changed.json()).settings[0].value).toBe(0);
    await s.change('mum', 22);
    const masked = await get();
    expect((await masked.json()).settings[0].value).toBe(22);
    await s.change('northstar', 31);
    expect((await get('mum', masked.headers.get('etag')!)).status).toBe(304);
    await s.revoke();
    expect((await get('mum', changed.headers.get('etag')!)).status).toBe(401);
  } finally {
    await s.close();
  }
}
it('authorizes conditional SDK requests, isolates tenant data and tracks inherited changes', () =>
  exercise(new MemoryStore()));
describe.skipIf(!url)('PostgreSQL SDK contract', () => {
  database(
    'keeps scoped validators coherent across independent writer and reader pools',
    async ({ pg }) => exercise(pg.first, pg.second),
    15000,
  );
  database(
    'synchronizes a real SDK through SSE across pools and fails closed on live revocation',
    async ({ pg }) => {
      const s = await sdkServer(pg.first, pg.second);
      const cache = new MemoryCache();
      const writes = vi.spyOn(cache, 'write');
      const client = new ConfigHubClient({
        baseUrl: s.baseUrl,
        tenantId: 'mum',
        apiKey: s.credential.token,
        pollMs: 60000,
        cache,
        offline: { maxAgeMs: 60000 },
      });
      try {
        await client.initialize();
        const pinned = client.view();
        await vi.waitFor(() => expect(client.status().stream).toBe('connected'), { timeout: 4000 });
        await s.change('northstar', 61);
        await vi.waitFor(
          () => expect(client.view().get('booking.cutoffMinutes', 'number')).toBe(61),
          { timeout: 5000 },
        );
        expect(pinned.get('booking.cutoffMinutes', 'number')).toBe(45);
        await s.revoke();
        await vi.waitFor(() => expect(client.status().state).toBe('unauthorized'), {
          timeout: 5000,
        });
        expect(() => pinned.get('booking.enabled')).toThrow('unauthorized');
        expect(await cache.read(writes.mock.calls[0][0])).toBeNull();
      } finally {
        await client.close();
        await s.close();
      }
    },
    15000,
  );
});
