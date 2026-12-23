import { timed } from '../operations.js';
import { isIP } from 'node:net';
import type { ProxySettings } from './options.js';
import { serialize, entityTag } from '../client/sdk/protocol.js';
import { AccessError, allow, digest, authenticate, type Proof } from '../application/access.js';
import { IdentityService } from '../application/identity.js';
import express from 'express';
import { DomainError, check, versionNumber } from '../core/model.js';
import { ConfigService } from '../application/config-service.js';
import type { Store } from '../application/store.js';
import { VersionStream } from './stream.js';

const statusFor = { invalid: 400, missing: 404, conflict: 409 } as const;
function parseVersion(raw: unknown) {
  check(typeof raw === 'string' && /^[1-9][0-9]*$/.test(raw), 'Invalid revision version');
  const version = Number(raw);
  versionNumber(version);
  return version;
}

export function createApp(
  store: Store,
  stream = new VersionStream(store),
  demo = false,
  proxy?: ProxySettings,
) {
  const ops = stream.ops;
  const app = express();
  const identity = new IdentityService(store);
  const secure = process.env.NODE_ENV === 'production';
  const cookie = secure ? '__Host-confighub' : 'confighub';
  const options = { httpOnly: true, sameSite: 'strict' as const, secure, path: '/' };
  const attempts = new Map<string, { count: number; until: number }>();
  app.disable('x-powered-by');
  app.use(ops.middleware);
  app.use((_req, res, next) => {
    res.set({
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
    });
    if (secure)
      res.set(
        'Content-Security-Policy',
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'",
      );
    next();
  });
  app.set('etag', false);
  app.get('/livez', (_req, res) => res.json({ status: 'alive' }));
  async function ready() {
    if (ops.draining) return false;
    try {
      const available = store.ready ? await store.ready() : (await store.latestVersion()) > 0;
      return available && !ops.draining;
    } catch {
      ops.log('error', 'readiness_failure');
      return false;
    }
  }
  app.get('/readyz', async (_req, res) => {
    const ok = await ready();
    res
      .set('Cache-Control', 'no-store')
      .status(ok ? 200 : 503)
      .json({ status: ok ? 'ready' : 'unavailable' });
  });
  app.get('/metrics', ops.metrics);
  app.use((req, res, next) => {
    if (ops.draining) {
      res.status(503).set('Connection', 'close').json({ message: 'Service draining' });
      return;
    }
    if (
      proxy &&
      (req.get('x-confighub-proxy') !== proxy.secret ||
        req.get('host') !== proxy.host ||
        req.get('x-forwarded-proto') !== 'https')
    ) {
      res.status(403).end();
      return;
    }
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
    if (!proxy && !['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname))
      throw new AccessError(403);
    const origin = req.get('origin');
    if (origin && !(origin === (secure ? 'https://' : 'http://') + req.get('host')))
      throw new AccessError(403);
    if (req.get('sec-fetch-site') === 'cross-site') throw new AccessError(403);
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.get('/api/health', async (_req, res) => {
    if (!(await ready())) {
      res.status(503).json({ status: 'unavailable' });
      return;
    }
    res.json({ status: 'ok', demo });
  });
  app.post('/api/login', async (req, res) => {
    allow(req.get('x-confighub') === '1');
    const client = proxy ? req.get('x-confighub-ip') : req.socket.remoteAddress;
    const ip = client && isIP(client) ? client : 'local';
    if (attempts.size >= 4096) {
      for (const [key, bucket] of attempts) if (bucket.until <= Date.now()) attempts.delete(key);
      if (attempts.size >= 4096 && !attempts.has(ip)) throw new AccessError(429);
    }
    let bucket = attempts.get(ip);
    if (!bucket || bucket.until <= Date.now()) {
      bucket = { count: 0, until: Date.now() + 60000 };
      attempts.set(ip, bucket);
    }
    if (++bucket.count > 10) throw new AccessError(429);
    const session = await identity.login(req.body);
    res
      .cookie(cookie, session.token, { ...options, expires: new Date(session.expires) })
      .json({ ok: true });
  });
  function proof(res: express.Response): Proof {
    return res.locals.proof;
  }
  app.use('/api', async (req, res, next) => {
    const bearer = req.get('authorization');
    const raw = req
      .get('cookie')
      ?.split(/;\s*/)
      .find((x) => x.startsWith(cookie + '='))
      ?.slice(cookie.length + 1);
    if (bearer !== undefined && (raw || !/^Bearer [A-Za-z0-9_-]{43}$/.test(bearer)))
      throw new AccessError(401);
    if (!bearer && !raw) throw new AccessError(401);
    const p: Proof = bearer
      ? { kind: 'sdk', digest: digest(bearer.slice(7)) }
      : { kind: 'session', digest: digest(raw!) };
    const principal = await store.access(
      async ({ security }) => authenticate(security, p).user.id,
      false,
      p.digest,
      true,
    );
    res.locals = { proof: p, principal };
    if (p.kind === 'session') {
      res.locals.csrf = digest('csrf:' + raw);
      if (
        req.method === 'GET' &&
        req.get('x-csrf-token') &&
        req.get('x-csrf-token') !== res.locals.csrf
      )
        throw new AccessError(401);
      if (req.method !== 'GET' && req.method !== 'HEAD')
        allow(req.get('x-csrf-token') === res.locals.csrf);
    }
    if (req.method === 'POST' && !req.is('application/json')) {
      res
        .status(req.is('application/json') === null ? 400 : 415)
        .json({ message: 'Expected a JSON request body' });
      return;
    }
    next();
  });
  app.get('/api/me', async (_req, res) => {
    res.json({ ...(await identity.profile(proof(res))), csrf: res.locals.csrf });
  });
  app.post('/api/logout', async (_req, res) => {
    await identity.logout(proof(res));
    res.clearCookie(cookie, options).json({ ok: true });
  });
  app.get('/api/admin', async (_req, res) => {
    res.json(await identity.directory(proof(res)));
  });
  app.get('/api/admin/audit', async (_req, res) => {
    res.json(await identity.directory(proof(res), true));
  });
  app.post('/api/admin/:action', async (req, res) => {
    res.json(await identity.manage(proof(res), req.params.action, req.body));
  });
  const service = (res: express.Response) => new ConfigService(store, proof(res));
  app.get('/api/sdk/v1/tenants/:id/snapshot', async (req, res) => {
    const snapshot = await service(res).sdkSnapshot(req.params.id);
    const body = serialize(snapshot);
    const tag = entityTag(body);
    const checked = Date.now();
    if (checked >= Date.parse(snapshot.authorizedUntil)) throw new AccessError(401);
    res.set({
      'Cache-Control': 'private, no-store',
      ETag: tag,
      'ConfigHub-Validated-At': new Date(checked).toISOString(),
    });
    res.vary('Authorization');
    // If-None-Match on GET uses weak comparison. Our tags are quoted hexadecimal.
    const match = req.get('If-None-Match')?.trim();
    if (match === '*' || match?.split(',').some((t) => t.trim().replace(/^W\//, '') === tag)) {
      res.status(304).end();
      return;
    }
    res.type('application/json').end(body);
  });
  for (const operation of ['snapshot', 'tenants', 'definitions'] as const)
    app.get('/api/' + operation, async (_req, res) => {
      res.json(await service(res).read(operation));
    });
  for (const operation of ['overrides', 'effective'] as const)
    app.get('/api/tenants/:id/' + operation, async (req, res) => {
      res.json(await service(res).read(operation, String(req.params.id)));
    });
  app.get(['/api/revisions', '/api/history'], async (req, res) => {
    const result = await service(res).history(req.query);
    res.json(
      req.path === '/api/revisions' && !Object.keys(req.query).length ? result.items : result,
    );
  });
  app.get('/api/revisions/compare', async (req, res) => {
    check(
      Object.keys(req.query).every((k) => k === 'from' || k === 'to'),
      'Unknown comparison option',
    );
    res.json(
      await service(res).compare(
        parseVersion(req.query.from),
        req.query.to === undefined ? undefined : parseVersion(req.query.to),
      ),
    );
  });
  app.get('/api/revisions/:version', async (req, res) => {
    res.json(await service(res).read('revision', undefined, parseVersion(req.params.version)));
  });
  app.post(['/api/changes/preview', '/api/rollback/:version/preview'], async (req, res) => {
    res.json(
      await timed('preview', () =>
        service(res).preview(
          req.body,
          req.params.version === undefined ? undefined : parseVersion(req.params.version),
        ),
      ),
    );
  });
  app.post('/api/changes/rebase', async (req, res) => {
    res.json(await service(res).rebase(req.body));
  });
  app.post(['/api/changes', '/api/changes/publish', '/api/rollback/:version'], async (req, res) => {
    const revision = await ops
      .track(
        service(res).publish(
          req.body,
          req.params.version === undefined ? undefined : parseVersion(req.params.version),
          req.path.toLowerCase().replace(/\/$/, '') === '/api/changes/publish',
        ),
      )
      .catch((err: unknown) => {
        const outcome =
          err instanceof DomainError
            ? err.kind === 'conflict'
              ? 'conflict'
              : 'rejected'
            : err instanceof AccessError
              ? 'denied'
              : 'error';
        ops.publications.inc({ outcome });
        ops.log(outcome === 'error' ? 'error' : 'warn', 'publication', { outcome });
        throw err;
      });
    ops.publications.inc({ outcome: 'committed' });
    ops.log('info', 'publication', { outcome: 'committed' });
    stream.publish(revision.version);
    res.status(201).json(revision);
  });
  app.head('/api/stream', async (_req, res) => {
    await service(res).hint();
    res.type('text/event-stream').end();
  });
  app.get('/api/stream', async (_req, res) => {
    await service(res).hint();
    stream.connect(res, proof(res));
  });
  app.use('/api', (_req, res) => {
    res.status(404).json({ message: 'Route not found' });
  });
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (err instanceof AccessError) {
        if (err.status === 429) res.set('Retry-After', '60');
        res.status(err.status).json({ message: err.message });
        return;
      }
      if (err instanceof DomainError) {
        res.status(statusFor[err.kind]).json({ message: err.message });
        return;
      }
      if (err instanceof URIError) {
        res.status(400).json({ message: 'Invalid URL encoding' });
        return;
      }
      if (err && typeof err === 'object' && 'type' in err && 'status' in err) {
        if (err.status === 400) {
          res.status(400).json({ message: 'Invalid JSON request' });
          return;
        }
        if (err.status === 413) {
          res.status(413).json({ message: 'Request exceeds 256 KiB' });
          return;
        }
        if (err.status === 415) {
          res.status(415).json({ message: 'Unsupported request encoding' });
          return;
        }
      }
      const sqlState =
        err instanceof Error &&
        'code' in err &&
        typeof err.code === 'string' &&
        /^[0-9A-Z]{5}$/.test(err.code)
          ? err.code
          : undefined;
      ops.log('error', 'request_failure', { sqlState });
      res.status(500).json({ message: 'Unexpected server error' });
    },
  );
  return app;
}
