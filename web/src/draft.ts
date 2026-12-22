import {
  applyChanges,
  type Change,
  type Snapshot,
  type Kind,
  type Value,
} from '../../src/core/model';
import type { Conflict } from '../../src/core/conflicts';
import type { Workspace } from './workspace';

export type Batch = { base: Workspace; changes: Change[]; reason: string };
export type Choice = 'keep' | 'latest' | 'cancel';
export function changeAt(batch: Batch, index: number, change?: Change): Batch {
  const changes = batch.changes.slice();
  if (change) changes.splice(index, 1, change);
  else changes.splice(index, 1);
  return { ...batch, changes };
}
export function tentative(batch: Batch, end = batch.changes.length): Snapshot {
  return end ? applyChanges(batch.base.snapshot, batch.changes.slice(0, end)) : batch.base.snapshot;
}
export function rebase(
  batch: Batch,
  current: Workspace,
  result: { latestVersion: number; items: Conflict[] },
  choices: Record<number, Choice>,
): Batch {
  if (
    result.latestVersion !== current.snapshot.version ||
    result.items.length !== batch.changes.length
  )
    throw new Error('The configuration moved again. Check conflicts again.');
  const changes = batch.changes.filter((_, i) => {
    const item = result.items[i],
      choice = choices[i];
    if (item.status === 'compatible') return true;
    if (item.status === 'identical') return false;
    if (!choice || (choice === 'keep' && !item.canKeep))
      throw new Error('Choose how to resolve each conflict.');
    return choice === 'keep';
  });
  return { base: current, changes, reason: batch.reason };
}

export function parseValue(raw: string, type: Kind): Value {
  if (type === 'boolean') return raw === 'true';
  if (type === 'string') return raw;
  if (!raw.trim() || !Number.isFinite(Number(raw))) throw new Error('Enter a finite number.');
  return Number(raw);
}

export function isStale(batch: Batch, current: Workspace) {
  return (
    batch.base.snapshot.version !== current.snapshot.version ||
    batch.base.history[0]?.timestamp !== current.history[0]?.timestamp
  );
}

export function publication(batch: Batch, current: Workspace, previewToken: string) {
  if (isStale(batch, current)) throw new Error('Configuration changed. Review conflicts again.');
  return {
    expectedVersion: batch.base.snapshot.version,
    changes: batch.changes,
    reason: batch.reason,
    previewToken,
  };
}

export function restoration(
  expectedVersion: number,
  currentVersion: number,
  reason: string,
  confirmed: boolean,
  previewToken: string,
) {
  if (expectedVersion !== currentVersion)
    throw new Error('Configuration changed. Preview the restore again.');
  if (!confirmed || !reason.trim()) throw new Error('Confirm the restore and give a reason.');
  return { expectedVersion, reason, confirmed, previewToken };
}
