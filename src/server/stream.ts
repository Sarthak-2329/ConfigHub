import type { Response } from 'express';
import type { Store } from '../application/store.js';

// Events are invalidations. A reconnect always gets the current head, even with Last-Event-ID.
export class VersionStream {
  private readonly clients = new Map<Response, number>();
  private pollTimer?: ReturnType<typeof setInterval>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private polling = false;
  private stopping = false;
  constructor(private readonly store: Store) {}

  connect(res: Response) {
    if (this.stopping) {
      res.end();
      return;
    }
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    this.clients.set(res, 0);
    const cleanup = () => {
      this.clients.delete(res);
      if (!this.clients.size) {
        clearInterval(this.pollTimer);
        clearInterval(this.heartbeat);
      }
    };
    res.once('close', cleanup);
    res.once('error', () => {
      cleanup();
      res.destroy();
    });
    res.flushHeaders();
    if (this.clients.size === 1) {
      this.pollTimer = setInterval(() => void this.poll(), 2000);
      this.heartbeat = setInterval(() => {
        for (const client of this.clients.keys()) this.write(client, ': heartbeat\n\n');
      }, 15000);
    }
    void this.refresh(res);
  }
  private write(res: Response, data: string) {
    if (!this.clients.has(res) || res.destroyed || res.writableEnded) return;
    // Drop a slow connection instead of buffering an unbounded queue of obsolete hints.
    try {
      if (!res.write(data)) res.destroy();
    } catch {
      res.destroy();
    }
  }
  private async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.refresh();
    } finally {
      this.polling = false;
    }
  }
  private async refresh(initial?: Response) {
    try {
      const version = await this.store.latestVersion();
      if (initial) this.send(initial, version);
      else this.publish(version);
    } catch {
      if (initial) this.write(initial, ': storage unavailable\n\n');
    }
  }
  private send(res: Response, version: number) {
    const last = this.clients.get(res);
    if (last === undefined || version <= last) return;
    this.clients.set(res, version);
    this.write(res, `id: ${version}\ndata: ${JSON.stringify({ latestVersion: version })}\n\n`);
  }
  publish(version: number) {
    for (const client of this.clients.keys()) this.send(client, version);
  }
  close() {
    this.stopping = true;
    clearInterval(this.pollTimer);
    clearInterval(this.heartbeat);
    for (const client of this.clients.keys()) client.end();
    this.clients.clear();
  }
}
