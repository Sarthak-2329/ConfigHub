import { describe, expect } from 'vitest';
import { seed } from '../src/core/model';
import { database, url } from './database';

describe.skipIf(!url)('PostgreSQL constraints', () => {
  database(
    'enforces one root, parent references, depth, identifiers and cycles even across rows',
    async ({ pg }) => {
      const { db, first } = pg;
      await first.init();
      const insert = 'INSERT INTO config_tenant(id,name,parent_id,depth,ordinal) VALUES ';
      for (const [values, code] of [
        ["('blr','Duplicate','global',1,5)", '23505'],
        ["('bad id','Invalid','global',1,5)", '23514'],
        ["('new','New root',NULL,0,5)", '23505'],
        ["('lost','Missing','other',1,5)", '23503'],
        ["('wrong','Wrong level','global',3,5)", '23503'],
        ["('a','A','b',1,5),('b','B','a',2,6)", '23503'],
        ["('a','A','a',1,5)", '23503'],
      ])
        await expect(db.query(insert + values)).rejects.toMatchObject({ code });
      await expect(
        db.query("UPDATE config_tenant SET parent_id='blr',depth=3 WHERE id='northstar'"),
      ).rejects.toMatchObject({ code: '23503' });
      await expect(
        db.query('DELETE FROM config_override; DELETE FROM config_tenant'),
      ).rejects.toMatchObject({ code: '23503' });
      await expect(db.query('DELETE FROM config_head')).rejects.toMatchObject({ code: '23514' });
      expect((await first.current()).snapshot).toEqual(seed);
    },
  );
  database(
    'enforces definition bounds, type, override references and uniqueness in SQL',
    async ({ pg }) => {
      const { first, db } = pg;
      await first.init();
      const def =
        'INSERT INTO config_definition(key,kind,description,default_value,minimum,maximum,ordinal) VALUES ';
      for (const values of [
        "('bad','map','','{}',null,null,10)",
        "('bad','string','','false',null,null,10)",
        "('bad','number','','5',6,4,10)",
        "('bad','number','','11',0,10,10)",
        "('bad','boolean','','true',0,null,10)",
        "('bad','number','','2','NaN',4,10)",
      ])
        await expect(db.query(def + values)).rejects.toMatchObject({ code: '23514' });
      await expect(
        db.query(def + "('booking.enabled','boolean','','false',null,null,10)"),
      ).rejects.toMatchObject({ code: '23505' });
      const add = 'INSERT INTO config_override(tenant_id,key,value,ordinal) VALUES ';
      for (const [values, code] of [
        ["('missing','booking.enabled','true',3)", '23503'],
        ["('blr','missing','true',3)", '23503'],
        ["('blr','booking.cutoffMinutes','60',3)", '23505'],
        ["('blr','booking.enabled','0',3)", '23514'],
        ["('mum','booking.cutoffMinutes','181',3)", '23514'],
        ["('mum','booking.cutoffMinutes','-1',3)", '23514'],
        ["('mum','support.region','null',3)", '23514'],
      ])
        await expect(db.query(add + values)).rejects.toMatchObject({ code });
      await expect(db.query("UPDATE config_override SET value='false'")).rejects.toMatchObject({
        code: '23514',
      });
      await expect(
        db.query("UPDATE config_definition SET maximum=10 WHERE key='booking.cutoffMinutes'"),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        db.query("DELETE FROM config_definition WHERE key='booking.cutoffMinutes'"),
      ).rejects.toMatchObject({ code: '23503' });
      expect((await first.current()).snapshot).toEqual(seed);
    },
  );
  database(
    'rejects non-contiguous history, mismatched versions and metadata rewrites',
    async ({ pg }) => {
      const { first, db } = pg;
      await first.init();
      await expect(
        db.query(`INSERT INTO config_history SELECT 3,1,author,reason,created_at,
      jsonb_set(snapshot,'{version}','3') FROM config_history`),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        db.query(`INSERT INTO config_history SELECT 2,1,author,reason,created_at,
      snapshot FROM config_history`),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(db.query("UPDATE config_history SET author='rewritten'")).rejects.toMatchObject({
        code: '23514',
      });
      await expect(db.query('DELETE FROM config_history')).rejects.toMatchObject({ code: '23514' });
      await expect(db.query('UPDATE config_head SET version=3')).rejects.toMatchObject({
        code: '23514',
      });
      expect(await first.latestVersion()).toBe(1);
    },
  );
});
