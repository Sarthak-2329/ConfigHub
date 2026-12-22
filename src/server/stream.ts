import { Operations } from '../operations.js';
import type { Response } from 'express';
import type { Store } from '../application/store.js';
import type { Proof } from '../application/access.js';
import { ConfigService } from '../application/config-service.js';

type Client = {
  id?: string;
  service: ConfigService;
  last: number;
  lease: ReturnType<typeof setTimeout>;
};
export class VersionStream {
  private readonly clients = new Map<Response, Client>();
  private pollTimer?: ReturnType<typeof setInterval>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private polling = false;
  private queued = false;
  private stopping = false;
  constructor(
    private readonly store: Store,
    readonly ops = new Operations(),
  ) {}
  connect(res: Response, proof: Proof) {
    if (this.stopping || res.destroyed || res.writableEnded) {
      res.end();
      return;
    }
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const client: Client = {
      service: new ConfigService(this.store, proof),
      id: this.ops.requestId,
      last: 0,
      lease: setTimeout(() => this.drop(res), 5000),
    };
    this.clients.set(res, client);
    this.ops.streams.inc();
    this.ops.events.inc({ event: 'connected' });
    this.ops.log('info', 'sse_open');
    res.once('close', () => this.remove(res));
    res.once('error', () => this.drop(res));
    res.flushHeaders();
    if (this.clients.size === 1) {
      this.pollTimer = setInterval(() => void this.poll(), 2000);
      this.heartbeat = setInterval(() => {
        for (const res of this.clients.keys()) this.write(res, ': heartbeat\n\n');
      }, 15000);
    }
    void this.refresh(res, client, () => this.store.latestVersion());
  }
  private remove(res: Response) {
    const client = this.clients.get(res);
    if (!client) return;
    clearTimeout(client.lease);
    this.ops.streams.dec();
    this.ops.events.inc({ event: 'disconnected' });
    this.ops.log('info', 'sse_close', {}, client.id);
    this.clients.delete(res);
    if (!this.clients.size) {
      clearInterval(this.pollTimer);
      clearInterval(this.heartbeat);
    }
  }
  private drop(res: Response) {
    this.remove(res);
    res.end();
  }
  private write(res: Response, data: string) {
    if (!this.clients.has(res) || res.destroyed || res.writableEnded) return;
    try {
      if (res.write(data)) {
        if (data.startsWith('id:')) this.ops.events.inc({ event: 'notification' });
        return;
      }
      this.ops.events.inc({ event: 'backpressure' });
    } catch {
      /* broken socket */
    }
    this.remove(res);
    res.destroy();
  }
  private async refresh(res: Response, client: Client, head: () => Promise<number>) {
    const started = Date.now();
    try {
      const latest = await head();
      const version = (await client.service.hint()) ?? latest;
      if (!this.clients.has(res)) return;
      const remaining = started + 5000 - Date.now();
      if (remaining <= 0) return this.drop(res);
      clearTimeout(client.lease);
      client.lease = setTimeout(() => this.drop(res), remaining);
      if (version <= client.last) return;
      client.last = version;
      this.write(
        res,
        'id: ' + version + '\ndata: ' + JSON.stringify({ latestVersion: version }) + '\n\n',
      );
    } catch {
      this.drop(res);
    }
  }
  private async poll() {
    if (this.polling) {
      this.queued = true;
      return;
    }
    this.polling = true;
    try {
      do {
        this.queued = false;
        let pending: Promise<number> | undefined;
        const head = () => (pending ??= this.store.latestVersion());
        await Promise.all(
          [...this.clients].map(([res, client]) => this.refresh(res, client, head)),
        );
      } while (this.queued);
    } finally {
      this.polling = false;
    }
  }
  // The publisher can be scoped. Its response version must never be forwarded to other clients.
  publish(_version: number) {
    void this.poll();
  }
  close() {
    this.stopping = true;
    for (const res of this.clients.keys()) this.drop(res);
  }
}
