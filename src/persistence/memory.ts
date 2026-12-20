import { initialRevision, type Revision } from '../core/model.js';
import { checkAppend, checkExpected, type Store } from '../application/store.js';

export class MemoryStore implements Store {
  private readonly revisions: Revision[] = [initialRevision()];
  async init() {}
  async latestVersion() {
    return this.revisions.at(-1)!.version;
  }
  async current() {
    return structuredClone(this.revisions.at(-1)!);
  }
  async list() {
    return this.revisions.map(({ snapshot: _, ...metadata }) => metadata).reverse();
  }
  async at(version: number) {
    return structuredClone(this.revisions[version - 1]);
  }
  async commit(revision: Revision, expected: number) {
    // No await between comparison and append.
    checkExpected(this.revisions.at(-1)!.version, expected);
    checkAppend(revision, expected);
    this.revisions.push(structuredClone(revision));
  }
  async close() {}
}
