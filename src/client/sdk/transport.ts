import { ConfigHubError, requireValid } from './errors.js';
import { decode, validator } from './protocol.js';
import { age, checkTimes, type Validation } from './cache.js';

export interface Transport {
  baseUrl: string;
  tenantId: string;
  apiKey: string;
  identity: string;
  fetcher: typeof fetch;
  timeoutMs: number;
  now: () => number;
}

export function retryDelay(attempt: number, random: () => number, retryAfterMs = 0) {
  const cap = Math.min(30000, 500 * 2 ** Math.min(attempt, 6));
  return Math.min(60000, Math.max(retryAfterMs, Math.floor(cap * (0.5 + random() * 0.5))));
}

function responseError(res: Response, now: number) {
  const status = res.status;
  if (status === 401 || status === 403) return new ConfigHubError('unauthorized', status);
  const raw = res.headers.get('retry-after')?.trim();
  let delay = 0;
  if (raw) {
    if (/^\d+$/.test(raw)) delay = Number(raw) * 1000;
    else if (Number.isFinite(Date.parse(raw))) delay = Math.max(0, Date.parse(raw) - now);
  }
  const code =
    status === 429
      ? 'rate-limit'
      : status >= 500
        ? 'server'
        : status === 408
          ? 'timeout'
          : 'request';
  return new ConfigHubError(code, status, Math.min(delay, 60000));
}

function options(
  t: Transport,
  controller: AbortController,
  headers: Record<string, string>,
): RequestInit {
  return {
    headers: { Authorization: 'Bearer ' + t.apiKey, ...headers },
    signal: controller.signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  };
}

// Abort fetch AND bound the caller's wait even for a custom transport ignoring cancellation.
async function bounded<T>(
  controller: AbortController,
  timeout: number,
  work: () => Promise<T>,
): Promise<T> {
  const { signal } = controller;
  if (signal.aborted) throw new ConfigHubError('closed');
  let rejectAbort!: (reason: unknown) => void;
  const ended = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const cancel = () => rejectAbort(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new ConfigHubError('timeout')), timeout);
  try {
    return await Promise.race([work(), ended]);
  } catch (error) {
    if (signal.aborted && signal.reason instanceof ConfigHubError) throw signal.reason;
    if (error instanceof ConfigHubError) throw error;
    throw new ConfigHubError('network');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
export function retrieve(t: Transport, controller: AbortController, prior?: Validation) {
  return bounded(controller, t.timeoutMs, async () => {
    const validatedAt = t.now();
    const url = t.baseUrl + '/api/sdk/v1/tenants/' + encodeURIComponent(t.tenantId) + '/snapshot';
    const res = await t.fetcher(
      url,
      options(t, controller, {
        Accept: 'application/json',
        ...(prior && { 'If-None-Match': prior.etag }),
      }),
    );
    if (res.status !== 200 && res.status !== 304) {
      void res.body?.cancel().catch(() => {});
      throw responseError(res, t.now());
    }
    const etag = res.headers.get('etag');
    const serverTime = Date.parse(res.headers.get('confighub-validated-at') ?? '');
    let snapshot;
    if (res.status === 304) {
      requireValid(prior && prior.etag === etag);
      snapshot = prior.snapshot;
    } else {
      requireValid(res.headers.get('content-type')?.split(';')[0].trim() === 'application/json');
      const text = await res.text();
      const length = res.headers.get('content-length');
      if (
        length !== null &&
        !res.headers.has('content-encoding') &&
        Number(length) !== Buffer.byteLength(text)
      )
        throw new ConfigHubError('network');
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        throw new ConfigHubError('invalid');
      }
      snapshot = decode(data, t.tenantId, t.identity);
      requireValid(validator(snapshot) === etag);
    }
    const entry = { snapshot, etag, validatedAt, serverTime };
    checkTimes(entry, t.now());
    requireValid(Number.isFinite(age(entry, t.now())));
    return entry;
  });
}

export async function listen(
  t: Transport,
  controller: AbortController,
  idleMs: number,
  onFrame: (hint: string) => void,
) {
  const res = await bounded(controller, t.timeoutMs, () =>
    t.fetcher(t.baseUrl + '/api/stream', options(t, controller, { Accept: 'text/event-stream' })),
  );
  if (res.status !== 200) {
    void res.body?.cancel().catch(() => {});
    throw responseError(res, t.now());
  }
  requireValid(
    res.headers.get('content-type')?.split(';')[0].trim() === 'text/event-stream' && res.body,
  );
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await bounded(controller, idleMs, () => reader.read());
      if (done) throw new ConfigHubError('network');
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replaceAll('\r\n', '\n');
      requireValid(buffer.length <= 65536);
      const frames = buffer.split('\n\n');
      buffer = frames.pop()!;
      // Hints never become data. One complete frame per chunk is enough to revalidate.
      const latest = frames.filter((f) => /^data:/m.test(f)).at(-1);
      if (latest) onFrame(latest);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
