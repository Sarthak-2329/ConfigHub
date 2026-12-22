import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { PostgresStore } from '../../src/persistence/postgres.js';
import { IdentityService } from '../../src/application/identity.js';
import { ConfigService } from '../../src/application/config-service.js';
import { digest } from '../../src/application/access.js';
import { restore, session } from '../../tests/session.js';
import { localUrl, proof, set, assert } from './lab.js';

const admin = localUrl();
const master = new Pool({ connectionString: admin.href });
const suffix = randomUUID().replaceAll('-', '');
const from = 'confighub_source_' + suffix,
  to = 'confighub_recovery_' + suffix;
const created: string[] = [];
const stores: PostgresStore[] = [];
const folder = mkdtempSync(join(tmpdir(), 'ch-restore-'));
const file = join(folder, 'test.dump');
const connection = (name: string) => new URL('/' + name, admin).href;
async function create(name: string) {
  await master.query('CREATE DATABASE ' + name);
  created.push(name);
  const store = new PostgresStore(connection(name));
  stores.push(store);
  return store;
}
function pg(bin: string, name: string, args: string[]) {
  execFileSync(bin, ['--no-password', '--dbname', name, ...args], {
    env: {
      ...process.env,
      PGHOST: admin.hostname.replace(/[\[\]]/g, ''),
      PGPORT: admin.port || '5432',
      PGUSER: decodeURIComponent(admin.username),
      PGPASSWORD: decodeURIComponent(admin.password),
      PGHOSTADDR: undefined,
      PGSERVICE: undefined,
      PGOPTIONS: undefined,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}
async function inventory(name: string) {
  const db = new Pool({ connectionString: connection(name) });
  try {
    const tables = [
      'config_migration',
      'config_head',
      'config_tenant',
      'config_definition',
      'config_override',
      'config_history',
      'config_identity',
      'config_organization',
      'config_credential',
      'config_binding',
      'config_scope',
      'config_grant',
      'config_scope_revision',
      'config_audit',
    ];
    const checksums: Record<string, string> = {};
    for (const table of tables) {
      const rows = await db.query(
        'SELECT to_jsonb(t)::text AS row FROM ' + table + ' t ORDER BY 1',
      );
      checksums[table] = createHash('sha256').update(JSON.stringify(rows.rows)).digest('hex');
    }
    const { rows } =
      await db.query(`SELECT (SELECT count(*) FROM config_organization) organizations,
      (SELECT count(*) FROM config_history) revisions,(SELECT count(*) FROM config_binding WHERE retired) retired,
      (SELECT count(*) FROM config_credential WHERE revoked AND kind='session') sessions_revoked,
      (SELECT count(*) FROM config_credential WHERE revoked AND kind='sdk') keys_revoked,
      (SELECT count(*) FROM config_grant WHERE NOT retired) grants,(SELECT count(*) FROM config_audit) events`);
    return { checksums, counts: rows[0] };
  } finally {
    await db.end();
  }
}
function cli(action: string, env: NodeJS.ProcessEnv = {}) {
  execFileSync(process.execPath, ['dist/persistence/cli.js', action], {
    env: { ...process.env, DATABASE_URL: connection(to), ...env },
    stdio: 'inherit',
  });
}
try {
  const source = await create(from);
  await source.init();
  await session(source);
  const svc = new ConfigService(source, proof);
  const identity = new IdentityService(source);
  await svc.publish({
    expectedVersion: 1,
    changes: [set(52), { kind: 'tenant', tenant: { id: 'retired', parentId: 'mum', name: 'Old' } }],
    reason: 'fixture',
  });
  const former = await session(source, 'TENANT_VIEWER', ['retired'], randomUUID());
  const binding = await source.access(
    async ({ security }) => security.bindings.find((b) => b.tenantId === 'mum')!.id,
  );
  const issue = () => identity.manage(proof, 'credentials', { binding, days: 1, label: 'drill' });
  const revoked = await issue(),
    live = await issue();
  assert('token' in revoked && 'token' in live);
  await identity.manage(proof, 'revoke', { id: revoked.id });
  await restore(svc, 2, 1, 'retire branch');
  await session(source, 'TENANT_EDITOR', ['northstar'], randomUUID());
  await svc.publish({ expectedVersion: 3, changes: [set(75)], reason: 'sample' });
  const expected = await inventory(from);
  assert(Object.values(expected.counts).every((n) => Number(n) > 0));
  console.log('Backup fixture', expected.counts);
  const dump = performance.now();
  pg('pg_dump', from, ['--format=custom', '--file', file]);
  const dumpMs = Math.round(performance.now() - dump);
  // This revocation is deliberately absent from the dump.
  await identity.manage(proof, 'revoke', { id: live.id });
  const start = performance.now();
  const copy = await create(to);
  pg('pg_restore', to, ['--single-transaction', '--exit-on-error', '--no-owner', file]);
  cli('verify-archive');
  assert.deepEqual(await inventory(to), expected);
  assert.deepEqual(await copy.current(), await source.current());
  const onCopy = new IdentityService(copy);
  await assert.rejects(onCopy.profile(former.proof));
  const sdk = (token: string) =>
    new ConfigService(copy, { kind: 'sdk', digest: digest(token) }).sdkSnapshot('mum');
  await assert.rejects(sdk(revoked.token));
  assert.equal((await sdk(live.token)).tenantId, 'mum');
  const verifyMs = Math.round(performance.now() - start);
  const password = randomUUID();
  cli('quarantine', {
    RECOVERY_CONFIRM: to,
    CONFIGHUB_ADMIN: 'fresh',
    CONFIGHUB_ADMIN_PASSWORD: password,
  });
  await assert.rejects(sdk(live.token));
  await assert.rejects(onCopy.profile(proof));
  const fresh = await onCopy.login({ login: 'fresh', password });
  assert.equal(
    (await onCopy.profile({ kind: 'session', digest: digest(fresh.token) })).role,
    'PLATFORM_ADMIN',
  );
  assert.equal((await copy.verify()).version, 4);
  console.log('Matched all 14 table digests. Old access rejected after quarantine.', {
    bytes: statSync(file).size,
    dumpMs,
    verifyMs,
    throughLoginMs: Math.round(performance.now() - start),
  });
} finally {
  await Promise.all(stores.map((s) => s.close()));
  try {
    for (const name of created) await master.query('DROP DATABASE ' + name);
  } finally {
    await master.end();
    rmSync(folder, { force: true, recursive: true });
  }
}
