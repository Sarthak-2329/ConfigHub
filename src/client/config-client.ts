import { identifier, Resolver, fields, check, type Value, type Kind } from '../core/model.js';

export { ConfigHubClient } from './sdk/index.js';

/** @deprecated Source compatibility for the original numeric API. Use @confighub/sdk for v1. */
export class ConfigClient {
  private resolver?: Resolver;
  private timer?: ReturnType<typeof setInterval>;
  private active?: { controller: AbortController; promise: Promise<boolean> };
  private readonly fetcher: typeof fetch;
  private readonly bearer?: string;
  private generation = 0;
  private forbidden = false;
  private stream?: AbortController;
  constructor(
    private readonly baseUrl: string,
    private readonly tenantId: string,
    credential: string | typeof fetch,
    fetcher: typeof fetch = fetch,
  ) {
    identifier(tenantId);
    this.fetcher = typeof credential === 'function' ? credential : fetcher;
    if (typeof credential === 'string') {
      if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) throw new Error('Invalid SDK credential');
      this.bearer = credential;
    }
  }
  get available() {
    return !!this.resolver;
  }
  private get headers() {
    return this.bearer ? { Authorization: 'Bearer ' + this.bearer } : undefined;
  }
  private checkAccess(res: Response) {
    if (res.status === 401 || res.status === 403) {
      this.generation++;
      this.forbidden = true;
      this.resolver = undefined;
      this.close();
      throw new Error('Configuration unavailable. Access expired or revoked.');
    }
    if (!res.ok) throw new Error('Configuration request failed: ' + res.status);
  }
  get version() {
    return this.resolver?.version ?? 0;
  }

  sync(): Promise<boolean> {
    if (this.forbidden)
      return Promise.reject(new Error('Configuration unavailable. Replace credential.'));
    if (this.active) return this.active.promise;
    const controller = new AbortController();
    const promise = this.refresh(
      AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    ).finally(() => {
      if (this.active?.controller === controller) this.active = undefined;
    });
    this.active = { controller, promise };
    return promise;
  }
  private async refresh(signal: AbortSignal) {
    const path = this.bearer
      ? '/api/tenants/' + encodeURIComponent(this.tenantId) + '/effective'
      : '/api/snapshot';
    const res = await this.fetcher(this.baseUrl.replace(/\/$/, '') + path, {
      signal,
      headers: this.headers,
      redirect: 'error',
      credentials: 'omit',
    });
    this.checkAccess(res);
    const data: unknown = await res.json();
    signal.throwIfAborted();
    const next = new Resolver(this.bearer ? this.fromEffective(data) : data);
    if (next.version <= this.version) return false;
    next.requireTenant(this.tenantId);
    this.resolver = next;
    return true;
  }
  private fromEffective(data: unknown) {
    fields(data, ['version', 'tenantId', 'settings']);
    check(
      data.tenantId === this.tenantId && Array.isArray(data.settings),
      'Invalid effective response',
    );
    const definitions = data.settings.map((entry: unknown) => {
      fields(entry, ['key', 'value']);
      return {
        key: entry.key,
        type: typeof entry.value as Kind,
        description: '',
        defaultValue: entry.value,
      };
    });
    return {
      version: data.version,
      definitions,
      tenants: [{ id: this.tenantId, name: this.tenantId, parentId: null }],
      overrides: [],
    };
  }
  // One live subscription. Recheck access on EOF, including server-side revocation.
  async subscribe() {
    if (!this.bearer || this.forbidden || this.stream) throw new Error('Subscription unavailable');
    const controller = (this.stream = new AbortController());
    try {
      const response = await this.fetcher(this.baseUrl.replace(/\/$/, '') + '/api/stream', {
        headers: this.headers,
        signal: controller.signal,
        redirect: 'error',
        credentials: 'omit',
      });
      this.checkAccess(response);
      if (!response.body) throw new Error('Stream unavailable');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = '';
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += value;
        const frames = pending.split('\n\n');
        pending = frames.pop()!;
        if (frames.some((f) => f.includes('data:'))) await this.sync();
      }
      if (!controller.signal.aborted) await this.sync();
    } finally {
      controller.abort();
      if (this.stream === controller) this.stream = undefined;
    }
  }
  view(): Readonly<{ version: number; get: (key: string) => Value }> {
    if (!this.resolver)
      throw new Error(this.forbidden ? 'Configuration unavailable' : 'No configuration loaded');
    const generation = this.generation;
    const resolver = this.resolver,
      tenant = this.tenantId;
    return Object.freeze({
      version: resolver.version,
      get: (key: string) => {
        if (this.generation !== generation) throw new Error('Configuration unavailable');
        return resolver.resolve(tenant, key).value;
      },
    });
  }
  startPolling(interval = 3000) {
    if (!Number.isSafeInteger(interval) || interval < 1 || interval > 2147483647)
      throw new RangeError('Invalid polling interval');
    if (this.forbidden) throw new Error('Configuration unavailable. Replace credential.');
    if (this.timer !== undefined) return;
    const poll = () => {
      if (!this.active)
        void this.sync().catch(() => {
          /* Keep the last valid view until the next tick. */
        });
    };
    this.timer = setInterval(poll, interval);
    poll();
  }
  close() {
    this.stream?.abort();
    this.stream = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
    this.active?.controller.abort();
    this.active = undefined;
  }
}
