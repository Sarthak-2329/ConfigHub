// Always start a distinct stack. No command targets an operator's existing project or volumes.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { generate } from './env.mjs';
const id = 'ch-smoke-' + randomUUID().slice(0, 12);
const folder = mkdtempSync(join(tmpdir(), id));
const path = join(folder, 'stack.env');
const ca = join(folder, 'root.crt');
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
socket.close();
await once(socket, 'close');
generate(path, true, port);
const env = { ...process.env, BUILD_TAG: id };
for (const name of [
  'POSTGRES_PASSWORD',
  'INITIAL_PASSWORD',
  'SEED_DEMO',
  'RUNTIME_PASSWORD',
  'PROXY_SECRET',
  'METRICS_TOKEN',
  'HTTPS_PORT',
  'PG_POOL_MAX',
  'LOG_LEVEL',
  'COMPOSE_PROFILES',
])
  delete env[name];
const compose = ['compose', '-p', id, '-f', 'compose.deploy.yaml', '--env-file', path];
const dc = (...args) => execFileSync('docker', [...compose, ...args], { env, stdio: 'inherit' });
const check = (stage) =>
  execFileSync(process.execPath, ['deploy/check.mjs', stage], {
    env: { ...env, NODE_EXTRA_CA_CERTS: ca, DEMO_ENV: path },
    stdio: 'inherit',
  });
try {
  dc('config', '-q');
  dc('build', 'migrate');
  dc('up', '-d', '--wait', '--wait-timeout', '150');
  dc('cp', 'proxy:/data/caddy/pki/authorities/local/root.crt', ca);
  check('initial');
  dc('restart', 'app-a');
  check('restart');
  if (process.argv.includes('--faults')) {
    dc('pause', 'app-a');
    try {
      check('paused');
    } finally {
      dc('unpause', 'app-a');
    }
    dc('stop', 'postgres');
    try {
      check('offline');
    } finally {
      dc('start', 'postgres');
    }
    check('restart');
  }
  dc('down');
  dc('up', '-d', '--wait', '--wait-timeout', '150', '--no-build', '--pull', 'never');
  check('restart');
  dc('exec', '-T', 'app-a', 'node', 'dist/persistence/cli.js', 'verify-archive');
  dc(
    'exec',
    '-T',
    'app-b',
    'node',
    '-e',
    `if(!process.getuid()||['node_modules/vitest','/usr/local/lib/node_modules/npm','/usr/local/lib/node_modules/corepack'].some(p=>require('fs').existsSync(p)))process.exit(1); console.log("Runtime UID",process.getuid())`,
  );
  dc(
    'exec',
    '-T',
    'app-a',
    'node',
    '-e',
    `fetch('http://127.0.0.1:4000/metrics',{headers:{Authorization:'Bearer '+process.env.METRICS_TOKEN}}).then(async r=>{if(!r.ok||!(await r.text()).includes('confighub_pool_connections'))process.exit(1)})`,
  );
  console.log('Isolated HTTPS smoke test passed');
} finally {
  try {
    dc('down', '--volumes', '--remove-orphans');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
