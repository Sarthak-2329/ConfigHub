export type ErrorCode =
  | 'options'
  | 'network'
  | 'timeout'
  | 'rate-limit'
  | 'server'
  | 'request'
  | 'unauthorized'
  | 'protocol'
  | 'invalid'
  | 'unavailable'
  | 'closed'
  | 'missing-key'
  | 'wrong-type'
  | 'cache'
  | 'listener';

export class ConfigHubError extends Error {
  readonly name = 'ConfigHubError';
  constructor(
    readonly code: ErrorCode,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    // Neither an exception from a transport nor a response body is safe to log.
    super('ConfigHub: ' + code + (status ? ' (HTTP ' + status + ')' : ''));
  }
  get retryable() {
    return ['network', 'timeout', 'rate-limit', 'server'].includes(this.code);
  }
}
export function requireValid(ok: unknown, code: ErrorCode = 'invalid'): asserts ok {
  if (!ok) throw new ConfigHubError(code);
}
