import { identifier, Resolver, type Value } from '../core/model.js';

export class ConfigClient {
  private resolver?: Resolver;
  private timer?: ReturnType<typeof setInterval>;
  private active?: { controller: AbortController; promise: Promise<boolean> };
  constructor(
    private readonly baseUrl: string,
    private readonly tenantId: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    identifier(tenantId);
  }
  get version() {
    return this.resolver?.version ?? 0;
  }

  sync(): Promise<boolean> {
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
    const res = await this.fetcher(`${this.baseUrl.replace(/\/$/, '')}/api/snapshot`, { signal });
    if (!res.ok) throw new Error(`Snapshot request failed: ${res.status}`);
    const snapshot: unknown = await res.json();
    signal.throwIfAborted();
    const next = new Resolver(snapshot);
    if (next.version <= this.version) return false;
    next.requireTenant(this.tenantId);
    this.resolver = next;
    return true;
  }
  view(): Readonly<{ version: number; get: (key: string) => Value }> {
    if (!this.resolver) throw new Error('No configuration loaded');
    const resolver = this.resolver,
      tenant = this.tenantId;
    return Object.freeze({
      version: resolver.version,
      get: (key: string) => resolver.resolve(tenant, key).value,
    });
  }
  startPolling(interval = 3000) {
    if (!Number.isSafeInteger(interval) || interval < 1 || interval > 2147483647)
      throw new RangeError('Invalid polling interval');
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
    clearInterval(this.timer);
    this.timer = undefined;
    this.active?.controller.abort();
    this.active = undefined;
  }
}
