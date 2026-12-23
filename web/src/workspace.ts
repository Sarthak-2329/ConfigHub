import type { Revision, Snapshot } from '../../src/core/model';
import type { HistoryItem } from '../../src/application/store';

export type Workspace = { snapshot: Snapshot; history: HistoryItem[] };

let csrf = '';
export function setSession(token: string) {
  csrf = token;
}
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const session = csrf;
  const response = await fetch('/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json', 'X-ConfigHub': '1' } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: signal ?? AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(() => null);
  if (session !== csrf) throw new Error('Session changed. Reload this page.');
  if (response.status === 401 && session && typeof window !== 'undefined')
    window.dispatchEvent(new Event('session-expired'));
  if (!response.ok)
    throw new HttpError(
      response.status,
      data?.message || 'ConfigHub is unavailable. Check the connection and retry.',
    );
  if (!data) throw new Error('Invalid response from ConfigHub.');
  return data as T;
}

// Pin the snapshot to the exact history head. A concurrent write is picked up on the next refresh.
export async function loadWorkspace(
  previous: Workspace | null,
  signal: AbortSignal,
): Promise<Workspace> {
  const history = await api<HistoryItem[]>('/revisions', undefined, signal);
  const head = history[0];
  if (!head) throw new Error('Missing revision history');
  if (
    previous &&
    (head.version < previous.snapshot.version ||
      (head.version === previous.snapshot.version &&
        previous.history[0]?.timestamp === head.timestamp))
  )
    return previous;
  const { snapshot } = await api<Revision>('/revisions/' + head.version, undefined, signal);
  if (snapshot.version !== head.version) throw new Error('Inconsistent revision response');
  return { snapshot, history };
}
