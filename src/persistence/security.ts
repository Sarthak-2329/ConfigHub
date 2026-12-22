import type { PoolClient } from 'pg';
import { isDeepStrictEqual } from 'node:util';
import type { Security } from '../application/access.js';

// The caller supplies a consistent read snapshot or holds the workspace head lock.
// Keep past credentials, old grants and audit events out of the active working set.
export async function loadSecurity(
  db: PoolClient,
  readerDigest?: string,
  skipVersions = false,
): Promise<Security> {
  const { rows } = await db.query<Security>(
    `
 WITH reader AS (SELECT user_id FROM config_credential WHERE digest=$1::text)
 SELECT
 (SELECT min(born)::float8 FROM config_binding WHERE $1 IS NULL AND org_id IS NULL) AS "initialBindingVersion",
 ARRAY(SELECT CASE WHEN $1::text IS NULL THEN to_jsonb(u) ELSE to_jsonb(u)-'password' END
   FROM config_identity u WHERE $1 IS NULL OR u.id=(SELECT user_id FROM reader)) users,
 ARRAY(SELECT to_jsonb(o) FROM config_organization o WHERE $1 IS NULL) orgs,
 ARRAY(SELECT jsonb_build_object('id',id,'tenantId',tenant_id,'orgId',org_id,'born',born)
   FROM config_binding WHERE NOT retired) bindings,
 ARRAY(SELECT jsonb_build_object('id',g.id,'userId',user_id,'role',role,
   'roots',ARRAY(SELECT binding_id FROM config_scope WHERE grant_id=g.id),
   'versions',ARRAY(SELECT revision FROM config_scope_revision WHERE NOT $2::boolean AND grant_id=g.id ORDER BY local_version))
   FROM config_grant g WHERE NOT retired AND ($1 IS NULL OR g.user_id=(SELECT user_id FROM reader))) grants,
 ARRAY(SELECT jsonb_build_object('id',id,'userId',user_id,'kind',kind,'digest',digest,'label',label,
   'created',created,'expires',expires,'revoked',revoked) FROM config_credential
   WHERE ($1 IS NULL OR digest=$1) AND (kind='sdk' OR (NOT revoked AND expires>now()))) credentials`,
    [readerDigest ?? null, skipVersions],
  );
  return { ...rows[0], events: [] };
}
export async function saveSecurity(db: PoolClient, before: Security, next: Security) {
  for (const u of next.users)
    if (
      !isDeepStrictEqual(
        u,
        before.users.find((x) => x.id === u.id),
      )
    )
      await db.query(
        `INSERT INTO config_identity VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT(id) DO UPDATE SET display=excluded.display,disabled=excluded.disabled`,
        [u.id, u.login, u.display, u.password, u.disabled],
      );
  for (const o of next.orgs)
    if (
      !isDeepStrictEqual(
        o,
        before.orgs.find((x) => x.id === o.id),
      )
    )
      await db.query(
        'INSERT INTO config_organization VALUES ($1,$2) ON CONFLICT(id) DO UPDATE SET name=excluded.name',
        [o.id, o.name],
      );
  const active = new Set(next.bindings.map((b) => b.id));
  const prior = new Set(before.bindings.map((b) => b.id));
  const removed = before.bindings.filter((b) => !active.has(b.id));
  if (removed.length)
    await db.query('UPDATE config_binding SET retired=true WHERE id=ANY($1::uuid[])', [
      removed.map((b) => b.id),
    ]);
  const added = next.bindings.filter((b) => !prior.has(b.id));
  if (added.length)
    await db.query(
      `INSERT INTO config_binding(id,tenant_id,org_id,born)
   SELECT id,"tenantId","orgId",born FROM jsonb_to_recordset($1)
   AS b(id uuid,"tenantId" text,"orgId" uuid,born bigint)`,
      [JSON.stringify(added)],
    );
  for (const g of before.grants)
    if (!next.grants.some((x) => x.id === g.id))
      await db.query('UPDATE config_grant SET retired=true WHERE id=$1', [g.id]);
  for (const g of next.grants) {
    const old = before.grants.find((x) => x.id === g.id);
    if (!old) {
      await db.query('INSERT INTO config_grant(id,user_id,role) VALUES ($1,$2,$3)', [
        g.id,
        g.userId,
        g.role,
      ]);
      if (g.roots.length)
        await db.query('INSERT INTO config_scope SELECT $1,unnest($2::uuid[])', [g.id, g.roots]);
    }
    if (g.versions.length > (old?.versions.length ?? 0))
      await db.query('INSERT INTO config_scope_revision VALUES ($1,$2,$3)', [
        g.id,
        g.versions.length,
        g.versions.at(-1),
      ]);
  }
  for (const c of next.credentials) {
    const prior = before.credentials.find((x) => x.id === c.id);
    if (!prior)
      await db.query('INSERT INTO config_credential VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
        c.id,
        c.userId,
        c.kind,
        c.digest,
        c.label,
        c.created,
        c.expires,
        c.revoked,
      ]);
    else if (!prior.revoked && c.revoked)
      await db.query('UPDATE config_credential SET revoked=true WHERE id=$1', [c.id]);
  }
  for (const e of next.events)
    await db.query(
      `INSERT INTO config_audit(actor,type,display,action,resource,timestamp,revision,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [e.actor, e.type, e.display, e.action, e.resource, e.timestamp, e.revision, e.reason],
    );
}
