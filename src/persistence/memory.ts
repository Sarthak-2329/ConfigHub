import { initialRevision, check, type Revision } from '../core/model.js';
import {
  checkAppend,
  checkExpected,
  type BuildRevision,
  type Store,
} from '../application/store.js';

export class MemoryStore implements Store {
  private readonly revisions: Revision[] = [initialRevision()];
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
  async commit(proposal: Revision | BuildRevision, expected: number) {
    const revision =
      typeof proposal === 'function'
        ? await this.prepare(proposal, expected)
        : structuredClone(proposal);
    // No await between comparison and append.
    checkExpected(this.revisions.at(-1)!.version, expected);
    checkAppend(revision, expected);
    this.revisions.push(structuredClone(revision));
    return revision;
  }
  private async prepare(build: BuildRevision, expected: number) {
    const base = await this.current();
    checkExpected(base.version, expected);
    return build(base.snapshot, (version) => this.at(version));
  }
  async close() {}
}
