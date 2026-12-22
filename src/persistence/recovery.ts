import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { passwordHash } from '../application/access.js';
import { validText, type Revision } from '../core/model.js';
import { validateRevision, verify } from './migrations.js';
import { archivePage } from './queries.js';
import { transaction } from './transaction.js';

// Offline archive scan with bounded memory. A valid graph alone cannot prove historical authenticity.
export async function verifyArchive(url: string) {
  const db = new Pool({ connectionString: url });
  try {
    const { version } = await verify(db);
    return await transaction(
      db,
      async (client) => {
        let count = 0;

        for (;;) {
          const page = await client.query<Revision>(archivePage, [count]);
          if (!page.rowCount) break;
          for (const row of page.rows) validateRevision(row, ++count);
        }
        if (count !== version)
          throw new Error('Archive changed during verification or is incomplete');
        return { verified: count };
      },
      'REPEATABLE READ READ ONLY',
    );
  } finally {
    await db.end();
  }
}

// Run only with traffic fenced and the original database untouched.
export async function quarantine(
  url: string,
  confirm: string | undefined,
  login: string | undefined,
  password: string | undefined,
) {
  const dest = new URL(url);
  if (
    !confirm ||
    !/^confighub_recovery_[a-z0-9_]+$/.test(confirm) ||
    dest.pathname !== '/' + confirm ||
    dest.search ||
    !['127.0.0.1', 'localhost', '[::1]', 'postgres'].includes(dest.hostname) ||
    !login ||
    !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(login) ||
    !validText(password, 256) ||
    password.length < 16
  )
    throw Error(
      'Require an isolated recovery database, matching confirmation and a new administrator',
    );
  const hash = await passwordHash(password),
    id = randomUUID();
  const db = new Pool({ connectionString: url });
  try {
    await transaction(db, async (client) => {
      const guard = await client.query(
        'SELECT 1 FROM config_head WHERE current_database()=$1 FOR UPDATE',
        [confirm],
      );
      if (guard.rowCount !== 1) throw Error('Recovery destination mismatch');
      await client.query(`UPDATE config_credential SET revoked=true WHERE NOT revoked;
        UPDATE config_grant SET retired=true WHERE NOT retired;
        UPDATE config_identity SET disabled=true,password=CASE WHEN login IS NULL THEN NULL ELSE 'invalidated' END`);
      await client.query('INSERT INTO config_identity VALUES ($1,$2,$2,$3,false)', [
        id,
        login,
        hash,
      ]);
      await client.query(
        "INSERT INTO config_grant(id,user_id,role) VALUES ($1,$2,'PLATFORM_ADMIN')",
        [randomUUID(), id],
      );
      await client.query(
        `INSERT INTO config_audit(actor,type,display,action,resource)
        VALUES($1,'PLATFORM_ADMIN',$2,'recovery.quarantine','all previous identities')`,
        [id, login],
      );
    });
  } finally {
    await db.end();
  }
}
