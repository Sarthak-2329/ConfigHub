import { measure } from '../operations.js';
import { createHmac } from 'node:crypto';
import {
  applyChanges,
  check,
  fields,
  immutable,
  nextVersion,
  Resolver,
  versionNumber,
  type Change,
  type Snapshot,
} from '../core/model.js';
import { compare, type View } from '../core/comparison.js';
import { classify } from '../core/conflicts.js';
import { checkExpected, type HistoryReader } from './store.js';
import {
  allow,
  authorized,
  project,
  visible,
  type Grant,
  type Proof,
  type Security,
} from './access.js';

export function scoped(
  s: Security,
  g: Grant,
  snapshot: Snapshot,
  version = g.versions.length,
): View {
  return g.role === 'PLATFORM_ADMIN' ? snapshot : project(s, g, snapshot, version);
}
export async function historical(at: HistoryReader, g: Grant, version: number) {
  versionNumber(version);
  const id = g.role === 'PLATFORM_ADMIN' ? version : g.versions[version - 1];
  const row = id && (await at(id));
  check(row, 'Revision not found', 'missing');
  return row;
}
function apply(s: Security, g: Grant, base: Snapshot, changes: unknown) {
  if (g.role !== 'PLATFORM_ADMIN') {
    const ids = visible(s, g, base);
    check(
      Array.isArray(changes) && changes.length > 0 && changes.length <= 100,
      'Provide 1–100 changes',
    );
    for (const item of changes as unknown[]) {
      allow(item && typeof item === 'object' && 'kind' in item && 'tenantId' in item);
      allow(
        (item.kind === 'set' || item.kind === 'unset') &&
          typeof item.tenantId === 'string' &&
          ids.has(item.tenantId),
      );
    }
  }
  return applyChanges(base, changes);
}
function restoration(s: Security, base: Snapshot, target: Snapshot) {
  check(target.version < base.version, 'Choose an earlier revision');
  new Resolver(target);
  const live = new Map(base.tenants.map((t) => [t.id, t]));
  const bindings = new Map(s.bindings.map((b) => [b.tenantId, b]));
  const rootBorn = s.bindings.find((b) => !b.orgId)!.born;
  // A restore of a pre-security archive rotates every placement, including the root.
  // The original migration boundary must not advance along with the new root.
  const legacy = s.initialBindingVersion !== null && target.version < s.initialBindingVersion;
  for (const t of target.tenants) {
    const existing = live.get(t.id);
    const binding = bindings.get(t.id);
    // Only legacy targets may rely on a matching path without historical binding IDs.
    check(
      t.parentId !== null || existing?.parentId === null,
      'Cannot replace workspace root',
      'conflict',
    );
    if (existing)
      check(
        binding &&
          existing.parentId === t.parentId &&
          (binding.born <= target.version || (legacy && binding.born === rootBorn)),
        'Restore would replace an active tenant identity or move it across ownership boundaries',
        'conflict',
      );
  }
  const kinds = new Map(base.definitions.map((d) => [d.key, d.type]));
  for (const d of target.definitions)
    check(
      !kinds.has(d.key) || kinds.get(d.key) === d.type,
      'Restore would change an active setting type',
      'conflict',
    );
  return immutable({ ...structuredClone(target), version: nextVersion(base.version) });
}

// PostgreSQL JSONB object order can differ from a just-built candidate. Array order is significant.
function canonical(input: unknown): string {
  return JSON.stringify(input, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  );
}
export function seal(proof: Proof, purpose: string, data: unknown) {
  return createHmac('sha256', proof.digest)
    .update(purpose + '\n' + canonical(data))
    .digest('base64url');
}

export async function prepare(
  s: Security,
  proof: Proof,
  base: Snapshot,
  at: HistoryReader,
  body: Record<string, unknown>,
  restoreFrom?: number,
) {
  const { user, grant } = authorized(s, proof, 'PLATFORM_ADMIN', 'TENANT_EDITOR');
  const admin = grant.role === 'PLATFORM_ADMIN';
  allow(admin || restoreFrom === undefined);
  const expectedVersion = body.expectedVersion;
  versionNumber(expectedVersion);
  checkExpected(admin ? base.version : grant.versions.length, expectedVersion);
  const snapshot =
    restoreFrom === undefined
      ? apply(s, grant, base, body.changes)
      : restoration(s, base, (await historical(at, grant, restoreFrom)).snapshot);
  const operations = restoreFrom === undefined ? (body.changes as Change[]) : [];
  function review() {
    const before = scoped(s, grant, base);
    const after = scoped(s, grant, snapshot);
    const diff = measure('impact', () => compare(before, after));
    const warnings: string[] = [];
    if (!diff.effective.length) warnings.push('No effective value or source changes.');
    if (diff.definitions.length) warnings.push('Definition changes apply across the workspace.');
    let retired: string[] = [];
    if (restoreFrom !== undefined) {
      warnings.push(
        'Restoring creates a new revision. Identity and access records are never restored.',
      );
      const remaining = new Set(snapshot.tenants.map((t) => t.id));
      const retiring = new Set(
        s.bindings
          .filter((b) => !remaining.has(b.tenantId) || b.born > restoreFrom)
          .map((b) => b.tenantId),
      );
      retired = s.grants
        .filter(
          (g) =>
            g.role !== 'PLATFORM_ADMIN' && [...visible(s, g, base)].some((id) => retiring.has(id)),
        )
        .map((g) => g.id)
        .sort();
      if (retired.length)
        warnings.push(retired.length + ' affected access grants will be revoked.');
    }
    const result = {
      expectedVersion,
      changes: operations,
      restoreFrom,
      valid: true,
      diff,
      warnings,
    };
    const previewToken = measure('review_token', () =>
      seal(proof, 'preview-v1', [grant.id, before, result, retired]),
    );
    return { ...result, previewToken };
  }
  return { user, grant, snapshot, operations, review };
}
export function resolveDraft(
  s: Security,
  proof: Proof,
  base: Snapshot,
  latest: Snapshot,
  body: unknown,
) {
  fields(body, ['expectedVersion', 'changes']);
  const { grant } = authorized(s, proof, 'PLATFORM_ADMIN', 'TENANT_EDITOR');
  const { expectedVersion, changes } = body;
  versionNumber(expectedVersion);
  const proposed = apply(s, grant, base, changes);
  const latestVersion = grant.role === 'PLATFORM_ADMIN' ? latest.version : grant.versions.length;
  const priorIds = new Set(base.tenants.map((t) => t.id));
  const replaced = new Set(
    s.bindings
      .filter((b) => b.born > base.version && priorIds.has(b.tenantId))
      .map((b) => b.tenantId),
  );
  return {
    latestVersion,
    items: classify(
      scoped(s, grant, base, expectedVersion),
      scoped(s, grant, latest),
      scoped(s, grant, proposed, expectedVersion),
      changes as Change[],
      replaced,
    ),
  };
}
