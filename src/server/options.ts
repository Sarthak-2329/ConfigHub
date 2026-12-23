import { checkedDatabaseUrl } from '../persistence/connection.js';

export type ProxySettings = { host: string; secret: string };
export function proxySettings(env: NodeJS.ProcessEnv): ProxySettings | undefined {
  if (!env.PUBLIC_ORIGIN && !env.PROXY_SECRET) return;
  const configured = env.PUBLIC_ORIGIN;
  if (!configured || !URL.canParse(configured))
    throw new Error('Set PUBLIC_ORIGIN to the exact HTTPS origin without a path.');
  const url = new URL(configured);
  if (
    env.NODE_ENV !== 'production' ||
    url.protocol !== 'https:' ||
    url.origin !== env.PUBLIC_ORIGIN ||
    !env.PROXY_SECRET ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(env.PROXY_SECRET)
  )
    throw new Error('Set a canonical HTTPS PUBLIC_ORIGIN and random PROXY_SECRET in production');
  return { host: url.host, secret: env.PROXY_SECRET };
}
export function listenOptions(env: NodeJS.ProcessEnv) {
  const host = env.HOST || '127.0.0.1';
  if (
    host !== '127.0.0.1' &&
    host !== 'localhost' &&
    host !== '::1' &&
    !(host === '0.0.0.0' && proxySettings(env))
  )
    throw new Error('Use a loopback HOST for this local preview');
  const port = Number(env.PORT || 4000);
  if ((env.PORT && !/^\d+$/.test(env.PORT)) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('PORT must be an integer between 1 and 65535');
  return { host, port };
}

export function storageUrl(env: NodeJS.ProcessEnv, demo: boolean) {
  const databaseUrl = demo ? undefined : env.DATABASE_URL;
  if (!databaseUrl && env.NODE_ENV === 'production') {
    throw new Error(
      'In-memory demo mode is development-only. Unset NODE_ENV=production for local demos.',
    );
  }
  if (databaseUrl) checkedDatabaseUrl(databaseUrl);
  if (databaseUrl && env.MIGRATE_ON_START && !['true', 'false'].includes(env.MIGRATE_ON_START))
    throw new Error('Set MIGRATE_ON_START to true or false.');
  return databaseUrl;
}
