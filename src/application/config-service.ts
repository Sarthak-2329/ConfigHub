import {
  protocol,
  sha256,
  fingerprint,
  type Snapshot as SdkSnapshot,
  type Setting,
} from '../client/sdk/protocol.js';
import {
  applyChanges,
  check,
  fields,
  immutable,
  nextVersion,
  validText,
  versionNumber,
  identifier,
  Resolver,
  type Revision,
  type Snapshot,
  type Change,
} from '../core/model.js';
import { checkExpected, type HistoryReader, type Store } from './store.js';
import {
  allow,
  authorized,
  project,
  visible,
  machine,
  evolve,
  audit,
  type Proof,
  type Grant,
  type Security,
} from './access.js';

type Query =
  | 'snapshot'
  | 'tenants'
  | 'definitions'
  | 'overrides'
  | 'effective'
  | 'history'
  | 'revision';
const humans = ['PLATFORM_ADMIN', 'TENANT_VIEWER', 'TENANT_EDITOR'] as const;
function localRevision(
  s: Security,
  g: Grant,
  snapshot: Snapshot,
  version = g.versions.length,
): Revision {
  return {
    version,
    parentVersion: version === 1 ? null : version - 1,
    reason: 'Scoped configuration',
    author: '',
    timestamp: '',
    snapshot: project(s, g, snapshot, version),
  };
}
export class ConfigService {
  constructor(
    private readonly store: Store,
    private readonly proof: Proof,
  ) {}
  // Return a grant-local ordinal. The caller supplies the shared committed head for admins.
  hint() {
    return this.store.access(
      async ({ security: s }) => {
        const { grant } = authorized(s, this.proof, ...humans, 'SDK_CLIENT');
        return grant.role === 'PLATFORM_ADMIN' ? null : grant.versions.length;
      },
      false,
      this.proof.digest,
    );
  }
  sdkSnapshot(id: string): Promise<SdkSnapshot> {
    identifier(id);
    return this.store.access(
      async ({ security, forTenant, generatedAt }) => {
        const { grant, credential } = authorized(security, this.proof, 'SDK_CLIENT');
        allow(
          grant.roots.length === 1 &&
            security.bindings.some((b) => b.id === grant.roots[0] && b.orgId && b.tenantId === id),
        );
        const { tenantId, settings } = machine(security, grant, await forTenant(id));
        const ordered = settings
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
          .map(
            ({ key, value }): Setting => ({ key, type: typeof value as Setting['type'], value }),
          );
        // Keep generation stable across unrelated commits and include content to survive a restored counter.
        const lastChange = await generatedAt(grant.versions.at(-1)!);
        return {
          protocol,
          tenantId,
          identity: fingerprint(credential.digest),
          version: sha256(JSON.stringify([grant.id, grant.versions.length, ordered])),
          generatedAt: new Date(
            Math.max(Date.parse(lastChange), Date.parse(credential.created)),
          ).toISOString(),
          authorizedUntil: new Date(credential.expires).toISOString(),
          freshForMs: 30000,
          maxAgeMs: 120000,
          settings: ordered,
        };
      },
      false,
      this.proof.digest,
    );
  }
  read(operation: Query, id?: string, version?: number) {
    return this.store.access(
      async ({ security: s, current, list, at, tenants, definitions, overrides, forTenant }) => {
        const { grant: g } = authorized(
          s,
          this.proof,
          ...humans,
          ...(operation === 'effective' ? ['SDK_CLIENT' as const] : []),
        );
        const admin = g.role === 'PLATFORM_ADMIN';
        if (operation === 'history')
          return admin ? list() : g.versions.map((_, i) => ({ version: i + 1 })).reverse();
        if (operation === 'revision') {
          versionNumber(version);
          const global = admin ? version : g.versions[version - 1];
          const found = global && (await at(global));
          check(found, 'Revision not found', 'missing');
          return admin ? found : localRevision(s, g, found.snapshot, version);
        }
        if (admin && operation === 'tenants') return tenants();
        if (admin && operation === 'definitions') return definitions();
        if (operation === 'effective' || operation === 'overrides') {
          identifier(id);
          if (admin && operation === 'overrides') return overrides(id);
          if (g.role === 'SDK_CLIENT') {
            allow(s.bindings.some((b) => b.tenantId === id && g.roots.includes(b.id) && b.orgId));
            return { version: g.versions.length, ...machine(s, g, await forTenant(id)) };
          }
          if (admin) {
            const path = await forTenant(id);
            return { version: path.version, settings: new Resolver(path).all(id) };
          }
        }
        const base = (await current()).snapshot;
        if (operation === 'overrides' || operation === 'effective') {
          allow(visible(s, g, base).has(id!));
        }
        const scoped = admin ? null : project(s, g, base);
        const view = scoped ?? base;
        if (operation === 'tenants') return { version: view.version, tenants: view.tenants };
        if (operation === 'definitions')
          return { version: view.version, definitions: view.definitions };
        if (operation === 'overrides') {
          check(
            view.tenants.some((t) => t.id === id),
            'Tenant not found',
            'missing',
          );
          return {
            version: view.version,
            overrides: view.overrides.filter((o) => o.tenantId === id),
          };
        }
        if (operation === 'effective' && scoped)
          return {
            version: scoped.version,
            settings: scoped.effective.find((t) => t.tenantId === id)!.settings,
          };
        allow(operation === 'snapshot');
        return view;
      },
      false,
      this.proof.digest,
    );
  }
  async publish(body: unknown, restoreFrom?: number) {
    fields(
      body,
      restoreFrom === undefined
        ? ['reason', 'expectedVersion', 'changes']
        : ['reason', 'expectedVersion'],
    );
    const { expectedVersion, reason, changes } = body;
    versionNumber(expectedVersion);
    check(validText(reason, 300) && reason.trim(), 'A reason of 1–300 characters is required');
    let response: Revision | undefined;
    const committed = await this.store.commit(async (base, at, s) => {
      const { user, grant: g } = authorized(s, this.proof, 'PLATFORM_ADMIN', 'TENANT_EDITOR');
      const admin = g.role === 'PLATFORM_ADMIN';
      allow(admin || restoreFrom === undefined);
      checkExpected(admin ? base.version : g.versions.length, expectedVersion);
      if (!admin) {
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
      const snapshot =
        restoreFrom === undefined
          ? applyChanges(base, changes)
          : await this.restore(restoreFrom, base.version, at);
      const revision: Revision = {
        version: snapshot.version,
        parentVersion: base.version,
        author: user.display,
        timestamp: new Date().toISOString(),
        reason: reason.trim(),
        snapshot,
      };
      evolve(s, base, snapshot, restoreFrom, user);
      const resource =
        restoreFrom === undefined
          ? JSON.stringify(
              (changes as Change[]).map((c) =>
                c.kind === 'tenant'
                  ? [c.kind, c.tenant.id]
                  : c.kind === 'definition'
                    ? [c.kind, c.definition.key]
                    : [c.kind, c.tenantId, c.key],
              ),
            )
          : 'revision/' + restoreFrom;
      audit(s, user, restoreFrom === undefined ? 'publish' : 'rollback', resource, revision);
      if (!admin) response = localRevision(s, g, snapshot);
      return revision;
    });
    return response ?? committed;
  }
  private async restore(version: number, current: number, at: HistoryReader) {
    versionNumber(version);
    const target = await at(version);
    check(target, 'Revision not found', 'missing');
    check(target.version < current, 'Choose an earlier revision');
    return immutable({ ...structuredClone(target.snapshot), version: nextVersion(current) });
  }
}
