import { equivalent, indexView, type View } from './comparison.js';
import {
  validateValue,
  DomainError,
  type Change,
  type Definition,
  type Tenant,
  type Value,
} from './model.js';

type OverrideState = { explicit: Value | null; effective: Value; source: string | null };
type State = Tenant | Definition | OverrideState | null;
type Index = ReturnType<typeof indexView>;
export type Conflict = {
  index: number;
  status: 'compatible' | 'identical' | 'conflict';
  reason: string;
  canKeep: boolean;
  base: State;
  latest: State;
  proposed: State;
};

function state(view: Index, c: Change): State {
  switch (c.kind) {
    case 'tenant':
      return view.tenants.get(c.tenant.id) ?? null;
    case 'definition':
    case 'revise':
      return view.definitions.get(c.definition.key) ?? null;
    default: {
      const row = view.effective(c.tenantId, c.key);
      if (!row) return null;
      return {
        explicit: view.overrides.get(c.tenantId + '/' + c.key)?.value ?? null,
        effective: row.value,
        source: row.source,
      };
    }
  }
}

// Classify only projected information. The caller must authorize the complete original draft first.
export function classify(
  base: View,
  latest: View,
  proposed: View,
  changes: Change[],
  replaced: Set<string> = new Set(),
): Conflict[] {
  const a = indexView(base),
    b = indexView(latest),
    p = indexView(proposed);

  return changes.map((c, index): Conflict => {
    const original = state(a, c),
      current = state(b, c),
      wanted = state(p, c);
    const result = (status: Conflict['status'], reason: string, canKeep = true): Conflict => ({
      index,
      status,
      reason,
      canKeep,
      base: original,
      latest: current,
      proposed: wanted,
    });
    const ambiguous = (reason: string, canKeep = true) => result('conflict', reason, canKeep);
    const same = equivalent(current, wanted);
    const unchanged = equivalent(original, current);
    if (c.kind === 'tenant') {
      const parent = c.tenant.parentId!;
      if (replaced.has(parent) || !equivalent(a.lineage(parent), b.lineage(parent)))
        return ambiguous('Parent removed or replaced', false);
      if (current && !same) return ambiguous('Tenant identifier already taken', false);
    } else if (c.kind === 'definition' || c.kind === 'revise') {
      if (c.kind === 'definition' && current && !same)
        return ambiguous('Setting key already taken', false);
      if (
        c.kind === 'revise' &&
        (!current || b.definitions.get(c.definition.key)?.type !== c.definition.type)
      )
        return ambiguous('Definition removed or type changed', false);
      if (c.kind === 'revise') {
        for (const row of latest.overrides) {
          if (
            row.key !== c.definition.key ||
            equivalent(a.overrides.get(row.tenantId + '/' + row.key), row)
          )
            continue;
          try {
            validateValue(c.definition, row.value);
          } catch (e) {
            if (!(e instanceof DomainError)) throw e;
            return ambiguous('A concurrent override violates the proposed constraints');
          }
        }
      }
    } else {
      const id = c.tenantId;
      if (replaced.has(id) || !equivalent(a.lineage(id), b.lineage(id)))
        return ambiguous('Tenant removed, moved or replaced', false);
      const d = a.definitions.get(c.key),
        next = b.definitions.get(c.key);
      if (!equivalent(d, next))
        return ambiguous('Definition or constraints changed', !!next && d?.type === next.type);
      if (!unchanged && !same) {
        const own = id + '/' + c.key;
        return ambiguous(
          equivalent(a.overrides.get(own), b.overrides.get(own))
            ? 'Inherited value or source changed'
            : 'Override changed',
        );
      }
      // Removing an override can expose a parent edit that the old override masked.
      if (c.kind === 'unset') {
        const parent = a.tenants.get(id)?.parentId;
        if (parent && !equivalent(a.effective(parent, c.key), b.effective(parent, c.key)) && !same)
          return ambiguous('Inherited fallback changed');
      }
    }
    // All operations on this resource already have the intended final effect.
    // Dropping only the last one could resurrect an intermediate value.
    if (same && !unchanged) return result('identical', 'Already applied');
    if (!unchanged) return ambiguous('Concurrent edits to the same resource');
    return result('compatible', 'No overlapping change');
  });
}
