import express from 'express';
import { DomainError, Resolver, check, identifier, versionNumber } from '../core/model.js';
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

export function createApp(store: Store, stream = new VersionStream(store)) {
  const app = express();
  const service = new ConfigService(store);
  app.disable('x-powered-by');
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.get('/api/health', async (_req, res) => {
    res.json({ status: 'ok', version: await store.latestVersion() });
  });
  app.get('/api/snapshot', async (_req, res) => {
    res.json((await store.current()).snapshot);
  });
  app.get('/api/tenants', async (_req, res) => {
    res.json(await store.tenants());
  });
  app.get('/api/definitions', async (_req, res) => {
    res.json(await store.definitions());
  });
  app.get('/api/tenants/:id/overrides', async (req, res) => {
    identifier(req.params.id);
    res.json(await store.overrides(req.params.id));
  });
  app.get('/api/tenants/:id/effective', async (req, res) => {
    identifier(req.params.id);
    const snapshot = await store.forTenant(req.params.id);
    res.json({ version: snapshot.version, settings: new Resolver(snapshot).all(req.params.id) });
  });
  app.get('/api/revisions', async (_req, res) => {
    res.json(await store.list());
  });
  app.get('/api/revisions/:version', async (req, res) => {
    res.json(await service.revision(parseVersion(req.params.version)));
  });
  app.post(['/api/changes', '/api/rollback/:version'], async (req, res) => {
    const json = req.is('application/json');
    if (!json) {
      res.status(json === null ? 400 : 415).json({ message: 'Expected a JSON request body' });
      return;
    }
    const version = req.params.version;
    const revision = await service.publish(
      req.body,
      version === undefined ? undefined : parseVersion(version),
    );
    stream.publish(revision.version);
    res.status(201).json(revision);
  });
  app.head('/api/stream', (_req, res) => {
    res.type('text/event-stream').end();
  });
  app.get('/api/stream', (_req, res) => stream.connect(res));
  app.use('/api', (_req, res) => {
    res.status(404).json({ message: 'Route not found' });
  });
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.headersSent) {
        next(err);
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
      console.error(err);
      res.status(500).json({ message: 'Unexpected server error' });
    },
  );
  return app;
}
