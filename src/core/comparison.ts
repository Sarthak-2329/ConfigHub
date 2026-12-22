import {
  Resolver,
  type Change,
  type Definition,
  type Effective,
  type Override,
  type Snapshot,
  type Tenant,
  type Value,
} from './model.js';

// Projected forests carry effective rows computed before hiding ancestor IDs.
export type View = Snapshot & {
  effective?: readonly { tenantId: string; settings: Effective[] }[];
};
export type Resolved = { value: Value; source: string | null };
export type Difference<T> = { before: T | null; after: T | null };
export type Diff = {
  tenants: Difference<Tenant>[];
  definitions: Difference<Definition>[];
  overrides: Difference<Override>[];
  effective: (Difference<Resolved> & { tenantId: string; key: string })[];
  affected: string[];
  protected: { tenantId: string; key: string; ancestor: string; source: string }[];
};
export function resource(change: Change) {
  switch (change.kind) {
    case 'tenant':
      return [change.kind, change.tenant.id];
    case 'definition':
    case 'revise':
      return [change.kind, change.definition.key];
    default:
      return [change.kind, change.tenantId, change.key];
  }
}

export function equivalent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => Object.hasOwn(b, k) && equivalent(v, Reflect.get(b, k)))
  );
}

function union<T>(a: Map<string, T>, b: Map<string, T>) {
  return [...new Set([...a.keys(), ...b.keys()])].sort();
}
function changes<T>(a: Map<string, T>, b: Map<string, T>) {
  const rows: Difference<T>[] = [];
  for (const id of union(a, b)) {
    const before = a.get(id) ?? null,
      after = b.get(id) ?? null;
    if (!equivalent(before, after)) rows.push({ before, after });
  }
  return rows;
}
export function indexView(view: View) {
  const tenants = new Map(view.tenants.map((t) => [t.id, t]));
  const definitions = new Map(view.definitions.map((d) => [d.key, d]));
  const overrides = new Map(view.overrides.map((o) => [o.tenantId + '/' + o.key, o]));
  const resolver = view.effective ? undefined : new Resolver(view);
  const resolved = new Map(
    view.effective?.map((t) => [t.tenantId, new Map(t.settings.map((s) => [s.key, s]))]),
  );
  function effective(id: string, key: string): Resolved | null {
    if (!tenants.has(id) || !definitions.has(key)) return null;
    const row = resolver ? resolver.resolve(id, key) : resolved.get(id)?.get(key);
    if (!row) throw new Error('Incomplete authorized view');
    return { value: row.value, source: row.source };
  }
  function lineage(id: string) {
    const ids: string[] = [];
    let current = tenants.get(id);
    while (current) {
      ids.push(current.id);
      current = current.parentId ? tenants.get(current.parentId) : undefined;
    }
    return ids;
  }
  return { tenants, definitions, overrides, effective, lineage };
}

export function compare(before: View, after: View): Diff {
  const a = indexView(before),
    b = indexView(after);
  const tenants = changes(a.tenants, b.tenants);
  const definitions = changes(a.definitions, b.definitions);
  const overrides = changes(a.overrides, b.overrides);
  const affected = new Set<string>();
  const effective: Diff['effective'] = [],
    shielded: Diff['protected'] = [];
  const direct = new Set<string>();
  for (const row of tenants) affected.add((row.after ?? row.before!).id);
  for (const row of overrides) {
    const { tenantId, key } = row.after ?? row.before!;
    direct.add(tenantId + '/' + key);
    affected.add(tenantId);
  }
  // A hidden parent can change a projected value without a visible structural edit.
  // On complete trees with unchanged topology, only edited keys can propagate.
  const keys =
    tenants.length || before.effective || after.effective
      ? union(a.definitions, b.definitions)
      : [
          ...new Set([...definitions, ...overrides].map((row) => (row.after ?? row.before!).key)),
        ].sort();
  for (const tenantId of union(a.tenants, b.tenants)) {
    const path = b.lineage(tenantId);
    for (const key of keys) {
      const old = a.effective(tenantId, key),
        next = b.effective(tenantId, key);
      if (!equivalent(old, next)) {
        effective.push({ tenantId, key, before: old, after: next });
        affected.add(tenantId);
      } else if (next?.source) {
        // An unchanged value is shielded only if the winning override is below the edited ancestor.
        const winner = path.indexOf(next.source);
        if (winner >= 0)
          for (const ancestor of path.slice(winner + 1)) {
            if (direct.has(ancestor + '/' + key))
              shielded.push({ tenantId, key, ancestor, source: next.source });
          }
      }
    }
  }
  return {
    tenants,
    definitions,
    overrides,
    effective,
    affected: [...affected].sort(),
    protected: shielded,
  };
}
