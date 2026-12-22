import type { Change, Effective, Revision, Snapshot } from '../../src/core/model';

type Meta = Omit<Revision, 'snapshot'>;
export type Workspace = { snapshot: Snapshot; history: Meta[] };
type Operation =
  | { type: 'edit'; setting: Effective }
  | { type: 'tenant' }
  | { type: 'definition' }
  | { type: 'rollback'; target: number };
export type Draft = { base: Workspace; tenant: string; operation: Operation };

let csrf = '';
export function setSession(token: string) {
  csrf = token;
}
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json', 'X-ConfigHub': '1' } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: signal ?? AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (response.status === 401 && csrf && typeof window !== 'undefined')
    window.dispatchEvent(new Event('session-expired'));
  if (!response.ok) throw new Error(data.message || 'Request failed');
  return data as T;
}

// Pin the snapshot to the exact history head. A concurrent write is picked up on the next refresh.
export async function loadWorkspace(
  previous: Workspace | null,
  signal: AbortSignal,
): Promise<Workspace> {
  const history = await api<Meta[]>('/revisions', undefined, signal);
  const head = history[0];
  if (!head) throw new Error('Missing revision history');
  if (
    previous &&
    previous.history.at(-1)?.timestamp === history.at(-1)?.timestamp &&
    head.version <= previous.snapshot.version
  )
    return previous;
  const { snapshot } = await api<Revision>('/revisions/' + head.version, undefined, signal);
  if (snapshot.version !== head.version) throw new Error('Inconsistent revision response');
  return { snapshot, history };
}

export function isStale(draft: Draft, current: Workspace) {
  return (
    draft.base.snapshot.version !== current.snapshot.version ||
    draft.base.history.at(-1)?.timestamp !== current.history.at(-1)?.timestamp
  );
}

function numeric(raw: string) {
  if (!raw.trim() || !Number.isFinite(Number(raw))) throw new Error('Enter a finite number');
  return Number(raw);
}

export function publication(draft: Draft, current: Workspace, form: Record<string, string>) {
  if (isStale(draft, current))
    throw new Error('Configuration changed. Reopen the form to review the latest values.');
  const { operation, tenant } = draft;
  const body = { expectedVersion: draft.base.snapshot.version, reason: form.reason };
  if (operation.type === 'rollback') return { path: '/rollback/' + operation.target, body };
  let change: Change;
  if (operation.type === 'tenant') {
    change = { kind: 'tenant', tenant: { id: form.id, name: form.name, parentId: form.parentId } };
  } else if (operation.type === 'edit' && form.mode === 'inherit') {
    change = { kind: 'unset', tenantId: tenant, key: operation.setting.key };
  } else {
    const type = operation.type === 'edit' ? operation.setting.definition.type : form.type;
    if (type !== 'number' && type !== 'boolean' && type !== 'string')
      throw new Error('Invalid type');
    const value =
      type === 'boolean'
        ? form.value === 'true'
        : type === 'number'
          ? numeric(form.value)
          : form.value;
    change =
      operation.type === 'edit'
        ? { kind: 'set', tenantId: tenant, key: operation.setting.key, value }
        : {
            kind: 'definition',
            definition: {
              key: form.key,
              type,
              defaultValue: value,
              description: form.description || '',
              ...(type === 'number' && form.min?.trim() ? { min: numeric(form.min) } : {}),
              ...(type === 'number' && form.max?.trim() ? { max: numeric(form.max) } : {}),
            },
          };
  }
  return { path: '/changes', body: { ...body, changes: [change] } };
}
