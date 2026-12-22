import { proof } from './session';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { it } from 'vitest';
import { ConfigService } from '../src/application/config-service';
import { PostgresStore } from '../src/persistence/postgres';

export const url = process.env.TEST_DATABASE_URL;
type Fixture = {
  db: Pool;
  connectionString: string;
  first: PostgresStore;
  second: PostgresStore;
  service: ConfigService;
};
export const database = it.extend<{ pg: Fixture }>({
  pg: async ({}, use) => {
    const schema = 'confighub_test_' + randomUUID().replaceAll('-', '');
    const connection = new URL(url!);
    connection.searchParams.set('options', '-c search_path=' + schema);
    const admin = new Pool({ connectionString: url });
    const db = new Pool({ connectionString: connection.href });
    const first = new PostgresStore(connection.href),
      second = new PostgresStore(connection.href);
    let created = false;
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      created = true;
      await use({
        db,
        connectionString: connection.href,
        first,
        second,
        service: new ConfigService(first, proof),
      });
    } finally {
      await Promise.all([first.close(), second.close(), db.end()]);
      try {
        if (created) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      } finally {
        await admin.end();
      }
    }
  },
});

export const extra = [
  { kind: 'tenant', tenant: { id: 'district', name: 'District', parentId: 'blr' } },
  { kind: 'tenant', tenant: { id: 'office', name: 'Office', parentId: 'district' } },
  {
    kind: 'definition',
    definition: {
      key: 'rate',
      type: 'number',
      description: 'Ratio',
      defaultValue: 0.25,
      min: 0,
      max: 1,
    },
  },
  { kind: 'set', tenantId: 'district', key: 'rate', value: 0 },
  { kind: 'set', tenantId: 'blr', key: 'support.region', value: '' },
  { kind: 'set', tenantId: 'office', key: 'booking.enabled', value: false },
];

export const batch = { expectedVersion: 1, reason: 'add branch', changes: extra };
