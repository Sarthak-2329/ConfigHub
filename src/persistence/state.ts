import { isDeepStrictEqual } from 'node:util';
import type { ClientBase } from 'pg';
import type { Override, Revision, Snapshot, Tenant } from '../core/model.js';

// Imported arrays need not be topologically ordered. The Resolver has already
// verified acyclicity and parent existence, so each path terminates at a known depth.
function tenantRows(tenants: readonly Tenant[], start: number) {
  const parents = new Map(tenants.map((t) => [t.id, t.parentId]));
  const depths = new Map<string | null, number>([[null, -1]]);
  return tenants.slice(start).map((tenant, i) => {
    let id: string | null = tenant.id;
    const path: string[] = [];
    while (id !== null && !depths.has(id)) {
      path.push(id);
      id = parents.get(id)!;
    }
    let depth = depths.get(id)!;
    while (path.length) depths.set(path.pop()!, ++depth);
    return { ...tenant, depth, ordinal: start + i };
  });
}

function isPrefix<T>(before: readonly T[], after: readonly T[]) {
  return (
    before.length <= after.length && before.every((row, i) => isDeepStrictEqual(row, after[i]))
  );
}

const pair = (row: Override) => row.tenantId + '/' + row.key;

// Ordinary batches append tenants/definitions and replace individual overrides.
// A restore can remove or redefine whole branches, including reusing the same IDs.
export async function writeState(client: ClientBase, next: Snapshot, previous?: Snapshot) {
  if (
    previous &&
    (!isPrefix(previous.tenants, next.tenants) || !isPrefix(previous.definitions, next.definitions))
  ) {
    await client.query(
      'DELETE FROM config_override; DELETE FROM config_definition; DELETE FROM config_tenant',
    );
    previous = undefined;
  }
  const tenantStart = previous?.tenants.length ?? 0;
  if (next.tenants.length > tenantStart) {
    await client.query(
      `INSERT INTO config_tenant(id,name,parent_id,depth,ordinal)
      SELECT id,name,"parentId",depth,ordinal FROM jsonb_to_recordset($1)
      AS t(id text,name text,"parentId" text,depth integer,ordinal integer)`,
      [JSON.stringify(tenantRows(next.tenants, tenantStart))],
    );
  }
  const definitionStart = previous?.definitions.length ?? 0;
  if (next.definitions.length > definitionStart) {
    await client.query(
      `INSERT INTO config_definition(key,kind,description,default_value,minimum,maximum,ordinal)
      SELECT key,type,description,"defaultValue",min,max,ordinal FROM jsonb_to_recordset($1)
      AS d(key text,type text,description text,"defaultValue" jsonb,min numeric,max numeric,ordinal integer)`,
      [
        JSON.stringify(
          next.definitions
            .slice(definitionStart)
            .map((d, i) => ({ ...d, ordinal: definitionStart + i })),
        ),
      ],
    );
  }

  // Keep the longest prefix of the new order that is still a subsequence of
  // the old rows. Replacing the first override should not rewrite all siblings.
  const retained = new Set(next.overrides.map(pair));
  const removed: Override[] = [];
  let prefix = 0;
  for (const row of previous?.overrides ?? []) {
    if (!retained.has(pair(row))) removed.push(row);
    else if (isDeepStrictEqual(row, next.overrides[prefix])) prefix++;
  }
  if (removed.length) {
    await client.query(
      `DELETE FROM config_override o USING jsonb_to_recordset($1)
      AS r("tenantId" text,key text) WHERE o.tenant_id=r."tenantId" AND o.key=r.key`,
      [JSON.stringify(removed)],
    );
  }
  if (prefix < next.overrides.length) {
    // The head lock serializes ordinal assignment. Gaps after deletes are intentional.
    await client.query(
      `INSERT INTO config_override(tenant_id,key,value,ordinal)
      SELECT data->>'tenantId',data->>'key',data->'value',
             (SELECT coalesce(max(ordinal),-1) FROM config_override) + n
      FROM jsonb_array_elements($1) WITH ORDINALITY AS item(data,n)
      ON CONFLICT (tenant_id,key) DO UPDATE SET value=excluded.value, ordinal=excluded.ordinal`,
      [JSON.stringify(next.overrides.slice(prefix))],
    );
  }
}

export async function appendHistory(client: ClientBase, revision: Revision) {
  await client.query(
    `INSERT INTO config_history(version,parent_version,author,reason,created_at,snapshot)
    VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      revision.version,
      revision.parentVersion,
      revision.author,
      revision.reason,
      revision.timestamp,
      revision.snapshot,
    ],
  );
}
