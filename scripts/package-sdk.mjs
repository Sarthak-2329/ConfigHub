import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

function npm(cwd, ...args) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
  });
}
npm('src/client', 'pack', '--offline', '--ignore-scripts');
npm(
  'examples/booking',
  'install',
  '--offline',
  '--ignore-scripts',
  '--no-package-lock',
  '--no-audit',
  '--no-fund',
);
const target = 'examples/booking/node_modules/@confighub/sdk';
for (const name of readdirSync('src/client/dist')) {
  assert.deepEqual(
    readFileSync(join(target, 'dist', name)),
    readFileSync(join('src/client/dist', name)),
    name + ' differs in the installed package',
  );
}
console.log('Verified local SDK installation and declaration files.');
