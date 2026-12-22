import { cpus, platform, release, totalmem } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { applyChanges, seed, type Change } from '../../src/core/model.js';
import { session } from '../../tests/session.js';
import { api, assert, headers, lab, scrape, set, stream, sleep } from './lab.js';

const profiles = [
  {
    tenants: 15,
    fan: 3,
    definitions: 8,
    overrides: 12,
    grants: 4,
    history: 10,
    width: 1,
    streams: 2,
  },
  {
    tenants: 105,
    fan: 4,
    definitions: 15,
    overrides: 100,
    grants: 8,
    history: 30,
    width: 5,
    streams: 8,
  },
  {
    tenants: 405,
    fan: 3,
    definitions: 25,
    overrides: 400,
    grants: 14,
    history: 60,
    width: 15,
    streams: 16,
  },
];
const rounds = Number(process.env.ROUNDS ?? 12),
  repeats = Number(process.env.REPEATS ?? 2);
assert(
  Number.isInteger(rounds) &&
    rounds > 0 &&
    rounds <= 500 &&
    Number.isInteger(repeats) &&
    repeats > 0 &&
    repeats <= 10,
);
const round = (n: number) => Math.round(n * 1000) / 1000;
function stats(xs: number[]) {
  const sorted = xs.slice().sort((a, b) => a - b);
  const pct = (q: number) => round(sorted[Math.ceil(q * sorted.length) - 1]);
  return { n: xs.length, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99) };
}
async function run(p: (typeof profiles)[number], instances: number, repeat: number) {
  const h = await lab();
  const streams: Awaited<ReturnType<typeof stream>>[] = [];
  try {
    const edits: Change[] = [];
    const ids = ['northstar', 'horizon'],
      depth = [1, 1];
    for (let i = 0; i < p.tenants - seed.tenants.length; i++) {
      const id = 'leaf' + i,
        parent = Math.floor(i / p.fan);
      edits.push({ kind: 'tenant', tenant: { id, name: id, parentId: ids[parent] } });
      ids.push(id);
      depth.push(depth[parent] + 1);
    }
    for (let i = seed.definitions.length; i < p.definitions; i++)
      edits.push({
        kind: 'definition',
        definition: { key: 'k' + i, type: 'number', defaultValue: i, description: 'Synthetic' },
      });
    for (let i = 0; i < p.overrides - seed.overrides.length; i++)
      edits.push(set(i % 181, 'leaf' + i));
    let state = seed;
    for (let i = 0; i < edits.length; i += 100)
      state = applyChanges(state, edits.slice(i, i + 100));
    for (let v = 2; v <= p.history; v++) {
      const snapshot = v === 2 ? { ...state, version: v } : applyChanges(state, [set(v % 180)]);
      await h.store.commit(
        {
          version: v,
          parentVersion: v - 1,
          reason: 'fixture',
          author: 'lab',
          timestamp: new Date().toISOString(),
          snapshot,
        },
        v - 1,
      );
      state = snapshot;
    }
    const { scoped, sdk } = await h.accounts();
    for (let i = 3; i < p.grants; i++)
      await session(h.store, 'TENANT_VIEWER', [ids[i - 2]], crypto.randomUUID());
    const servers = await Promise.all(
      Array.from({ length: instances }, (_, i) => h.start('load' + i)),
    );
    const bases = servers.map((s) => s.base),
      base = bases[0],
      other = bases.at(-1)!;
    const snap = 'sdk/v1/tenants/mum/snapshot',
      bearer = { Authorization: 'Bearer ' + sdk.token };
    const coldStart = performance.now();
    assert.equal((await api(base, 'tenants/mum/effective')).status, 200);
    const firstReadMs = round(performance.now() - coldStart);
    const tag = (await api(base, snap, undefined, bearer)).headers.get('etag')!;
    for (let i = 0; i < p.streams; i++) {
      const s = await stream(other);
      streams.push(s);
      assert.equal(await s.next(), p.history);
    }
    let version = p.history;
    // Measure one independent post-response catch-up, outside the timed mixed workload.
    const signal = await api(base, 'changes', {
      expectedVersion: version,
      reason: 'probe',
      changes: [set(110)],
    });
    assert.equal(signal.status, 201);
    version++;
    const startSignal = performance.now();
    const timeout = setTimeout(() => streams.forEach((s) => s.close()), 10000);
    try {
      for (const s of streams) assert.equal(await s.next(), version);
    } finally {
      clearTimeout(timeout);
    }
    const catchupMs = round(performance.now() - startSignal);
    assert.equal((await api(base, snap, undefined, bearer)).status, 200);
    const nowTag = (await api(base, snap, undefined, bearer)).headers.get('etag')!;
    assert.notEqual(tag, nowTag);
    const latency: Record<string, number[]> = {};
    let conflicts = 0,
      success = 0,
      errors = 0;
    async function cycle(i: number, record: boolean) {
      const body = {
        expectedVersion: version,
        changes: Array.from({ length: p.width }, (_, j) => set((i * 7 + j + 1) % 181, 'leaf' + j)),
      };
      const call = async (
        name: string,
        host: string,
        path: string,
        payload?: object,
        auth = headers as Record<string, string>,
        expected = 200,
      ) => {
        const t = performance.now();
        const r = await api(host, path, payload, auth);
        if (record) {
          (latency[name] ??= []).push(performance.now() - t);
          if (r.status === 409 && name === 'publish') conflicts++;
          else if (r.status === expected) success++;
          else errors++;
        }
        if (name !== 'publish') assert.equal(r.status, expected, name);
        return r;
      };
      const tasks = [
        ...Array.from(
          { length: 4 },
          (_, j) => (b: string) =>
            call('effective', b, 'tenants/' + ids[(i * 4 + j) % ids.length] + '/effective'),
        ),
        ...Array.from(
          { length: 4 },
          () => (b: string) =>
            call('conditional', b, snap, undefined, { ...bearer, 'If-None-Match': nowTag }, 304),
        ),
        ...Array.from(
          { length: 3 },
          () => (b: string) =>
            call('scoped', b, 'tenants/mum/effective', undefined, scoped.headers),
        ),
        ...Array.from(
          { length: 3 },
          (_, j) => (b: string) => call('archive', b, 'revisions/' + (1 + ((i + j) % p.history))),
        ),
        ...Array.from(
          { length: 2 },
          () => (b: string) => call('filtered', b, 'history?action=publish&limit=4'),
        ),
        ...Array.from(
          { length: 2 },
          () => (b: string) => call('preview', b, 'changes/preview', body),
        ),
      ];
      const drafts: string[] = [];
      for (let j = 0; j < tasks.length; j += 6) {
        const responses = await Promise.all(
          tasks.slice(j, j + 6).map((f, k) => f(bases[(i + k) % instances])),
        );
        if (j === 12)
          for (const r of responses.slice(-2)) drafts.push(JSON.parse(r.body).previewToken);
      }
      const competing = Promise.all(
        drafts.map((previewToken, k) =>
          call(
            'publish',
            bases[(k + i) % instances],
            'changes/publish',
            { ...body, reason: 'exercise', previewToken },
            headers,
            201,
          ),
        ),
      );
      if (record) await Promise.all([competing, sleep(12).then(sample)]);
      const writes = await competing;
      assert.deepEqual(writes.map((w) => w.status).sort(), [201, 409]);
      version++;
    }
    for (let i = 0; i < 3; i++) await cycle(i, false);
    const metrics = () => Promise.all(bases.map(scrape));
    const before = await metrics();
    let samples = 0,
      blocked = 0,
      maxBusy = 0,
      maxWaiting = 0,
      peakRss = 0;
    const sample = async () => {
      const [m, wait] = await Promise.all([
        metrics(),
        h.db.query(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE application_name LIKE 'confighub-load%' AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE%'`,
        ),
      ]);
      samples++;
      if (wait.rows[0].waiting) blocked++;
      maxBusy = Math.max(maxBusy, ...m.map((r) => r.confighub_pool_connectionsbusy));
      maxWaiting = Math.max(maxWaiting, ...m.map((r) => r.confighub_pool_connectionswaiting));
      peakRss = Math.max(
        peakRss,
        m.reduce((sum, r) => sum + r.process_resident_memory_bytes, 0),
      );
    };
    const start = performance.now();
    for (let i = 3; i < rounds + 3; i++) await Promise.all([cycle(i, true), sample()]);
    const seconds = (performance.now() - start) / 1000;
    const after = await metrics();
    const delta = (key: string) => after.reduce((s, r, i) => s + r[key] - (before[i][key] ?? 0), 0);
    const phases = Object.fromEntries(
      [
        'head_query',
        'publication_transaction',
        'load_base',
        'load_security',
        'impact',
        'review_token',
        'grant_evolution',
        'write_projection',
        'preview',
      ].map((k) => {
        const n = delta('confighub_operation_duration_seconds_count' + k);
        return [
          k,
          { n, meanMs: round((1000 * delta('confighub_operation_duration_seconds_sum' + k)) / n) },
        ];
      }),
    );
    const all = Object.values(latency).flat();
    assert.equal(errors, 0);
    assert.equal(conflicts, rounds);
    const meta = (
      await h.db.query(
        `SELECT current_setting('server_version') pg,pg_total_relation_size('config_history')::int bytes`,
      )
    ).rows[0];
    const def = {
      kind: 'revise',
      definition: { ...seed.definitions[0], description: 'Rebuild probe' },
    };
    const review = await h.service.preview({ expectedVersion: version, changes: [def] });
    const t = performance.now();
    await h.service.publish({
      expectedVersion: version,
      changes: [def],
      previewToken: review.previewToken,
      reason: 'Rebuild',
    });
    const reviseMs = round(performance.now() - t);
    const result = {
      ...p,
      depth: Math.max(...depth),
      instances,
      repeat,
      firstReadMs,
      seconds: round(seconds),
      rps: round(all.length / seconds),
      success,
      successPerSec: round(success / seconds),
      conflicts,
      errors,
      ms: stats(all),
      byRoute: Object.fromEntries(Object.entries(latency).map(([k, v]) => [k, stats(v)])),
      catchupMs,
      phases,
      reviseMs,
      cpuSeconds: round(delta('confighub_process_cpu_seconds')),
      peakRssMiB: round(peakRss / 1048576),
      samples,
      blocked,
      maxBusy,
      maxWaiting,
      ...meta,
    };
    for (const s of streams) s.close();
    await Promise.all(servers.map((s) => s.stop()));
    return result;
  } finally {
    for (const s of streams) s.close();
    await h.close();
  }
}
const machine = {
  platform: platform(),
  os: release(),
  node: process.version,
  cpu: cpus()[0].model,
  logical: cpus().length,
  ramGiB: round(totalmem() / 2 ** 30),
  rounds,
  repeats,
};
const runs = [];
mkdirSync('.local-ops', { recursive: true });
for (let i = 1; i <= repeats; i++)
  for (const p of profiles)
    for (const n of i % 2 ? [1, 2] : [2, 1]) {
      const r = await run(p, n, i);
      runs.push(r);
      console.log(p.tenants, n, i, r.rps, r.ms, r.catchupMs, r.maxBusy);
      writeFileSync('.local-ops/load.json', JSON.stringify({ machine, runs }, null, 2) + '\n');
    }
