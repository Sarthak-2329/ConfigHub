import {
  applyChanges,
  check,
  fields,
  immutable,
  nextVersion,
  validText,
  versionNumber,
  type Revision,
} from '../core/model.js';
import { checkExpected, type Store } from './store.js';

export class ConfigService {
  constructor(private readonly store: Store) {}

  async revision(version: number) {
    versionNumber(version);
    const target = await this.store.at(version);
    check(target, 'Revision not found', 'missing');
    return target;
  }

  async publish(body: unknown, restoreFrom?: number): Promise<Revision> {
    fields(
      body,
      restoreFrom === undefined
        ? ['reason', 'expectedVersion', 'changes']
        : ['reason', 'expectedVersion'],
    );
    const { expectedVersion, reason, changes } = body;
    versionNumber(expectedVersion);
    check(validText(reason, 300) && reason.trim(), 'A reason of 1–300 characters is required');
    const current = await this.store.current();
    checkExpected(current.version, expectedVersion);

    const snapshot =
      restoreFrom === undefined
        ? applyChanges(current.snapshot, changes)
        : await this.restore(restoreFrom, current.version);
    const revision: Revision = {
      version: snapshot.version,
      parentVersion: current.version,
      author: 'local-admin',
      timestamp: new Date().toISOString(),
      reason: reason.trim(),
      snapshot,
    };
    // The read above can race another writer. Only the store decides the winner.
    await this.store.commit(revision, current.version);
    return revision;
  }

  private async restore(version: number, current: number) {
    const target = await this.revision(version);
    check(target.version < current, 'Choose an earlier revision');
    return immutable({ ...structuredClone(target.snapshot), version: nextVersion(current) });
  }
}
