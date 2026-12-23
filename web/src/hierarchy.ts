import { Resolver, type Effective, type Snapshot, type Tenant } from '../../src/core/model';
import type { View } from '../../src/core/comparison';

export function rows(snapshot: View, id: string) {
  if (snapshot.effective) return snapshot.effective.find((t) => t.tenantId === id)?.settings ?? [];
  return snapshot.tenants.some((t) => t.id === id) ? new Resolver(snapshot).all(id) : [];
}

export function hierarchy(tenants: readonly Tenant[], id: string) {
  const byId = new Map(tenants.map((t) => [t.id, t]));
  const path: Tenant[] = [];
  for (let t = byId.get(id); t; t = t.parentId ? byId.get(t.parentId) : undefined) path.push(t);
  return path.reverse();
}

export function sourceType(row: Effective, admin: boolean) {
  return !row.inherited
    ? 'Overrides'
    : row.source === null
      ? admin
        ? 'Defaults'
        : 'Shared'
      : 'Inherited';
}

export function matchesSearch(row: Effective, query: string) {
  const terms = (
    row.key +
    ' ' +
    row.definition.description +
    ' ' +
    row.definition.type
  ).toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => terms.includes(word));
}

// Re-evaluate the visible draft path. A scoped root can have a hidden fallback, known
// only while its original server-projected value is still inherited.
export function draftValue(original: View, draft: Snapshot, tenant: string, key: string) {
  const path = hierarchy(draft.tenants, tenant);
  for (const t of path.reverse()) {
    const own = draft.overrides.find((o) => o.tenantId === t.id && o.key === key);
    if (own) return { value: own.value, source: t.name };
  }
  if (original.effective) {
    const root = path.at(-1);
    const shared = original.effective
      .find((t) => t.tenantId === root?.id)
      ?.settings.find((s) => s.key === key);
    return shared?.inherited ? { value: shared.value, source: 'Shared value' } : undefined;
  }
  const definition = draft.definitions.find((d) => d.key === key);
  return definition ? { value: definition.defaultValue, source: 'Default' } : undefined;
}
