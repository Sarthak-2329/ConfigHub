import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Resolver, check, type Snapshot, type Effective, type Revision } from '../core/model.js';

export type Role = 'PLATFORM_ADMIN' | 'TENANT_EDITOR' | 'TENANT_VIEWER' | 'SDK_CLIENT';
export type Identity = {
  id: string;
  login: string | null;
  display: string;
  password: string | null;
  disabled: boolean;
};
export type Credential = {
  id: string;
  userId: string;
  digest: string;
  kind: 'session' | 'sdk';
  label: string;
  created: string;
  expires: string;
  revoked: boolean;
};
export type Proof = Pick<Credential, 'kind' | 'digest'>;
export type Binding = { id: string; tenantId: string; orgId: string | null; born: number };
export type Grant = { id: string; userId: string; role: Role; roots: string[]; versions: number[] };
export type Audit = {
  actor: string;
  type: Role | 'USER';
  display: string;
  action: string;
  resource: string;
  timestamp: string;
  revision?: number;
  reason?: string;
};
export type Security = {
  initialBindingVersion: number | null;
  users: Identity[];
  credentials: Credential[];
  bindings: Binding[];
  orgs: { id: string; name: string }[];
  grants: Grant[];
  events: Audit[];
};
export type Access = { user: Identity; credential: Credential; grant?: Grant };
export class AccessError extends Error {
  constructor(readonly status: 401 | 403 | 429) {
    super(
      status === 401
        ? 'Sign in required or credentials expired'
        : status === 429
          ? 'Too many attempts. Try again later.'
          : 'Access denied',
    );
  }
}
export function allow(condition: unknown): asserts condition {
  if (!condition) throw new AccessError(403);
}
export const now = () => new Date().toISOString();
export const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export const token = () => randomBytes(32).toString('base64url');

// Each scrypt call uses about 128 MiB. Bound work even across many distinct source IPs.
let hashing = 0;
export async function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  if (hashing >= 2) throw new AccessError(429);
  hashing++;
  try {
    const key = await new Promise<Buffer>((resolve, reject) =>
      scrypt(
        password,
        salt,
        64,
        { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
        (err, result) => (err ? reject(err) : resolve(result)),
      ),
    );
    return salt + '.' + key.toString('hex');
  } finally {
    hashing--;
  }
}
export async function matches(password: string, stored?: string | null) {
  const actual = await passwordHash(password, stored?.split('.')[0]);
  return (
    !!stored &&
    stored.length === actual.length &&
    timingSafeEqual(Buffer.from(stored), Buffer.from(actual))
  );
}

export function authenticate(s: Security, proof: Proof): Access {
  const credential = s.credentials.find((c) => c.kind === proof.kind && c.digest === proof.digest);
  const user = s.users.find((u) => u.id === credential?.userId);
  if (
    !credential ||
    credential.revoked ||
    !(Date.parse(credential.expires) > Date.now()) ||
    !user ||
    user.disabled ||
    (proof.kind === 'sdk') !== (user.login === null)
  )
    throw new AccessError(401);
  const grant = s.grants.find((g) => g.userId === user.id);
  if (proof.kind === 'sdk' && grant?.role !== 'SDK_CLIENT') throw new AccessError(401);
  if (proof.kind === 'session' && grant?.role === 'SDK_CLIENT') throw new AccessError(401);
  return { user, credential, grant };
}
export function authorized(s: Security, proof: Proof, ...roles: Role[]) {
  const { user, credential, grant } = authenticate(s, proof);
  allow(grant && roles.includes(grant.role));
  return { user, credential, grant };
}
export function audit(
  s: Security,
  user: Identity,
  action: string,
  resource: string,
  revision?: Revision,
) {
  s.events.push({
    actor: user.id,
    type: s.grants.find((g) => g.userId === user.id)?.role ?? 'USER',
    display: user.display,
    action,
    resource,
    timestamp: now(),
    ...(revision && { revision: revision.version, reason: revision.reason }),
  });
}
export function invalidate(s: Security, userId: string) {
  for (const c of s.credentials) if (c.userId === userId) c.revoked = true;
  s.grants = s.grants.filter((g) => g.userId !== userId);
}
export function assign(s: Security, user: Identity, role: Role, roots: string[], version: number) {
  check(
    role === 'PLATFORM_ADMIN'
      ? !roots.length
      : roots.length && roots.every((id) => s.bindings.some((b) => b.orgId && b.id === id)),
    'Invalid tenant scope',
  );
  invalidate(s, user.id);
  s.grants.push({
    id: randomUUID(),
    userId: user.id,
    role,
    roots,
    versions: role === 'PLATFORM_ADMIN' ? [] : [version],
  });
}
export function rootIds(s: Security, g: Grant) {
  return s.bindings.filter((b) => b.orgId && g.roots.includes(b.id)).map((b) => b.tenantId);
}

