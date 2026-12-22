import type { Work, HistoryItem } from '../application/store.js';
import {
  allow,
  evolve,
  initialSecurity,
  type Security,
  type Audit,
} from '../application/access.js';
import { initialRevision, check, type Revision } from '../core/model.js';
import {
  checkAppend,
  checkExpected,
  type BuildRevision,
  type Store,
} from '../application/store.js';

export class MemoryStore implements Store {
  private readonly revisions: Revision[];
  private security: Security;
  private events: Audit[] = [];
  private tail = Promise.resolve();
  constructor(seed = initialRevision()) {
    this.revisions = [structuredClone(seed)];
    this.security = initialSecurity(seed.snapshot);
  }
  private serialize<T>(fn: () => Promise<T>) {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  access<T>(work: Work<T>, write = false) {
    return this.serialize(async () => {
      const security = structuredClone(this.security);
      const result = await work({
        security,
        tenants: () => this.tenants(),
        definitions: () => this.definitions(),
        overrides: (id) => this.overrides(id),
        forTenant: (id) => this.forTenant(id),
        current: () => this.current(),
        generatedAt: async (v) => this.revisions[v - 1].timestamp,
        at: (v) => this.at(v),
        historyPage: async ({ grantId, through, limit, action }) => {
          if (grantId) {
            const total = security.grants.find((g) => g.id === grantId)!.versions.length;
            const top = Math.min(through, total);
            return Array.from({ length: Math.min(top, limit) }, (_, i) => ({ version: top - i }));
          }
          const actors = new Map(this.events.map((e) => [e.revision, e]));
          const rows: HistoryItem[] = [];
          for (
            let i = Math.min(through, this.revisions.length);
            i > 0 && rows.length < limit;
            i--
          ) {
            const event = actors.get(i);
            if (action && event?.action !== action) continue;
            const { snapshot: _, ...metadata } = this.revisions[i - 1];
            rows.push({ ...metadata, actor: event?.actor ?? null, action: event?.action ?? null });
          }
          return rows;
        },
        audit: async () => structuredClone(this.events.slice(-200).reverse()),
      });
      if (write) this.install(security);
      return result;
    });
  }
  private install(security: Security) {
    this.events.push(...security.events);
    security.events = [];
    this.security = security;
  }
  async init() {}
  async latestVersion() {
    return this.revisions.at(-1)!.version;
  }
  async current() {
    return structuredClone(this.revisions.at(-1)!);
  }
  async forTenant(id: string) {
    const { snapshot } = await this.current();
    check(
      snapshot.tenants.some((t) => t.id === id),
      'Tenant not found',
      'missing',
    );
    return snapshot;
  }
  async tenants() {
    const { version, tenants } = (await this.current()).snapshot;
    return { version, tenants };
  }
  async definitions() {
    const { version, definitions } = (await this.current()).snapshot;
    return { version, definitions };
  }
  async overrides(id: string) {
    const { version, overrides } = await this.forTenant(id);
    return { version, overrides: overrides.filter((row) => row.tenantId === id) };
  }
  async list() {
    return this.revisions.map(({ snapshot: _, ...metadata }) => metadata).reverse();
  }
  async at(version: number) {
    return structuredClone(this.revisions[version - 1]);
  }
  commit(proposal: Revision | BuildRevision, expected?: number) {
    const candidate = typeof proposal === 'function' ? proposal : structuredClone(proposal);
    return this.serialize(async () => {
      const base = (await this.current()).snapshot;
      if (expected !== undefined) checkExpected(base.version, expected);
      const security = structuredClone(this.security);
      const revision =
        typeof candidate === 'function'
          ? await candidate(base, (v) => this.at(v), security)
          : candidate;
      checkAppend(revision, base.version);
      if (typeof candidate !== 'function') {
        allow(!security.users.length);
        evolve(security, base, revision.snapshot);
      }
      this.revisions.push(structuredClone(revision));
      this.install(security);
      return revision;
    });
  }
  async close() {}
}
