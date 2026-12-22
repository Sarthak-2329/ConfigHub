import { randomUUID } from 'node:crypto';
import { check, fields, validText } from '../core/model.js';
import type { Store } from './store.js';
import {
  allow,
  assign,
  audit,
  authenticate,
  authorized,
  AccessError,
  digest,
  invalidate,
  matches,
  now,
  passwordHash,
  rootIds,
  token,
  type Identity,
  type Proof,
  type Security,
} from './access.js';

function name(value: unknown) {
  check(validText(value, 100) && value.trim(), 'Provide a name of 1–100 characters');
  return value.trim();
}
function username(raw: unknown) {
  check(
    typeof raw === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(raw),
    'Invalid username',
  );
  return raw.toLowerCase();
}
async function newUser(body: unknown): Promise<Identity> {
  fields(body, ['login', 'display', 'password']);
  const login = username(body.login);
  const display = name(body.display);
  check(
    validText(body.password, 256) && body.password.length >= 12,
    'Use a 12–256 character password',
  );
  return {
    id: randomUUID(),
    login,
    display,
    password: await passwordHash(body.password),
    disabled: false,
  };
}
function createCredential(s: Security, user: Identity, label: string, lifetime: number) {
  const raw = token();
  const id = randomUUID();
  const expires = new Date(Date.now() + lifetime).toISOString();
  s.credentials.push({
    id,
    userId: user.id,
    digest: digest(raw),
    label,
    kind: user.login ? 'session' : 'sdk',
    created: now(),
    expires,
    revoked: false,
  });
  return { id, token: raw, expires };
}
function person(u: Identity) {
  return { id: u.id, login: u.login, display: u.display, disabled: u.disabled };
}
export async function bootstrap(store: Store, body: unknown) {
  const admin = await newUser(body);
  await store.access(async ({ security: s, current }) => {
    check(!s.users.length, 'Workspace already provisioned', 'conflict');
    s.users.push(admin);
    assign(s, admin, 'PLATFORM_ADMIN', [], (await current()).version);
    audit(s, admin, 'bootstrap', admin.id);
  }, true);
}
export class IdentityService {
  constructor(private readonly store: Store) {}
  async login(body: unknown) {
    fields(body, ['login', 'password']);
    const login = username(body.login);
    check(validText(body.password, 256), 'Invalid password');
    const saved = await this.store.access(
      async ({ security }) => security.users.find((u) => u.login === login)?.password,
    );
    // Pay the same work factor for unknown, disabled and valid accounts, outside the lock.
    if (!(await matches(body.password, saved))) throw new AccessError(401);
    return this.store.access(async ({ security: s }) => {
      const user = s.users.find((u) => u.login === login && u.password === saved);
      if (!user || user.disabled) throw new AccessError(401);
      const session = createCredential(s, user, 'Browser', 8 * 60 * 60 * 1000);
      audit(s, user, 'login', session.id);
      return session;
    }, true);
  }
  profile(p: Proof) {
    return this.store.access(
      async ({ security: s }) => {
        const { user, grant, credential } = authenticate(s, p);
        allow(credential.kind === 'session');
        return {
          ...person(user),
          role: grant?.role ?? null,
          tenants: grant ? rootIds(s, grant) : [],
          expires: credential.expires,
        };
      },
      false,
      p.digest,
    );
  }
  logout(p: Proof) {
    return this.store.access(async ({ security: s }) => {
      const { user, credential } = authenticate(s, p);
      allow(credential.kind === 'session');
      credential.revoked = true;
      audit(s, user, 'logout', credential.id);
    }, true);
  }
  directory(p: Proof, events = false) {
    return this.store.access(async ({ security: s, audit }) => {
      authorized(s, p, 'PLATFORM_ADMIN');
      if (events) return audit();
      return {
        users: s.users
          .filter((u) => u.login)
          .map((u) => {
            const g = s.grants.find((g) => g.userId === u.id);
            return { ...person(u), role: g?.role ?? null, roots: g?.roots ?? [] };
          }),
        bindings: s.bindings.filter((b) => b.orgId),
        organizations: s.orgs.filter((o) => s.bindings.some((b) => b.orgId === o.id)),
        credentials: s.credentials
          .filter((c) => c.kind === 'sdk')
          .map((c) => {
            const g = s.grants.find((g) => g.userId === c.userId);
            return {
              id: c.id,
              label: c.label,
              created: c.created,
              expires: c.expires,
              revoked: c.revoked,
              tenant: g ? rootIds(s, g)[0] : null,
            };
          }),
      };
    });
  }
  async manage(p: Proof, action: string, body: unknown) {
    // Authenticate before hashing a provisioned password. Check again under the head lock.
    await this.store.access(
      async ({ security }) => authorized(security, p, 'PLATFORM_ADMIN'),
      false,
      p.digest,
    );
    const created = action === 'users' ? await newUser(body) : null;
    return this.store.access(async ({ security: s, current }) => {
      const { user: actor } = authorized(s, p, 'PLATFORM_ADMIN');
      if (created) {
        check(
          !s.users.some((u) => u.login === created.login),
          'Username already exists',
          'conflict',
        );
        s.users.push(created);
        audit(s, actor, 'user.created', created.id);
        return person(created);
      }
      if (action === 'credentials') {
        fields(body, ['binding', 'label', 'days']);
        const label = name(body.label);
        check(
          typeof body.days === 'number' &&
            Number.isInteger(body.days) &&
            body.days >= 1 &&
            body.days <= 365,
          'Use 1–365 days',
        );
        check(typeof body.binding === 'string', 'Missing binding');
        const user: Identity = {
          id: randomUUID(),
          login: null,
          password: null,
          disabled: false,
          display: label,
        };
        s.users.push(user);
        assign(s, user, 'SDK_CLIENT', [body.binding], (await current()).version);
        const c = createCredential(s, user, label, body.days * 86400000);
        audit(s, actor, 'credential.created', c.id + ' ' + body.binding);
        return c;
      }
      if (action === 'revoke') {
        fields(body, ['id']);
        const c = s.credentials.find((c) => c.id === body.id && c.kind === 'sdk' && !c.revoked);
        check(c, 'Credential unavailable', 'missing');
        invalidate(s, c.userId);
        audit(s, actor, 'credential.revoked', c.id);
      } else if (action === 'organizations') {
        fields(body, ['id', 'name']);
        const org = s.orgs.find(
          (o) => o.id === body.id && s.bindings.some((b) => b.orgId === o.id),
        );
        check(org, 'Organization missing', 'missing');
        org.name = name(body.name);
        audit(s, actor, 'organization.renamed', org.id);
      } else {
        allow(action === 'account' || action === 'grants');
        fields(
          body,
          action === 'account' ? ['id', 'display', 'disabled'] : ['id', 'role', 'roots'],
        );
        const user = s.users.find((u) => u.id === body.id && u.login);
        check(user, 'Unknown user', 'missing');
        allow(user.id !== actor.id);
        if (action === 'account') {
          check(typeof body.disabled === 'boolean', 'Supply account status');
          user.display = name(body.display);
          user.disabled = body.disabled;
          if (user.disabled) invalidate(s, user.id);
          audit(s, actor, user.disabled ? 'account.disabled' : 'account.updated', user.id);
        } else {
          const { role, roots } = body;
          check(
            !user.disabled &&
              Array.isArray(roots) &&
              new Set(roots).size === roots.length &&
              roots.every((r) => typeof r === 'string'),
            'Invalid assignment',
          );
          if (role === null && roots.length === 0) invalidate(s, user.id);
          else {
            check(
              role === 'PLATFORM_ADMIN' || role === 'TENANT_EDITOR' || role === 'TENANT_VIEWER',
              'Invalid role',
            );
            assign(s, user, role, roots, (await current()).version);
          }
          audit(s, actor, 'grant.changed', JSON.stringify({ user: user.id, role, roots }));
        }
      }
      return { ok: true };
    }, true);
  }
}
export async function demoAccounts(store: Store, password = 'ConfigHub-demo!') {
  const accounts = [
    ['admin', 'Demo administrator'],
    ['editor', 'Northstar editor'],
    ['viewer', 'Northstar viewer'],
    ['horizon', 'Horizon editor'],
  ];
  const users: Identity[] = [];
  for (const [login, display] of accounts) users.push(await newUser({ login, display, password }));
  await store.access(async ({ security: s, current }) => {
    check(!s.users.length, 'Already provisioned');
    const version = (await current()).version;
    s.users.push(...users);
    for (const user of users) {
      const root = s.bindings.find(
        (b) => b.tenantId === (user.login === 'horizon' ? 'horizon' : 'northstar'),
      )!;
      assign(
        s,
        user,
        user.login === 'admin'
          ? 'PLATFORM_ADMIN'
          : user.login === 'viewer'
            ? 'TENANT_VIEWER'
            : 'TENANT_EDITOR',
        user.login === 'admin' ? [] : [root.id],
        version,
      );
      audit(s, users[0], 'demo.provisioned', user.id);
    }
  }, true);
}
