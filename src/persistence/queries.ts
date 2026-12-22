// Each public read is one statement. Even separate aggregates share the same MVCC snapshot.
const metadata = `
  h.version::float8 AS version, h.parent_version::float8 AS "parentVersion",
  h.author, h.reason,
  to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp`;

export const history = `SELECT ${metadata} FROM config_history h ORDER BY h.version DESC`;
export const revisionAt = `SELECT ${metadata}, h.snapshot FROM config_history h WHERE h.version = $1`;
export const archivePage = `SELECT ${metadata}, h.snapshot FROM config_history h WHERE h.version > $1 ORDER BY h.version LIMIT 50`;
export const latest = 'SELECT version::float8 AS version FROM config_head WHERE singleton';
export const lockHead = latest + ' FOR UPDATE';

const tenants = (source: string) => `(SELECT jsonb_agg(
  jsonb_build_object('id', id, 'name', name, 'parentId', parent_id) ORDER BY ordinal)
  FROM ${source})`;
const definitions = `(SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
  'key', key, 'type', kind, 'description', description, 'defaultValue', default_value,
  'min', minimum, 'max', maximum)) ORDER BY ordinal), '[]') FROM config_definition)`;
const overrides = (filter = '') => `(SELECT coalesce(jsonb_agg(jsonb_build_object(
  'tenantId', tenant_id, 'key', key, 'value', value) ORDER BY ordinal), '[]')
  FROM config_override ${filter})`;

export const allTenants = `SELECT version::float8 AS version, ${tenants('config_tenant')} AS tenants
  FROM config_head`;
export const allDefinitions = `SELECT version::float8 AS version, ${definitions} AS definitions
  FROM config_head`;
export const tenantOverrides = `SELECT version::float8 AS version,
  ${overrides('WHERE tenant_id = $1')} AS overrides
  FROM config_head WHERE EXISTS (SELECT FROM config_tenant WHERE id = $1)`;

export const current = `SELECT ${metadata}, jsonb_build_object(
    'version', w.version, 'tenants', ${tenants('config_tenant')},
    'definitions', ${definitions}, 'overrides', ${overrides()}
  ) AS snapshot
  FROM config_head w JOIN config_history h ON h.version = w.version`;

// Each step has at most one parent. Express that bound explicitly to avoid a
// hash join scanning the tree per level. Pass the path IDs as one indexed lookup.
export const forTenant = `WITH RECURSIVE lineage AS (
    SELECT * FROM config_tenant WHERE id = $1
    UNION ALL
    SELECT t.* FROM lineage l CROSS JOIN LATERAL (
      SELECT * FROM config_tenant WHERE id = l.parent_id LIMIT 1
    ) t
  )
  SELECT version::float8 AS version, ${tenants('lineage')} AS tenants,
    ${definitions} AS definitions,
    ${overrides('WHERE tenant_id = ANY(ARRAY(SELECT id::text FROM lineage))')} AS overrides
  FROM config_head WHERE EXISTS (SELECT FROM lineage)`;

export const historyPage = `SELECT ${metadata},a.actor,a.action FROM config_history h
 LEFT JOIN config_audit a ON a.revision=h.version
 WHERE h.version <= $1 AND ($3::text IS NULL OR a.action=$3)
 ORDER BY h.version DESC LIMIT $2`;
export const scopedPage = `SELECT local_version::float8 AS version FROM config_scope_revision
 WHERE grant_id=$1 AND local_version <= $2 ORDER BY local_version DESC LIMIT $3`;
