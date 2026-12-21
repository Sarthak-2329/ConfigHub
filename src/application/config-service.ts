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
import type { HistoryReader, Store } from './store.js';

export class ConfigService {
  constructor(private readonly store: Store) {}

  async revision(version: number, read: HistoryReader = (v) => this.store.at(v)) {
    versionNumber(version);
    const target = await read(version);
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

    return this.store.commit(async (base, at) => {
      const snapshot =
        restoreFrom === undefined
          ? applyChanges(base, changes)
          : await this.restore(restoreFrom, base.version, at);
      return {
        version: snapshot.version,
        parentVersion: base.version,
        author: 'local-admin',
        timestamp: new Date().toISOString(),
        reason: reason.trim(),
        snapshot,
      };
    }, expectedVersion);
  }

  private async restore(version: number, current: number, at: HistoryReader) {
    const target = await this.revision(version, at);
    check(target.version < current, 'Choose an earlier revision');
    return immutable({ ...structuredClone(target.snapshot), version: nextVersion(current) });
  }
}
