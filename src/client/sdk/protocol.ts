import { createHash } from 'node:crypto';
import { requireValid } from './errors.js';

export const protocol = 1;
export type Scalar = string | number | boolean;
export type Kind = 'string' | 'number' | 'boolean';
export type Setting = Readonly<{ key: string; type: Kind; value: Scalar }>;
export type Snapshot = Readonly<{
  protocol: typeof protocol;
  tenantId: string;
  identity: string;
  version: string;
  generatedAt: string;
  authorizedUntil: string;
  freshForMs: number;
  maxAgeMs: number;
  settings: readonly Setting[];
}>;
export const sha256 = (input: string) => createHash('sha256').update(input).digest('hex');
export const fingerprint = (digest: string) => sha256('confighub.sdk.v1:' + digest);
// v1 property order is independent of producer object construction and cache parsing.
const fields = [
  'protocol',
  'tenantId',
  'identity',
  'version',
  'generatedAt',
  'authorizedUntil',
  'freshForMs',
  'maxAgeMs',
  'settings',
];
const rowFields = ['key', 'type', 'value'];
export const serialize = (snapshot: Snapshot) =>
  JSON.stringify(snapshot, [...fields, ...rowFields]);
export const entityTag = (body: string) => '"' + sha256(body) + '"';
export const validator = (snapshot: Snapshot) => entityTag(serialize(snapshot));
export const validId = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(s);

function record(data: unknown, keys: string[]): asserts data is Record<string, unknown> {
  requireValid(
    data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)),
  );
}
function instant(value: unknown): asserts value is string {
  requireValid(
    typeof value === 'string' &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
  );
}
export function decode(data: unknown, tenantId: string, identity: string): Snapshot {
  if (data && typeof data === 'object' && 'protocol' in data)
    requireValid(data.protocol === protocol, 'protocol');
  record(data, fields);
  const { version, generatedAt, authorizedUntil, freshForMs, maxAgeMs, settings } = data;
  requireValid(
    data.tenantId === tenantId &&
      data.identity === identity &&
      typeof version === 'string' &&
      /^[A-Za-z0-9_-]{1,128}$/.test(version),
  );
  instant(generatedAt);
  instant(authorizedUntil);
  requireValid(Date.parse(generatedAt) < Date.parse(authorizedUntil));
  requireValid(
    typeof freshForMs === 'number' &&
      Number.isSafeInteger(freshForMs) &&
      freshForMs > 0 &&
      typeof maxAgeMs === 'number' &&
      Number.isSafeInteger(maxAgeMs) &&
      maxAgeMs >= freshForMs &&
      maxAgeMs <= 120000,
  );
  requireValid(Array.isArray(settings));
  let last = '';
  const rows = settings.map((setting: unknown): Setting => {
    record(setting, rowFields);
    const { key, type, value } = setting;
    requireValid(validId(key) && key > last);
    last = key;
    requireValid(
      (type === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
        (type === 'boolean' && typeof value === 'boolean') ||
        (type === 'string' &&
          typeof value === 'string' &&
          value.length <= 4000 &&
          !/[\0\uD800-\uDFFF]/u.test(value)),
    );
    return Object.freeze({ key, type, value });
  });
  return Object.freeze({
    protocol,
    tenantId,
    identity,
    version,
    generatedAt,
    authorizedUntil,
    freshForMs,
    maxAgeMs,
    settings: Object.freeze(rows),
  });
}
