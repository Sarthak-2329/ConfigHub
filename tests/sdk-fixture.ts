import { fingerprint, sha256, validator, type Snapshot } from '../src/client/sdk/protocol';
import type { ClientOptions } from '../src/client/sdk';

export const start = Date.parse('2026-02-01T10:00:00.000Z');
export const options = {
  baseUrl: 'http://localhost:4000',
  tenantId: 'mum',
  apiKey: 'k'.repeat(43),
  sync: 'manual',
} satisfies ClientOptions;
export function snapshot(version = 'z'): Snapshot {
  return {
    protocol: 1,
    tenantId: 'mum',
    identity: fingerprint(sha256(options.apiKey)),
    version,
    generatedAt: new Date(start).toISOString(),
    authorizedUntil: new Date(start + 600000).toISOString(),
    freshForMs: 30000,
    maxAgeMs: 120000,
    settings: [
      { key: 'empty', type: 'string', value: '' },
      { key: 'flag', type: 'boolean', value: false },
      { key: 'limit', type: 'number', value: 0 },
    ],
  };
}
export function response(data = snapshot(), now = start, status = 200) {
  return new Response(status === 304 ? null : JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json',
      etag: validator(data),
      'ConfigHub-Validated-At': new Date(now).toISOString(),
    },
  });
}
export const offline = async () => {
  throw new Error('offline ' + options.apiKey);
};
