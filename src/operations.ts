import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import type { RequestHandler } from 'express';
import type { Pool } from 'pg';

const levels = ['debug', 'info', 'warn', 'error', 'silent'] as const;
type Level = (typeof levels)[number];
type Phase =
  | 'head_query'
  | 'publication_transaction'
  | 'preview'
  | 'impact'
  | 'review_token'
  | 'grant_evolution'
  | 'load_base'
  | 'write_projection'
  | 'load_security';
const context = new AsyncLocalStorage<{ ops: Operations; id: string }>();
export function timing(phase: Phase) {
  const ops = context.getStore()?.ops;
  const start = performance.now();
  return () => ops?.duration.observe({ phase }, (performance.now() - start) / 1000);
}
export function measure<T>(phase: Phase, fn: () => T) {
  const stop = timing(phase);
  try {
    return fn();
  } finally {
    stop();
  }
}
export async function timed<T>(phase: Phase, fn: () => Promise<T>) {
  const stop = timing(phase);
  try {
    return await fn();
  } finally {
    stop();
  }
}
export function dbFailure(event: 'transaction_failure' | 'connection_failure') {
  context.getStore()?.ops.log('error', event);
}
export type OpsOptions = {
  instance?: string;
  level?: string;
  token?: string;
  sink?: (line: string) => void;
};
const buckets = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
export class Operations {
  readonly registry = new Registry();
  private readonly registers = [this.registry];
  private readonly http = new Counter({
    name: 'confighub_http_requests_total',
    help: 'Completed requests, 499 for interrupted responses',
    labelNames: ['method', 'route', 'status'] as const,
    registers: this.registers,
  });
  private readonly latency = new Histogram({
    name: 'confighub_http_duration_seconds',
    help: 'Time to response completion excluding event streams',
    labelNames: ['method', 'route'] as const,
    registers: this.registers,
    buckets,
  });
  private readonly active = new Gauge({
    name: 'confighub_http_active',
    help: 'In-flight requests including streams',
    registers: this.registers,
  });
  readonly streams = new Gauge({
    name: 'confighub_sse_active',
    help: 'Open event streams',
    registers: this.registers,
  });
  readonly events = new Counter({
    name: 'confighub_sse_events_total',
    help: 'Lifecycle events and accepted notification writes',
    labelNames: ['event'] as const,
    registers: this.registers,
  });
  readonly publications = new Counter({
    name: 'confighub_publications_total',
    help: 'Submission outcomes including restores',
    labelNames: ['outcome'] as const,
    registers: this.registers,
  });
  private readonly sdk = new Counter({
    name: 'confighub_sdk_snapshots_total',
    help: 'Conditional SDK delivery outcomes',
    labelNames: ['status'] as const,
    registers: this.registers,
  });
  readonly duration = new Histogram({
    name: 'confighub_operation_duration_seconds',
    help: 'Application phases. head_query includes SQL and network, not pure lock wait',
    labelNames: ['phase'] as const,
    registers: this.registers,
    buckets,
  });
  private readonly pool = new Gauge({
    name: 'confighub_pool_connections',
    help: 'PostgreSQL pool state',
    labelNames: ['state'] as const,
    registers: this.registers,
  });
  private readonly rss = new Gauge({
    name: 'process_resident_memory_bytes',
    help: 'Node resident memory',
    registers: this.registers,
  });
  private readonly cpu = new Gauge({
    name: 'confighub_process_cpu_seconds',
    help: 'Cumulative process user and system CPU time',
    registers: this.registers,
  });
  private readonly elu = new Gauge({
    name: 'confighub_event_loop_utilization',
    help: 'Fraction of time active since last scrape',
    registers: this.registers,
  });
  private last = performance.eventLoopUtilization();
  private database?: Pool;
  private readonly threshold: number;
  readonly instance: string;
  draining = false;
  private readonly pending = new Set<Promise<unknown>>();
  constructor(private readonly options: OpsOptions = {}) {
    this.instance = options.instance ?? 'local';
    this.threshold = levels.indexOf((options.level ?? 'silent') as Level);
    if (this.threshold < 0 || !/^[A-Za-z0-9_.-]{1,48}$/.test(this.instance))
      throw new Error('Invalid LOG_LEVEL or INSTANCE_ID');
    if (options.token && !/^[A-Za-z0-9_-]{32,128}$/.test(options.token))
      throw new Error('Use a random METRICS_TOKEN of at least 32 URL-safe characters');
    this.registry.setDefaultLabels({ instance_id: this.instance });
  }
  attach(pool: Pool) {
    this.database = pool;
  }
  async track<T>(work: Promise<T>) {
    this.pending.add(work);
    try {
      return await work;
    } finally {
      this.pending.delete(work);
    }
  }
  async settled() {
    await Promise.allSettled(this.pending);
  }
  log(
    level: Level,
    event: string,
    fields: {
      sqlState?: string;
      method?: string;
      route?: string;
      status?: number;
      durationMs?: number;
      outcome?: string;
    } = {},
    requestId = context.getStore()?.id,
  ) {
    if (levels.indexOf(level) < this.threshold) return;
    try {
      (this.options.sink ?? console.log)(
        JSON.stringify({
          time: new Date().toISOString(),
          level,
          instance: this.instance,
          requestId,
          event,
          ...fields,
        }),
      );
    } catch {
      /* A broken sink must not change a transaction or its response. */
    }
  }
  get requestId() {
    return context.getStore()?.id;
  }
  middleware: RequestHandler = (req, res, next) => {
    const id = randomUUID();
    res.set({ 'X-Request-Id': id, 'X-ConfigHub-Instance': this.instance });
    const start = performance.now();
    this.active.inc();
    res.once('close', () => {
      const path: unknown = req.route?.path;
      // Only use route templates registered in our code, including pre-auth SDK rejections.
      const route =
        typeof path === 'string'
          ? path
          : Array.isArray(path)
            ? (path.find((template: string) =>
                new RegExp('^' + template.replace(':version', '[^/]+') + '/?$', 'i').test(req.path),
              ) ?? 'unmatched')
            : /^\/api\/sdk\/v1\/tenants\/[^/]+\/snapshot\/?$/i.test(req.path)
              ? '/api/sdk/v1/tenants/:id/snapshot'
              : 'unmatched';
      const method = ['GET', 'HEAD', 'POST', 'OPTIONS', 'PUT', 'DELETE', 'PATCH'].includes(
        req.method,
      )
        ? req.method
        : 'OTHER';
      const status = res.writableFinished ? res.statusCode : 499;
      const durationMs = Math.round((performance.now() - start) * 1000) / 1000;
      this.active.dec();
      this.http.inc({ method, route, status });
      if (route !== '/api/stream') this.latency.observe({ method, route }, durationMs / 1000);
      if (route.includes('/sdk/')) this.sdk.inc({ status });
      const fields = { method, route, status, durationMs };
      if (status === 401 || status === 403 || status === 429)
        this.log('warn', 'access_denied', fields, id);
      this.log(
        status >= 500
          ? 'error'
          : status >= 400
            ? 'warn'
            : ['/readyz', '/livez', '/metrics'].includes(route)
              ? 'debug'
              : 'info',
        'http',
        fields,
        id,
      );
    });
    context.run({ id, ops: this }, next);
  };
  metrics: RequestHandler = async (req, res) => {
    if (!this.options.token || req.get('authorization') !== 'Bearer ' + this.options.token) {
      res.status(404).end();
      return;
    }
    const db = this.database;
    if (db) {
      this.pool.set({ state: 'busy' }, db.totalCount - db.idleCount);
      this.pool.set({ state: 'idle' }, db.idleCount);
      this.pool.set({ state: 'waiting' }, db.waitingCount);
      this.pool.set({ state: 'limit' }, db.options.max);
    }
    this.rss.set(process.memoryUsage.rss());
    const cpu = process.cpuUsage();
    this.cpu.set((cpu.system + cpu.user) / 1e6);
    this.elu.set(performance.eventLoopUtilization(this.last).utilization);
    this.last = performance.eventLoopUtilization();
    res
      .set({ 'Cache-Control': 'no-store', 'Content-Type': this.registry.contentType })
      .end(await this.registry.metrics());
  };
}
