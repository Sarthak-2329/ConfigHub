import {
  type SnapshotCache,
  MemoryCache,
  age,
  encodeCache,
  decodeCache,
  type Validation,
} from './cache.js';
import { ConfigHubError, requireValid, type ErrorCode } from './errors.js';
import { fingerprint, sha256, validId, type Kind, type Scalar } from './protocol.js';
import { listen, retrieve, retryDelay, type Transport } from './transport.js';

export type ClientState =
  | 'uninitialized'
  | 'fresh'
  | 'stale'
  | 'offline'
  | 'unauthorized'
  | 'unavailable'
  | 'closed';
export interface ClientStatus {
  readonly state: ClientState;
  readonly version?: string;
  readonly ageMs?: number;
  readonly stream: 'connected' | 'disconnected' | 'disabled';
  readonly lastError?: ErrorCode;
  readonly streamError?: ErrorCode;
  readonly cacheError: boolean;
  readonly retryInMs?: number;
}
export interface ClientOptions {
  baseUrl: string;
  apiKey: string;
  tenantId: string;
  sync?: 'manual' | 'poll' | 'sse';
  pollMs?: number;
  timeoutMs?: number;
  streamIdleMs?: number;
  cache?: SnapshotCache;
  offline?: { maxAgeMs: number };
  onError?: (error: ConfigHubError) => void;
  fetcher?: typeof fetch;
  random?: () => number;
  now?: () => number;
  monotonic?: () => number;
}
type Values = { string: string; number: number; boolean: boolean };
export interface ConfigView {
  readonly version: string;
  readonly tenantId: string;
  get(key: string): Scalar;
  get<K extends Kind>(key: string, type: K, fallback?: Values[K]): Values[K];
}
type Listener = (view: ConfigView) => void;

