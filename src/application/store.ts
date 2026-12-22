import type { Security, Audit } from './access.js';
import { check, nextVersion, Resolver, type Revision, type Snapshot } from '../core/model.js';

export type Metadata = Omit<Revision, 'snapshot'>;

export type HistoryItem = { version: number } & Partial<Metadata> & {
    actor?: string | null;
    action?: string | null;
  };
export type PageRequest = { grantId?: string; through: number; limit: number; action?: string };
export type HistoryPage = (query: PageRequest) => Promise<HistoryItem[]>;
export type HistoryReader = (version: number) => Promise<Revision | undefined>;
export type BuildRevision = (
  base: Snapshot,
  at: HistoryReader,
  security: Security,
) => Promise<Revision>;
export interface Context extends Pick<
  Store,
  'tenants' | 'definitions' | 'overrides' | 'forTenant'
> {
  security: Security;
  current(): Promise<Revision>;
  at: HistoryReader;
  generatedAt(version: number): Promise<string>;
  historyPage: HistoryPage;
  audit(): Promise<Audit[]>;
}
export type Work<T> = (ctx: Context) => Promise<T>;
export type Section<K extends Exclude<keyof Snapshot, 'version'>> = Pick<Snapshot, 'version' | K>;

export interface Store {
  init(): Promise<void>;
  ready?(): Promise<boolean>;
  latestVersion(): Promise<number>;
  current(): Promise<Revision>;
  forTenant(id: string): Promise<Snapshot>;
  tenants(): Promise<Section<'tenants'>>;
  definitions(): Promise<Section<'definitions'>>;
  overrides(id: string): Promise<Section<'overrides'>>;
  list(): Promise<Metadata[]>;
  at(version: number): Promise<Revision | undefined>;
  access<T>(
    work: Work<T>,
    write?: boolean,
    readerDigest?: string,
    skipVersions?: boolean,
  ): Promise<T>;
  commit(proposal: Revision | BuildRevision, expected?: number): Promise<Revision>;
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
  // Validate supplied candidates and restored archives before changing either store.
  new Resolver(revision.snapshot);
}
