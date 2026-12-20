export function listenOptions(env: NodeJS.ProcessEnv) {
  const host = env.HOST || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1')
    throw new Error('Use a loopback HOST for this unauthenticated preview');
  const port = Number(env.PORT || 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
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
  return databaseUrl;
}
