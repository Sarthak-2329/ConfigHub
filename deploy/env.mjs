import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const template = readFileSync(new URL('./env.example', import.meta.url), 'utf8').replaceAll(
  '\r',
  '',
);
export function generate(path, demo, port = 8443) {
  const content = template
    .replace(/^(\w+)=$/gm, (_, key) => key + '=' + randomBytes(32).toString('base64url'))
    .replace('SEED_DEMO=false', 'SEED_DEMO=' + demo)
    .replace('HTTPS_PORT=8443', 'HTTPS_PORT=' + port);
  writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
}
