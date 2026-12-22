// Isolated experiment. No persistence adapter imports this module.
import { createHash } from 'node:crypto';
import { applyChanges, Resolver, seed, type Snapshot, type Change } from '../src/core/model.js';

export type Entry = { snapshot: Snapshot; changes: Change[] };
export function simulate(tenants: number, revisions: number, width: number) {
  const added = Array.from({ length: tenants - seed.tenants.length }, (_, i) => ({
    id: 'branch' + i,
    parentId: 'northstar',
    name: 'Branch ' + i,
  }));
  const initial = { ...seed, tenants: [...seed.tenants, ...added] };
  const entries: Entry[] = [{ snapshot: initial, changes: [] }];
  for (let n = 2; n <= revisions; n++) {
    const changes: Change[] = Array.from({ length: width }, (_, i) => ({
      kind: 'set',
      tenantId: added[(n + i) % added.length].id,
      key: 'booking.cutoffMinutes',
      value: (n * 7 + i) % 181,
    }));
    entries.push({ snapshot: applyChanges(entries.at(-1)!.snapshot, changes), changes });
  }
  return entries;
}
const hash = (snapshot: Snapshot) =>
  // Sort object keys because JSONB preserves array order but can reorder object properties.
  createHash('sha256')
    .update(
      JSON.stringify(snapshot, (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : value,
      ),
    )
    .digest('hex');

export function encode(entries: Entry[], interval: number) {
  return entries.map(({ snapshot, changes }, i) =>
    JSON.stringify({
      version: snapshot.version,
      checksum: hash(snapshot),
      ...(i % interval === 0 ? { snapshot } : { changes }),
    }),
  );
}
export function reconstruct(rows: string[], version: number, interval: number) {
  const start = Math.floor((version - 1) / interval) * interval;
  let current: Snapshot | undefined;
  for (let i = start; i < version; i++) {
    if (!rows[i]) throw new Error('Missing record');
    const row = JSON.parse(rows[i]) as {
      version: number;
      checksum: string;
      snapshot?: Snapshot;
      changes?: Change[];
    };
    if (row.version !== i + 1) throw new Error('Out of order');
    if (i === start) {
      new Resolver(row.snapshot);
      current = row.snapshot;
    } else current = applyChanges(current!, row.changes);
    if (!current || current.version !== row.version || hash(current) !== row.checksum)
      throw new Error('Corrupt reconstruction');
  }
  return current!;
}
