import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

// #66: operador, tutor y vínculo tutor↔alumno. Datos ficticios.
async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000, query_timeout: 10000 });
  const schema = 'actores_' + randomUUID().replaceAll('-', '');
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), otraCoop = randomUUID(), alumno = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_A','Escuela A')", [escuela]);
    await client.query("INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ($1,$3,'A','PERSON'),($2,$3,'B','PERSON')",
      [coop, otraCoop, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'A1','Alumno A')", [alumno, escuela]);
    await fn({ client, coop, otraCoop, alumno, url, schema });
  } finally {
    try { await client.query(`ROLLBACK; DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await client.end(); }
  }
}

const codigo = (promesa) => promesa.then(() => 'ok', (error) => error.code);
const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];

test('operador: rol válido, sin cambio de cooperativa ni borrado; la baja es activo=false', () => isolated(async ({ client, coop, otraCoop }) => {
  const { id } = await uno(client, "INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'Cajero','CAJERO') RETURNING id", [coop]);
  assert.equal(await codigo(client.query("INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'X','DUENO')", [coop])), '23514');
  assert.equal(await codigo(client.query("INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'  ','CAJERO')", [coop])), '23514');
  assert.equal(await codigo(client.query('UPDATE operador SET cooperativa_id=$2 WHERE id=$1', [id, otraCoop])), '55000');
  assert.equal(await codigo(client.query('DELETE FROM operador WHERE id=$1', [id])), '55000');
  await client.query("UPDATE operador SET activo=false, rol='ADMIN' WHERE id=$1", [id]);
  assert.deepEqual(await uno(client, 'SELECT activo, rol FROM operador WHERE id=$1', [id]), { activo: false, rol: 'ADMIN' });
}));

test('tutor: teléfono de 10 dígitos y umbral entero acotado', () => isolated(async ({ client }) => {
  for (const tel of ['55', '55000000001', '55-0000000', '+525500000000']) {
    assert.equal(await codigo(client.query("INSERT INTO tutor(nombre_completo,telefono) VALUES ('T',$1)", [tel])), '23514', tel);
  }
  for (const umbral of [-1, 1000001]) {
    assert.equal(await codigo(client.query("INSERT INTO tutor(nombre_completo,umbral_saldo_bajo_centavos) VALUES ('T',$1)", [umbral])), '23514');
  }
  const { id } = await uno(client, "INSERT INTO tutor(nombre_completo,telefono) VALUES ('T','5500000000') RETURNING id");
  assert.equal(await codigo(client.query('UPDATE tutor SET id=gen_random_uuid() WHERE id=$1', [id])), '55000');
  assert.equal(await codigo(client.query('DELETE FROM tutor WHERE id=$1', [id])), '55000');
}));

test('vínculo: uno vigente por par, revocación definitiva con hora de la BD y re-vinculación en fila nueva', () => isolated(async ({ client, alumno }) => {
  const { id: tutor } = await uno(client, "INSERT INTO tutor(nombre_completo) VALUES ('T') RETURNING id");
  const { id: v1 } = await uno(client, 'INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2) RETURNING id', [tutor, alumno]);
  assert.equal(await codigo(client.query('INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2)', [tutor, alumno])), '23505');
  assert.equal(await codigo(client.query(
    "INSERT INTO tutor_estudiante(tutor_id,estudiante_id,revocado_en) VALUES ($1,$2,now())", [tutor, alumno])), '55000');

  await client.query('UPDATE tutor_estudiante SET puede_configurar_reglas=true WHERE id=$1', [v1]);
  await client.query("UPDATE tutor_estudiante SET revocado_en='2000-01-01' WHERE id=$1", [v1]);
  const revocado = await uno(client,
    "SELECT revocado_en > '2000-01-02' AND revocado_en <= now() AND revocado_en >= created_at AS ahora FROM tutor_estudiante WHERE id=$1", [v1]);
  assert.equal(revocado.ahora, true, 'revocado_en lo fija la BD, no quien actualiza');
  assert.equal(await codigo(client.query('UPDATE tutor_estudiante SET revocado_en=NULL WHERE id=$1', [v1])), '55000');
  assert.equal(await codigo(client.query('UPDATE tutor_estudiante SET puede_configurar_reglas=false WHERE id=$1', [v1])), '55000');
  assert.equal(await codigo(client.query('UPDATE tutor_estudiante SET estudiante_id=gen_random_uuid() WHERE id=$1', [v1])), '55000');
  assert.equal(await codigo(client.query('DELETE FROM tutor_estudiante WHERE id=$1', [v1])), '55000');

  const { id: v2 } = await uno(client, 'INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2) RETURNING id', [tutor, alumno]);
  assert.notEqual(v2, v1);
  const vigentes = await uno(client,
    'SELECT count(*)::int AS n FROM tutor_estudiante WHERE tutor_id=$1 AND estudiante_id=$2 AND revocado_en IS NULL', [tutor, alumno]);
  assert.equal(vigentes.n, 1);
}));

test('revocar desde una transacción iniciada antes del vínculo no falla (now() < created_at)', () => isolated(async ({ client, alumno, url, schema }) => {
  const otra = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000, query_timeout: 10000 });
  await otra.connect();
  try {
    await otra.query(`SET search_path TO ${schema}, pg_catalog`);
    await otra.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await otra.query('SELECT now()'); // fija now() de B antes del alta
    const { id: tutor } = await uno(client, "INSERT INTO tutor(nombre_completo) VALUES ('T') RETURNING id");
    const { id } = await uno(client, 'INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2) RETURNING id', [tutor, alumno]);
    await otra.query('UPDATE tutor_estudiante SET revocado_en=now() WHERE id=$1', [id]);
    await otra.query('COMMIT');
    const fila = await uno(client, 'SELECT revocado_en >= created_at AS ok FROM tutor_estudiante WHERE id=$1', [id]);
    assert.equal(fila.ok, true);
  } finally {
    await otra.query('ROLLBACK').catch(() => {});
    await otra.end();
  }
}));

test('tope diario por alumno: opcional, único, entero seguro y no negativo', () => isolated(async ({ client, alumno }) => {
  const registrar = (id, tope) => client.query('INSERT INTO regla_tutor VALUES ($1,$2)', [id, tope]);
  assert.equal(await codigo(registrar(randomUUID(), 100)), '23503');
  assert.equal(await codigo(registrar(alumno, -1)), '23514');
  assert.equal(await codigo(registrar(alumno, '9007199254740992')), '23514');
  assert.equal(await codigo(registrar(alumno, '1.5')), '22P02');
  await registrar(alumno, null);
  assert.equal(await codigo(registrar(alumno, 1)), '23505');
  for (const tope of ['0', '9007199254740991']) {
    const fila = await uno(client, 'UPDATE regla_tutor SET tope_diario_centavos=$2 WHERE estudiante_id=$1 RETURNING tope_diario_centavos', [alumno, tope]);
    assert.equal(fila.tope_diario_centavos, tope);
  }
}));
