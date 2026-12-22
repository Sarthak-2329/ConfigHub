import { dbFailure } from '../operations.js';
import { DomainError } from '../core/model.js';
import { AccessError } from '../application/access.js';
import type { Pool, PoolClient } from 'pg';

export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
  mode: 'READ COMMITTED' | 'REPEATABLE READ READ ONLY' = 'READ COMMITTED',
): Promise<T> {
  const client = await pool.connect().catch((err: unknown) => {
    dbFailure('connection_failure');
    throw err;
  });
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL ' + mode);
    const result = await work(client);
    const outcome = await client.query('COMMIT');
    if (outcome.command !== 'COMMIT') throw new Error('Transaction did not commit');
    return result;
  } catch (error) {
    if (!(error instanceof DomainError || error instanceof AccessError))
      dbFailure('transaction_failure');
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
