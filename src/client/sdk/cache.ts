import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { decode, validator, type Snapshot } from './protocol.js';
import { requireValid } from './errors.js';

export interface SnapshotCache {
  read(key: string): Promise<string | null>;
  write(key: string, entry: string): Promise<void>;
  delete(key: string): Promise<void>;
}
export class MemoryCache implements SnapshotCache {
  readonly #entries = new Map<string, string>();
  async read(key: string) {
    return this.#entries.get(key) ?? null;
  }
  async write(key: string, entry: string) {
    this.#entries.set(key, entry);
  }
  async delete(key: string) {
    this.#entries.delete(key);
  }
}

export class FileCache implements SnapshotCache {
  readonly #directory: string;
  constructor(directory: string) {
    requireValid(typeof directory === 'string' && directory.trim(), 'options');
    this.#directory = resolve(directory);
  }
  private path(key: string) {
    requireValid(/^[a-f0-9]{64}$/.test(key), 'cache');
    return join(this.#directory, key + '.json');
  }
  async read(key: string) {
    try {
      return await readFile(this.path(key), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
  async write(key: string, entry: string) {
    const target = this.path(key);
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const temp = target + '.' + randomUUID() + '.tmp';
    const file = await open(temp, 'wx', 0o600);
    try {
      try {
        await file.writeFile(entry, 'utf8');
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }
  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
}

export interface Validation {
  readonly snapshot: Snapshot;
  readonly etag: string;
  // Local request start and authenticated server response time. A disk read never renews these.
  readonly validatedAt: number;
  readonly serverTime: number;
}

export function checkTimes(entry: Validation, now: number) {
  const { snapshot, validatedAt, serverTime } = entry;
  requireValid(
    Number.isSafeInteger(validatedAt) &&
      validatedAt > 0 &&
      validatedAt <= now &&
      Number.isSafeInteger(serverTime) &&
      serverTime >= validatedAt - 5000 &&
      serverTime <= now + 5000 &&
      Date.parse(snapshot.generatedAt) <= serverTime &&
      serverTime < Date.parse(snapshot.authorizedUntil),
  );
}

export function age(entry: Validation, now: number) {
  const elapsed = now - entry.validatedAt;
  const expired =
    elapsed < 0 ||
    elapsed >= entry.snapshot.maxAgeMs ||
    Math.max(now, entry.serverTime + elapsed) >= Date.parse(entry.snapshot.authorizedUntil);
  return expired ? Infinity : elapsed;
}

// Authenticate the complete record including its age, origin and credential binding.
// This does not encrypt it, or protect against replay within the allowed time window.
function mac(apiKey: string, key: string, payload: string) {
  return createHmac('sha256', apiKey)
    .update('confighub-cache-v1:' + key + ':' + payload)
    .digest('hex');
}
export function encodeCache(entry: Validation, key: string, apiKey: string) {
  const payload = JSON.stringify(entry);
  return JSON.stringify({ payload, mac: mac(apiKey, key, payload) });
}
export function decodeCache(
  raw: string,
  key: string,
  apiKey: string,
  identity: string,
  tenant: string,
  now: number,
): Validation {
  const envelope = JSON.parse(raw) as Record<string, unknown>;
  requireValid(
    typeof envelope.payload === 'string' &&
      typeof envelope.mac === 'string' &&
      /^[a-f0-9]{64}$/.test(envelope.mac),
  );
  requireValid(
    timingSafeEqual(Buffer.from(mac(apiKey, key, envelope.payload)), Buffer.from(envelope.mac)),
  );
  const item = JSON.parse(envelope.payload) as Validation;
  const snapshot = decode(item.snapshot, tenant, identity);
  requireValid(validator(snapshot) === item.etag);
  const entry = {
    snapshot,
    etag: item.etag,
    validatedAt: item.validatedAt,
    serverTime: item.serverTime,
  };
  checkTimes(entry, now);
  requireValid(Number.isFinite(age(entry, now)));
  return entry;
}
