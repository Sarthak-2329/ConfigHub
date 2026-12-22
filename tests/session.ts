import type { ConfigService } from '../src/application/config-service';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Store } from '../src/application/store';
import { assign, digest, now, token, type Role } from '../src/application/access';

export const raw = token();
export const proof = { kind: 'session' as const, digest: digest(raw) };
export const headers = { Cookie: 'confighub=' + raw, 'X-CSRF-Token': digest('csrf:' + raw) };
export const adminRequest = (app: Parameters<typeof request>[0]) => request.agent(app).set(headers);
export async function session(
  store: Store,
  role: Exclude<Role, 'SDK_CLIENT'> = 'PLATFORM_ADMIN',
  roots: string[] = [],
  secret = raw,
) {
  return store.access(async ({ security: s, current }) => {
    const id = randomUUID();
    const user = {
      id,
      display: role + ' fixture',
      login: id,
      password: 'fixture',
      disabled: false,
    };
    s.users.push(user);
    assign(
      s,
      user,
      role,
      roots.map((t) => s.bindings.find((b) => b.tenantId === t)!.id),
      (await current()).version,
    );
    s.credentials.push({
      id: randomUUID(),
      userId: id,
      digest: digest(secret),
      kind: 'session',
      label: 'Test',
      created: now(),
      expires: new Date(Date.now() + 3600000).toISOString(),
      revoked: false,
    });
    return {
      id,
      proof: { kind: 'session' as const, digest: digest(secret) },
      headers: { Cookie: 'confighub=' + secret, 'X-CSRF-Token': digest('csrf:' + secret) },
    };
  }, true);
}

export async function restore(
  service: ConfigService,
  expectedVersion: number,
  target: number,
  reason: string,
) {
  const { previewToken } = await service.preview({ expectedVersion }, target);
  return service.publish({ expectedVersion, reason, previewToken, confirmed: true }, target);
}