export function visible(s: Security, g: Grant, snapshot: Snapshot) {
  const ids = new Set(rootIds(s, g));
  allow(ids.size && ids.size === g.roots.length);
  const bindings = new Map(s.bindings.map((b) => [b.tenantId, b]));
  for (const id of ids) allow(bindings.get(id)!.born <= snapshot.version);
  if (g.role === 'SDK_CLIENT') return ids;
  const children = new Map<string, string[]>();
  for (const t of snapshot.tenants)
    if (t.parentId) {
      if (!children.has(t.parentId)) children.set(t.parentId, []);
      children.get(t.parentId)!.push(t.id);
    }
  for (const id of ids)
    for (const child of children.get(id) ?? []) {
      const b = bindings.get(child);
      allow(b && b.born <= snapshot.version && b.orgId === bindings.get(id)?.orgId);
      ids.add(child);
    }
  return ids;
}

export type Projection = Snapshot & { effective: { tenantId: string; settings: Effective[] }[] };
export function project(
  s: Security,
  g: Grant,
  snapshot: Snapshot,
  version = g.versions.length,
  resolver = new Resolver(snapshot),
): Projection {
  allow(g.role === 'TENANT_EDITOR' || g.role === 'TENANT_VIEWER');
  const ids = visible(s, g, snapshot);
  const tenants = snapshot.tenants
    .filter((t) => ids.has(t.id))
    .map((t) => ({ ...t, parentId: t.parentId && ids.has(t.parentId) ? t.parentId : null }));
  return {
    version,
    tenants,
    definitions: snapshot.definitions,
    overrides: snapshot.overrides.filter((o) => ids.has(o.tenantId)),
    effective: tenants.map((t) => ({
      tenantId: t.id,
      settings: resolver
        .all(t.id)
        .map((row) => (row.source && !ids.has(row.source) ? { ...row, source: null } : row)),
    })),
  };
}
export function machine(
  s: Security,
  g: Grant,
  snapshot: Snapshot,
  resolver = new Resolver(snapshot),
) {
  allow(g.role === 'SDK_CLIENT');
  const [tenantId] = rootIds(s, g);
  allow(tenantId);
  return {
    tenantId,
    settings: resolver.all(tenantId).map(({ key, value }) => ({ key, value })),
  };
}
// Transaction-local indexes only. Every grant still gets its own authorization and projection.
function comparisons(s: Security, snapshot: Snapshot) {
  let resolver: Resolver | undefined;
  return (g: Grant) => {
    resolver ??= new Resolver(snapshot);
    return g.role === 'SDK_CLIENT'
      ? machine(s, g, snapshot, resolver)
      : project(s, g, snapshot, g.versions.length, resolver);
  };
}

// Retained IDs survive only continuous membership in the same parent incarnation.
export function evolve(
  s: Security,
  base: Snapshot | undefined,
  next: Snapshot,
  restore?: number,
  actor?: Identity,
) {
  const old = new Map(s.bindings.map((b) => [b.tenantId, b]));
  const parents = new Map(base?.tenants.map((t) => [t.id, t.parentId]));
  const fresh = new Map<string, Binding>();
  const children = new Map<string | null, Snapshot['tenants'][number][]>();
  for (const t of next.tenants) {
    if (!children.has(t.parentId)) children.set(t.parentId, []);
    children.get(t.parentId)!.push(t);
  }
  const queue = [...(children.get(null) ?? [])];
  for (const t of queue) {
    const prior = old.get(t.id);
    const parent = t.parentId ? fresh.get(t.parentId) : undefined;
    if (
      prior &&
      parents.get(t.id) === t.parentId &&
      (restore === undefined || prior.born <= restore) &&
      (!t.parentId || old.get(t.parentId) === parent)
    )
      fresh.set(t.id, prior);
    else {
      const orgId = parent ? (parent.orgId ?? randomUUID()) : null;
      if (orgId && !parent?.orgId) s.orgs.push({ id: orgId, name: t.name });
      fresh.set(t.id, { id: randomUUID(), tenantId: t.id, born: next.version, orgId });
    }
    for (const child of children.get(t.id) ?? []) queue.push(child);
  }
  const updated = { ...s, bindings: [...fresh.values()] };
  if (base) {
    const before = comparisons(s, base),
      after = comparisons(updated, next);
    for (const g of [...s.grants]) {
      if (g.role === 'PLATFORM_ADMIN') continue;
      // Revoke the entire affected assignment, including history, on destructive restores.
      if ([...visible(s, g, base)].some((id) => fresh.get(id) !== old.get(id))) {
        invalidate(s, g.userId);
        if (actor) audit(s, actor, 'scope.retired', g.id);
      } else if (!isDeepStrictEqual(before(g), after(g))) {
        g.versions.push(next.version);
      }
    }
  }
  s.bindings = updated.bindings;
}
export function initialSecurity(snapshot: Snapshot) {
  const s: Security = {
    initialBindingVersion: snapshot.version,
    users: [],
    credentials: [],
    bindings: [],
    orgs: [],
    grants: [],
    events: [],
  };
  evolve(s, undefined, snapshot);
  return s;
}
