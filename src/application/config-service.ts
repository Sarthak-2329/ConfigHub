import {
  protocol,
  sha256,
  fingerprint,
  type Snapshot as SdkSnapshot,
  type Setting,
} from '../client/sdk/protocol.js';
import {
  check,
  fields,
  validText,
  versionNumber,
  identifier,
  Resolver,
  type Revision,
  type Snapshot,
} from '../core/model.js';
import { type Store } from './store.js';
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

import { measure } from '../operations.js';
import { historical, prepare, resolveDraft, scoped } from './review.js';
import { compare, resource } from '../core/comparison.js';
import { page } from './history.js';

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
    if (operation === 'history') return this.history({}).then(({ items }) => items);
    return this.store.access(
      async ({ security: s, current, at, tenants, definitions, overrides, forTenant }) => {
        const { grant: g } = authorized(
          s,
          this.proof,
          ...humans,
          ...(operation === 'effective' ? ['SDK_CLIENT' as const] : []),
        );
        const admin = g.role === 'PLATFORM_ADMIN';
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

  history(query: unknown) {
    return this.store.access(
      async ({ security, historyPage }) => {
        const { grant } = authorized(security, this.proof, ...humans);
        return page(historyPage, grant, this.proof, query);
      },
      false,
      this.proof.digest,
      true,
    );
  }
  compare(from: number, to?: number) {
    return this.store.access(
      async ({ security: s, at, current }) => {
        const { grant: g } = authorized(s, this.proof, ...humans);
        const a = await historical(at, g, from);
        const b = to === undefined ? await current() : await historical(at, g, to);
        const end = to ?? (g.role === 'PLATFORM_ADMIN' ? b.version : g.versions.length);
        return {
          from,
          to: end,
          diff: compare(scoped(s, g, a.snapshot, from), scoped(s, g, b.snapshot, end)),
        };
      },
      false,
      this.proof.digest,
    );
  }
  preview(body: unknown, restoreFrom?: number) {
    fields(body, restoreFrom === undefined ? ['expectedVersion', 'changes'] : ['expectedVersion']);
    return this.store.access(
      async ({ security, current, at }) => {
        const candidate = await prepare(
          security,
          this.proof,
          (await current()).snapshot,
          at,
          body,
          restoreFrom,
        );
        return candidate.review();
      },
      false,
      restoreFrom === undefined ? this.proof.digest : undefined,
    );
  }
  rebase(body: unknown) {
    fields(body, ['expectedVersion', 'changes']);
    const version = body.expectedVersion;
    versionNumber(version);
    return this.store.access(
      async ({ security: s, current, at }) => {
        const { grant } = authorized(s, this.proof, 'PLATFORM_ADMIN', 'TENANT_EDITOR');
        const prior = await historical(at, grant, version);
        return resolveDraft(s, this.proof, prior.snapshot, (await current()).snapshot, body);
      },
      false,
      this.proof.digest,
    );
  }
  async publish(body: unknown, restoreFrom?: number, reviewed = false) {
    fields(
      body,
      restoreFrom === undefined
        ? ['reason', 'expectedVersion', 'changes', 'previewToken']
        : ['reason', 'expectedVersion', 'previewToken', 'confirmed'],
    );
    const { reason, previewToken } = body;
    versionNumber(body.expectedVersion);
    check(validText(reason, 300) && reason.trim(), 'A reason of 1–300 characters is required');
    let response: Revision | undefined;
    const committed = await this.store.commit(async (base, at, s) => {
      const { user, grant, snapshot, operations, review } = await prepare(
        s,
        this.proof,
        base,
        at,
        body,
        restoreFrom,
      );
      if (restoreFrom !== undefined)
        check(body.confirmed === true, 'Explicit restore confirmation required');
      if (
        reviewed ||
        restoreFrom !== undefined ||
        previewToken !== undefined ||
        operations.some((c) => c.kind === 'revise')
      ) {
        check(typeof previewToken === 'string' && previewToken.length === 43, 'Preview required');
        check(
          review().previewToken === previewToken,
          'Preview changed. Review the current impact again.',
          'conflict',
        );
      }
      const revision: Revision = {
        version: snapshot.version,
        parentVersion: base.version,
        author: user.display,
        timestamp: new Date().toISOString(),
        reason: reason.trim(),
        snapshot,
      };
      measure('grant_evolution', () => evolve(s, base, snapshot, restoreFrom, user));
      const affected =
        restoreFrom === undefined
          ? JSON.stringify(operations.map(resource))
          : 'revision/' + restoreFrom;
      audit(s, user, restoreFrom === undefined ? 'publish' : 'rollback', affected, revision);
      if (grant.role !== 'PLATFORM_ADMIN') response = localRevision(s, grant, snapshot);
      return revision;
    });
    return response ?? committed;
  }
}
