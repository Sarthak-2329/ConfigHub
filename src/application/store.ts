import { check, nextVersion, type Revision } from '../core/model.js';

export type Metadata = Omit<Revision, 'snapshot'>;

export interface Store {
  init(): Promise<void>;
  latestVersion(): Promise<number>;
  current(): Promise<Revision>;
  list(): Promise<Metadata[]>;
  at(version: number): Promise<Revision | undefined>;
  commit(revision: Revision, expected: number): Promise<void>;
  close(): Promise<void>;
}

export function checkExpected(actual: number, expected: number) {
  check(actual === expected, 'Configuration advanced. Refresh and retry.', 'conflict');
}

export function checkAppend(revision: Revision, expected: number) {
  check(
    revision.parentVersion === expected &&
      revision.version === nextVersion(expected) &&
      revision.snapshot.version === revision.version,
    'Inconsistent revision sequence',
  );
}
