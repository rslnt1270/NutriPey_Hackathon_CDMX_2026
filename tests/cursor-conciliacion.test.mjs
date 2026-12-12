import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

test('cursor por cooperativa: token opaco, fin del historial y avance concurrente obsoleto', async () => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/nutripey_test');
  const schema = 'cursor_' + randomUUID().replaceAll('-', '');
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
    const dir = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      await db.query(await readFile(new URL(file, dir), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID();
    await db.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES($1,'C-FICTICIA','Ficticia')", [escuela]);
    await db.query("INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES($1,$2,'Ficticia','PERSON')", [coop, escuela]);
    const insertar = (token) => db.query("INSERT INTO cursor_conciliacion(cooperativa_id,bank_account_id,next_token) VALUES($1,'ba-test',$2)", [coop, token]);
    await assert.rejects(insertar(''), { code: '23514' });
    await insertar('token opaco /+?=');
    await assert.rejects(insertar('otro'), { code: '23505' });
    const avanzar = () => db.query('UPDATE cursor_conciliacion SET next_token=NULL, version=version+1 WHERE cooperativa_id=$1 AND version=1', [coop]);
    assert.equal((await avanzar()).rowCount, 1);
    assert.equal((await avanzar()).rowCount, 0);
    assert.deepEqual((await db.query('SELECT next_token,version FROM cursor_conciliacion')).rows, [{ next_token: null, version: '2' }]);
  } finally {
    try { await db.query(`ROLLBACK; DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await db.end(); }
  }
});
