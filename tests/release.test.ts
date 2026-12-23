import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { adminRequest, session } from './session';
import { database, url } from './database';
import { demoRevision } from '../src/application/demo';
import { passwordHash, authorized, project } from '../src/application/access';
import { applyChanges, initialRevision } from '../src/core/model';
import { MemoryStore } from '../src/persistence/memory';
import { createApp } from '../src/server/app';
import { listenOptions, storageUrl, proxySettings } from '../src/server/options';
import { draftValue, hierarchy, rows, sourceType, matchesSearch } from '../web/src/hierarchy';
import { api, setSession } from '../web/src/workspace';

const key = 'booking.cutoffMinutes';
it('resolves environment changes against earlier draft operations and preserves falsy values', () => {
  const base = demoRevision().snapshot;
  expect(hierarchy(base.tenants, 'ns-stage').map((t) => t.id)).toEqual([
    'global',
    'northstar',
    'ns-stage',
  ]);
  expect(draftValue(base, base, 'blr', key)?.value).toBe(30);
  expect(draftValue(base, base, 'mum', key)).toEqual({ value: 45, source: 'Northstar' });
  expect(draftValue(base, base, 'blr', 'retry.maxAttempts')?.value).toBe(0);
  const draft = applyChanges(base, [{ kind: 'set', tenantId: 'northstar', key, value: 50 }]);
  expect(draftValue(base, draft, 'mum', key)?.value).toBe(50);
  const waitlist = rows(base, 'ns-stage').find((r) => matchesSearch(r, 'BOOLEAN  waitLIST'))!;
  expect(sourceType(waitlist, true)).toBe('Overrides');
  expect(waitlist.value).toBe(true);
});

it('uses server-projected inheritance and never guesses an obscured fallback after unset', async () => {
  const store = new MemoryStore(demoRevision());
  const { proof } = await session(store, 'TENANT_EDITOR', ['mum']);
  const view = await store.access(async ({ security, current }) => {
    const { grant } = authorized(security, proof, 'TENANT_EDITOR');
    return project(security, grant, (await current()).snapshot);
  });
  expect(hierarchy(view.tenants, 'mum').map((t) => t.id)).toEqual(['mum']);
  expect(rows(view, 'horizon')).toEqual([]);
  expect(draftValue(view, view, 'mum', key)).toEqual({ value: 45, source: 'Shared value' });
  const draft = applyChanges(view, [{ kind: 'unset', tenantId: 'mum', key: 'api.timeoutMs' }]);
  expect(draftValue(view, draft, 'mum', 'api.timeoutMs')).toBeUndefined();
});

it('runs the API reference through preview, publication, pagination, compare and restore', async () => {
  const store = new MemoryStore(demoRevision());
  await session(store);
  const http = adminRequest(createApp(store));
  const reference = readFileSync('docs/API-REFERENCE.md', 'utf8');
  const body = JSON.parse(reference.split('```json')[1].split('```')[0]);
  const preview = await http.post('/api/changes/preview').send(body).expect(200);
  expect(preview.body.valid).toBe(true);
  expect(await store.latestVersion()).toBe(1);
  const published = await http
    .post('/api/changes/publish')
    .send({ ...body, reason: 'Align cutoffs', previewToken: preview.body.previewToken })
    .expect(201);
  expect(published.body).toMatchObject({ version: 2, parentVersion: 1 });
  const { snapshot } = await store.current();
  expect(draftValue(snapshot, snapshot, 'blr', key)).toEqual({ value: 55, source: 'Northstar' });
  const path = '/api/history?through=2&limit=1';
  const page = await http.get(path).expect(200);
  expect(page.body.items[0].version).toBe(2);
  const next = await http.get(path).query({ cursor: page.body.nextCursor }).expect(200);
  expect(next.body).toMatchObject({ items: [{ version: 1 }], nextCursor: null });
  const comparison = await http.get('/api/revisions/compare?from=1&to=2').expect(200);
  expect(comparison.body.diff).toEqual(preview.body.diff);
  const undo = await http.post('/api/rollback/1/preview').send({ expectedVersion: 2 }).expect(200);
  const restored = await http
    .post('/api/rollback/1')
    .send({
      expectedVersion: 2,
      reason: 'Restore original cutoffs',
      confirmed: true,
      previewToken: undo.body.previewToken,
    })
    .expect(201);
  expect(restored.body).toMatchObject({ version: 3, parentVersion: 2 });
  expect((await store.current()).snapshot).toEqual({ ...demoRevision().snapshot, version: 3 });
});

it('bounds concurrent password work and releases slots', async () => {
  const pending = [passwordHash('example'), passwordHash('example')];
  await expect(passwordHash('example')).rejects.toMatchObject({ status: 429 });
  const [a, b] = await Promise.all(pending);
  expect(a).not.toEqual(b);
  await expect(passwordHash('example', a.split('.')[0])).resolves.toEqual(a);
}, 15000);

it('rejects malformed startup parameters without echoing the supplied URL', () => {
  expect(() => listenOptions({ PORT: '4e3' })).toThrow(/PORT/);
  expect(() => proxySettings({ PUBLIC_ORIGIN: 'private input' })).toThrow(
    /^Set PUBLIC_ORIGIN to the exact HTTPS origin without a path\.$/,
  );
  for (const DATABASE_URL of ['bad secret', 'http://localhost', 'postgresql://'])
    expect(() => storageUrl({ DATABASE_URL }, false)).toThrow(
      /^DATABASE_URL must be a PostgreSQL connection URL with a host\./,
    );
  expect(() =>
    storageUrl({ DATABASE_URL: 'postgresql://localhost/db', MIGRATE_ON_START: 'no' }, false),
  ).toThrow(/MIGRATE_ON_START/);
  expect(storageUrl({ DATABASE_URL: 'ignored' }, true)).toBeUndefined();
});

it('ignores a previous login’s late 401 and handles non-JSON proxy errors in the active login', async () => {
  const window = new EventTarget();
  const expired = vi.fn();
  window.addEventListener('session-expired', expired);
  vi.stubGlobal('window', window);
  vi.stubGlobal('fetch', async () => new Response('unavailable', { status: 401 }));
  try {
    setSession('old');
    const stale = api('/me');
    setSession('new');
    await expect(stale).rejects.toThrow('Session changed');
    expect(expired).not.toHaveBeenCalled();
    await expect(api('/me')).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining('unavailable'),
    });
    expect(expired).toHaveBeenCalledOnce();
  } finally {
    setSession('');
    vi.unstubAllGlobals();
  }
});

describe.skipIf(!url)('PostgreSQL demo initialization', () => {
  database('only seeds an empty workspace, preserving it on a second migration', async ({ pg }) => {
    await pg.first.init(demoRevision);
    await pg.second.init(() => {
      throw Error('Seed re-applied');
    });
    expect((await pg.second.current()).snapshot).toEqual(demoRevision().snapshot);
  });
  database(
    'leaves a normal installation unchanged when later requested in demo mode',
    async ({ pg }) => {
      await pg.first.init();
      await pg.second.init(demoRevision);
      expect((await pg.second.current()).snapshot).toEqual(initialRevision().snapshot);
    },
  );
});
