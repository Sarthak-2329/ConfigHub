// A private, disposable in-memory server. Never drive an existing user's workspace.
import { chromium } from 'playwright-core';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { ConfigHubClient } from '../src/client/dist/index.js';

const local = '127.0.0.1';
const reservation = createServer().listen(0, local);
await once(reservation, 'listening');
const { port } = reservation.address();
await new Promise((resolve) => reservation.close(resolve));
const origin = 'http://' + local + ':' + port;
const capture = process.argv.includes('--screenshots');
if (capture) mkdirSync('docs/screenshots', { recursive: true });
const server = fork('dist/server/index.js', ['--demo', '--serve-web'], {
  env: {
    ...process.env,
    HOST: local,
    PORT: String(port),
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    PUBLIC_ORIGIN: '',
    PROXY_SECRET: '',
    METRICS_TOKEN: '',
    PG_POOL_MAX: '10',
    INSTANCE_ID: 'browser-test',
  },
});
const finished = once(server, 'exit');
let browser, client;
const errors = [];
const viewport = { width: 1440, height: 1000 };
const button = (p, name) => p.getByRole('button', { name, exact: true });
const click = (p, name) => button(p, name).click();
const ready = (p, text) => p.getByText(text, { exact: true }).first().waitFor();
async function within(predicate) {
  for (let i = 0; i < 150; i++) {
    if (await predicate()) return;
    await delay(100);
  }
  throw Error('Expected service or client transition did not occur');
}
async function shot(p, name) {
  if (!capture) return;
  await p.mouse.move(1, 1);
  await p.evaluate(() => document.fonts.ready.then(() => true));
  await p.screenshot({ path: 'docs/screenshots/' + name + '.png', animations: 'disabled' });
}
async function layout(p) {
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
    'Unexpected horizontal page scroll',
  );
}
async function signIn(role, width = viewport.width) {
  const context = await browser.newContext({
    viewport: { ...viewport, width },
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.name));
  await page.goto(origin);
  await ready(page, 'Development demo · In memory');
  await page.getByLabel('Username').fill(role);
  await page.getByLabel('Password').fill('ConfigHub-demo!');
  await click(page, 'Sign in');
  await ready(page, 'booking.cutoffMinutes');
  return page;
}
const cutoff = 'booking.cutoffMinutes';
const tenant = (page, id) => page.locator('aside .tenant[title$="(' + id + ')"]').click();
async function edit(p, n) {
  await click(p, 'Edit ' + cutoff);
  await p.getByRole('spinbutton', { name: 'Value' }).fill(String(n));
  await click(p, 'Save to draft');
  await click(p, 'Validate and preview');
  await ready(p, 'Protected by overrides');
}
async function publish(p, reason) {
  await p.getByLabel('Change reason').fill(reason);
  await click(p, 'Publish draft');
  await ready(p, 'Draft published. Review the revision in History.');
}
try {
  await within(
    async () =>
      server.exitCode === null &&
      (
        await fetch(origin + '/api/health')
          .then((r) => r.json())
          .catch(() => null)
      )?.demo,
  );
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome'),
    headless: true,
  });
  console.log('Chromium', browser.version());
  const a = await signIn('admin');
  await ready(a, 'Live updates');
  await click(a, 'Trace ' + cutoff);
  await ready(a, 'Value path');
  await layout(a);
  await shot(a, 'hierarchy');
  await a.getByLabel('Search settings').fill('not-a-setting');
  await click(a, 'Reset filters');
  await click(a, 'Overrides 2');
  assert.equal(await a.locator('.settings-table tbody tr').count(), 2);
  await click(a, 'All settings 8');
  await tenant(a, 'blr');
  await click(a, 'Edit ' + cutoff);
  const value = a.getByRole('spinbutton', { name: 'Value' });
  assert.equal(await value.inputValue(), '30');
  await a.getByRole('combobox', { name: 'Tenant', exact: true }).selectOption('mum');
  assert.equal(await value.inputValue(), '45');
  await a.keyboard.press('Escape');
  assert.equal(await a.getByRole('dialog').count(), 0);
  assert.equal(
    await button(a, 'Edit ' + cutoff).evaluate((e) => e === document.activeElement),
    true,
  );
  await tenant(a, 'northstar');
  await click(a, 'Edit ' + cutoff);
  await value.fill('55');
  await shot(a, 'editing');
  await click(a, 'Save to draft');
  await click(a, 'Validate and preview');
  await ready(a, 'Protected by overrides');
  const b = await a.context().newPage();
  b.on('pageerror', (e) => errors.push(e.name));
  await b.goto(origin);
  await tenant(b, 'northstar');
  await edit(b, 50);
  await publish(b, 'Adjust the booking window for peak travel');
  await click(a, 'Check conflicts');
  await a.getByText(/Override changed/).waitFor();
  await a.getByRole('combobox', { name: 'Resolution for operation 1' }).selectOption('keep');
  await shot(a, 'conflict');
  await click(a, 'Rebase and preview');
  await ready(a, 'Impact preview · v2');
  await click(a, 'Continue editing in Settings');
  await click(a, 'Edit booking.enabled');
  await a.getByRole('combobox', { name: 'Value', exact: true }).selectOption('false');
  await click(a, 'Save to draft');
  await click(a, 'Validate and preview');
  await ready(a, 'Protected by overrides');
  await a.getByLabel('Change reason').fill('Pause bookings for scheduled maintenance');
  assert.equal(await a.getByText('7 effective changes', { exact: true }).count(), 1);
  if (capture) {
    await a.setViewportSize({ ...viewport, height: 1500 });
    await shot(a, 'impact');
    await a.setViewportSize(viewport);
  }
  await publish(a, 'Pause bookings for scheduled maintenance');
  await click(a, 'History');
  const v1 = a.getByRole('row').filter({ hasText: 'Initialize booking environments' });
  await click(v1, 'From');
  await click(a, 'Compare revisions');
  await ready(a, 'Compare v1 → v3');
  await ready(a, 'Protected by overrides');
  await click(a, 'Close review');
  await click(v1, 'Preview restore');
  await a.getByLabel('Restore reason').fill('Maintenance complete · restore booking defaults');
  assert.equal(await button(a, 'Confirm restore').isEnabled(), false);
  await a.getByRole('checkbox').check();
  await click(a, 'Confirm restore');
  await ready(a, 'Configuration restored as a new revision.');
  await button(a, 'v4').waitFor();
  await click(a, 'Dismiss notification');
  await shot(a, 'history');
  await ready(b, 'v4');
  assert.equal(
    await b
      .locator('.settings-table tbody tr')
      .filter({ hasText: cutoff })
      .locator('.value')
      .innerText(),
    '45',
  );
  await click(a, 'Access');
  await a.getByLabel('Credential label').fill('Booking service');
  await a
    .getByRole('combobox', { name: 'Exact tenant' })
    .selectOption({ label: 'Northstar / mum' });
  await click(a, 'Issue credential');
  await ready(a, 'Copy this credential now');
  const apiKey = await a.locator('.admin code').innerText();
  await click(a, 'Dismiss');
  await button(a, 'Revoke').waitFor();
  await shot(a, 'access');
  client = new ConfigHubClient({ baseUrl: origin, tenantId: 'mum', apiKey, pollMs: 60000 });
  await client.initialize();
  await within(() => client.status().stream === 'connected');
  const pin = client.view();
  assert.equal(pin.get(cutoff, 'number'), 45);
  const editor = await signIn('editor');
  assert.equal(await editor.getByText('Horizon', { exact: true }).count(), 0);
  assert.equal(await button(editor, 'Access').count(), 0);
  await tenant(editor, 'northstar');
  await edit(editor, 57);
  await publish(editor, 'Revise booking cutoff after maintenance');
  await within(() => client.view().get(cutoff, 'number') === 57);
  assert.equal(pin.get(cutoff, 'number'), 45);
  a.once('dialog', (dialog) => dialog.accept());
  await click(a, 'Revoke');
  await ready(a, 'Revoked');
  await within(() => client.status().state === 'unauthorized');
  assert.throws(() => pin.get(cutoff, 'number'));
  // Northstar has advanced four times. A Horizon grant must see neither the branch nor its activity.
  const horizon = await signIn('horizon');
  await tenant(horizon, 'hz-prod');
  await button(horizon, 'v1').waitFor();
  assert.equal(await horizon.getByText('Northstar', { exact: true }).count(), 0);
  assert.equal(
    await horizon
      .locator('.settings-table tbody tr')
      .filter({ hasText: cutoff })
      .locator('.value')
      .innerText(),
    '60',
  );
  const viewer = await signIn('viewer', 390);
  await layout(viewer);
  assert.equal(await button(viewer, 'Edit ' + cutoff).count(), 0);
  assert.equal(await viewer.getByText('Horizon', { exact: true }).count(), 0);
  await click(viewer, 'Trace ' + cutoff);
  await ready(viewer, 'Value path');
  await layout(viewer);
  await click(viewer, 'Use dark theme');
  await shot(viewer, 'mobile');
  await click(viewer, 'History');
  await ready(viewer, 'Current');
  assert.equal(await button(viewer, 'Preview restore').count(), 0);
  await layout(viewer);
  await a.setViewportSize({ width: 360, height: 780 });
  await layout(a);
  await click(a, 'Settings');
  await click(a, 'Edit ' + cutoff);
  await layout(a);
  await a.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  console.log(
    'Passed admin, editor, viewer, scoped hierarchy, draft, conflict, comparison, rollback, SDK streaming and revocation, desktop and mobile checks.',
  );
} finally {
  await client?.close();
  await browser?.close();
  if (server.exitCode === null && server.connected) server.send('shutdown');
  const timer = setTimeout(() => server.kill(), 10000);
  await finished;
  clearTimeout(timer);
  assert.equal(server.exitCode, 0);
}
