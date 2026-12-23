// Keep raw DSNs out of URL parser exceptions in the server and maintenance CLI.
export function checkedDatabaseUrl(value: string | undefined) {
  if (!value) throw new Error('Set DATABASE_URL to the target PostgreSQL database.');
  if (!/^postgres(ql)?:\/\//i.test(value) || !URL.canParse(value) || !new URL(value).hostname)
    throw new Error(
      'DATABASE_URL must be a PostgreSQL connection URL with a host. See .env.example.',
    );
  return value;
}