function interval(n: number) {
  requireValid(Number.isSafeInteger(n) && n >= 1 && n <= 2147483647, 'options');
  return n;
}
function origin(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ConfigHubError('options');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  requireValid(
    !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/' &&
      (url.protocol === 'https:' || (local && url.protocol === 'http:')),
    'options',
  );
  return url.origin;
}
function safeClock(options: ClientOptions) {
  const wall = options.now ?? Date.now;
  const monotonic = options.monotonic ?? (options.now ? wall : () => performance.now());
  let high = wall(),
    tick = monotonic();
  return () => {
    const current = monotonic();
    // Never regain read time by turning the system clock back while running.
    high = Math.max(wall(), high + Math.max(0, current - tick));
    tick = Math.max(tick, current);
    return Math.floor(high);
  };
}
export class ConfigHubClient {
  readonly #transport: Transport;
  readonly #key: string;
  readonly #cache: SnapshotCache;
  readonly #offline: number;
  readonly #mode: 'manual' | 'poll' | 'sse';
  readonly #pollMs: number;
  readonly #idleMs: number;
  readonly #random: () => number;
  readonly #onError?: ClientOptions['onError'];
  readonly #listeners = new Set<Listener>();
  #entry?: Validation;
  #lookup?: ReadonlyMap<string, Scalar>;
  #readDisk = false;
  #writes = Promise.resolve();
  #cacheError = false;
  #closed = false;
  #unauthorized = false;
  #lastError?: ConfigHubError;
  #disconnected = false;
  #streamError?: ConfigHubError;
  #active?: Promise<boolean>;
  #request?: AbortController;
  #stream?: AbortController;
  #streamTask?: Promise<void>;
  #connected = false;
  #timer?: ReturnType<typeof setTimeout>;
  #due = Infinity;
  #streamDue = Infinity;
  #failures = 0;
  #disconnects = 0;
  #queued = false;
  #halted = false;
  constructor(options: ClientOptions) {
    const { tenantId, apiKey } = options;
    requireValid(
      validId(tenantId) && typeof apiKey === 'string' && /^[A-Za-z0-9_-]{43}$/.test(apiKey),
      'options',
    );
    const baseUrl = origin(options.baseUrl);
    const identity = fingerprint(sha256(apiKey));
    this.#transport = {
      baseUrl,
      apiKey,
      identity,
      tenantId,
      now: safeClock(options),
      fetcher: options.fetcher ?? fetch,
      timeoutMs: interval(options.timeoutMs ?? 5000),
    };
    this.#key = sha256(JSON.stringify([baseUrl, identity, tenantId]));
    this.#cache = options.cache ?? new MemoryCache();
    this.#offline = options.offline ? interval(options.offline.maxAgeMs) : 0;
    this.#mode = options.sync ?? 'sse';
    requireValid(['manual', 'poll', 'sse'].includes(this.#mode), 'options');
    this.#pollMs = interval(options.pollMs ?? 15000);
    this.#idleMs = interval(options.streamIdleMs ?? 35000);
    this.#random = options.random ?? Math.random;
    this.#onError = options.onError;
  }
  get #now() {
    return this.#transport.now();
  }
  get #ended() {
    return this.#closed || this.#unauthorized;
  }
  #assertOpen() {
    if (this.#closed) throw new ConfigHubError('closed');
    if (this.#unauthorized) throw new ConfigHubError('unauthorized');
  }
  #state(entry = this.#entry): ClientState {
    if (this.#closed) return 'closed';
    if (this.#unauthorized) return 'unauthorized';
    if (!entry) return this.#lastError ? 'unavailable' : 'uninitialized';
    const elapsed = age(entry, this.#now);
    if (this.#disconnected) return elapsed < this.#offline ? 'offline' : 'unavailable';
    if (elapsed < entry.snapshot.freshForMs) return 'fresh';
    return elapsed < this.#offline ? 'stale' : 'unavailable';
  }
  status(): ClientStatus {
    const state = this.#state();
    const retry = this.#failures ? this.#due : this.#streamDue;
    return Object.freeze({
      state,
      version: this.#entry?.snapshot.version,
      ageMs: this.#entry ? this.#now - this.#entry.validatedAt : undefined,
      stream: this.#mode !== 'sse' ? 'disabled' : this.#connected ? 'connected' : 'disconnected',
      lastError: this.#lastError?.code,
      streamError: this.#streamError?.code,
      cacheError: this.#cacheError,
      retryInMs:
        this.#mode !== 'manual' && Number.isFinite(retry)
          ? Math.max(0, retry - this.#now)
          : undefined,
    });
  }
  #checkRead(entry?: Validation): asserts entry is Validation {
    this.#assertOpen();
    requireValid(entry && this.#state(entry) !== 'unavailable', 'unavailable');
  }
  view(): ConfigView {
    const entry = this.#entry;
    this.#checkRead(entry);
    return this.#pinned(entry);
  }
  #pinned(entry: Validation) {
    const lookup = this.#lookup!;
    // Only getters escape. They share the exact immutable candidate, never a mutable current map.
    const get = (key: string, type?: Kind, fallback?: Scalar) => {
      this.#checkRead(entry);
      requireValid(validId(key), 'missing-key');
      const value = lookup.get(key) ?? fallback;
      requireValid(value !== undefined, 'missing-key');
      requireValid(!type || typeof value === type, 'wrong-type');
      return value;
    };
    return Object.freeze({
      tenantId: entry.snapshot.tenantId,
      version: entry.snapshot.version,
      get,
    }) as ConfigView;
  }
  onUpdate(listener: Listener) {
    this.#assertOpen();
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #report(error: ConfigHubError) {
    try {
      void Promise.resolve(this.#onError?.(error)).catch(() => {});
    } catch {
      /* Observers cannot drive synchronization. */
    }
  }
  #install(entry: Validation) {
    const changed = this.#entry?.etag !== entry.etag;
    if (changed) this.#lookup = new Map(entry.snapshot.settings.map((row) => [row.key, row.value]));
    this.#entry = entry;
    if (changed) {
      const view = this.#pinned(entry);
      for (const listener of [...this.#listeners]) {
        if (this.#ended) break;
        try {
          void Promise.resolve(listener(view)).catch(() =>
            this.#report(new ConfigHubError('listener')),
          );
        } catch {
          this.#report(new ConfigHubError('listener'));
        }
      }
    }
    return changed;
  }
  #persist(entry?: Validation) {
    // A revocation delete must run after any outstanding write of the old snapshot.
    this.#writes = this.#writes
      .then(async () => {
        if (!entry) await this.#cache.delete(this.#key);
        else if (!this.#unauthorized)
          await this.#cache.write(this.#key, encodeCache(entry, this.#key, this.#transport.apiKey));
      })
      .catch(() => {
        this.#cacheError = true;
        this.#report(new ConfigHubError('cache'));
      });
    return this.#writes;
  }
  async #restore() {
    if (this.#readDisk) return;
    this.#readDisk = true;
    const t = this.#transport;
    let raw: string | null = null;
    try {
      raw = await this.#cache.read(this.#key);
      if (raw !== null)
        return decodeCache(raw, this.#key, t.apiKey, t.identity, t.tenantId, this.#now);
    } catch {
      this.#cacheError = true;
      this.#report(new ConfigHubError('cache'));
      if (raw !== null) await this.#persist();
    }
  }
  async initialize() {
    await this.refresh();
  }
  refresh(): Promise<boolean> {
    if (this.#ended)
      return Promise.reject(new ConfigHubError(this.#closed ? 'closed' : 'unauthorized'));
    if (this.#active) return this.#active;
    clearTimeout(this.#timer);
    const request = (this.#request = new AbortController());
    this.#active = this.#sync(request).finally(() => {
      this.#request = undefined;
      this.#active = undefined;
      if (this.#queued && !this.#failures && !this.#halted) this.#due = this.#now;
      this.#queued = false;
      this.#schedule();
    });
    return this.#active;
  }
  async #sync(request: AbortController) {
    const prior = this.#entry ?? (await this.#restore());
    this.#assertOpen();
    try {
      const entry = await retrieve(this.#transport, request, prior);
      this.#assertOpen();
      requireValid(age(entry, this.#now) < entry.snapshot.freshForMs);
      this.#failures = 0;
      this.#lastError = undefined;
      this.#disconnected = false;
      this.#halted = false;
      this.#due = this.#now + this.#pollMs;
      const changed = this.#install(entry);
      await this.#persist(entry);
      this.#assertOpen();
      if (this.#mode === 'sse' && !this.#stream && this.#streamDue === Infinity) this.#connect();
      return changed;
    } catch (e) {
      if (this.#ended) throw new ConfigHubError(this.#closed ? 'closed' : 'unauthorized');
      const error = e instanceof ConfigHubError ? e : new ConfigHubError('network');
      this.#lastError = error;
      if (!error.retryable) this.#failures = 0;
      if (error.code === 'unauthorized') await this.#deny();
      else if (error.retryable) {
        this.#disconnected = true;
        this.#due = this.#now + retryDelay(this.#failures++, this.#random, error.retryAfterMs);
      } else this.#halt();
      this.#report(error);
      if (
        error.retryable &&
        !this.#ended &&
        !this.#entry &&
        prior &&
        age(prior, this.#now) < this.#offline
      )
        return this.#install(prior);
      throw error;
    } finally {
      request.abort();
    }
  }
  #hint() {
    if (this.#ended || this.#halted || this.#failures) return;
    if (this.#active) this.#queued = true;
    else {
      this.#due = this.#now;
      this.#schedule();
    }
  }
  #connect() {
    if (this.#ended || this.#halted || this.#stream) return;
    const controller = (this.#stream = new AbortController());
    this.#streamDue = Infinity;
    let last: string | undefined;
    const opened = this.#now;
    this.#streamTask = listen(this.#transport, controller, this.#idleMs, (frame) => {
      if (controller.signal.aborted || frame === last) return;
      last = frame;
      this.#connected = true;
      this.#streamError = undefined;
      this.#hint();
    })
      .catch(async (e) => {
        if (
          this.#ended ||
          this.#halted ||
          (controller.signal.aborted && controller.signal.reason?.code !== 'timeout')
        )
          return;
        const error = e instanceof ConfigHubError ? e : new ConfigHubError('network');
        this.#streamError = error;
        if (error.code === 'unauthorized') await this.#deny();
        else if (!error.retryable) this.#halt();
        else {
          if (last && this.#now - opened >= this.#idleMs) this.#disconnects = 0;
          this.#streamDue =
            this.#now + retryDelay(this.#disconnects++, this.#random, error.retryAfterMs);
          // A normal EOF can mean the server just revoked our grant.
          if (last && !error.retryAfterMs) this.#hint();
        }
        this.#report(error);
      })
      .finally(() => {
        controller.abort();
        this.#connected = false;
        this.#stream = undefined;
        this.#schedule();
      });
  }
  // One scheduler owns periodic refresh, recoverable GET failures and SSE reconnection.
  #schedule() {
    clearTimeout(this.#timer);
    if (this.#ended || this.#active || this.#halted || this.#mode === 'manual') return;
    const due = this.#failures ? this.#due : Math.min(this.#due, this.#streamDue);
    if (!Number.isFinite(due)) return;
    this.#timer = setTimeout(
      () => {
        if (this.#ended) return;
        if (!this.#failures && this.#streamDue <= this.#now) this.#connect();
        if (this.#due <= this.#now)
          void this.refresh().catch(() => {
            /* status and onError report failures */
          });
        else this.#schedule();
      },
      Math.max(0, due - this.#now),
    );
  }
  #halt() {
    this.#halted = true;
    this.#due = this.#streamDue = Infinity;
    clearTimeout(this.#timer);
    this.#stream?.abort();
  }
  async #deny() {
    if (this.#unauthorized) return this.#writes;
    this.#unauthorized = true;
    this.#entry = this.#lookup = undefined;
    this.#listeners.clear();
    this.#halt();
    this.#request?.abort(new ConfigHubError('unauthorized'));
    await this.#persist();
  }
  async close() {
    this.#closed = true;
    this.#halt();
    this.#listeners.clear();
    this.#request?.abort(new ConfigHubError('closed'));
    this.#entry = this.#lookup = undefined;
    await Promise.allSettled([this.#active, this.#streamTask, this.#writes]);
  }
}
