import { insertarDetalleCompra } from './fixtures/detalle-compra.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { Buffer } from 'node:buffer';
import pg from 'pg';

// #45 entrega 1. Datos ficticios: sin nombres reales de menores ni alergias de personas.
async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const config = { connectionString: url.toString(), connectionTimeoutMillis: 3000, query_timeout: 10000 };
  const client = new pg.Client(config);
  const schema = 'intencion_' + randomUUID().replaceAll('-', '');
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), otraCoop = randomUUID(), alumno = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_I','Escuela I')", [escuela]);
    await client.query("INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ($1,$3,'A','PERSON'),($2,$3,'B','PERSON')", [coop, otraCoop, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'I1','Alumno I')", [alumno, escuela]);
    const cuenta = async (tipo, estudiante = null) => (await client.query(
      'INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,tipo,estudiante_id) VALUES ($1,$2,$3,$4) RETURNING id',
      [escuela, coop, tipo, estudiante])).rows[0].id;
    const c = { banco: await cuenta('BANCO'), ingreso: await cuenta('INGRESO_VENTAS'), anticipo: await cuenta('ANTICIPO_ALUMNO', alumno) };
    await fn({ client, config, schema, escuela, coop, otraCoop, alumno, c });
  } finally {
    try { await client.query(`ROLLBACK; DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await client.end(); }
  }
}

const hash = (entrada) => createHash('sha256').update(JSON.stringify(entrada)).digest();
const codigo = (promesa) => promesa.then(() => 'ok', (error) => error.code);

// Paso 1 del contrato: alta en transacción propia; devuelve la fila vigente.
async function alta(db, cooperativa, operacion, llave, entrada) {
  await db.query(`INSERT INTO intento_operacion(cooperativa_id,operacion,llave,hash_entrada) VALUES ($1,$2,$3,$4)
    ON CONFLICT (cooperativa_id,operacion,llave) DO NOTHING`, [cooperativa, operacion, llave, hash(entrada)]);
  return (await db.query('SELECT * FROM intento_operacion WHERE cooperativa_id=$1 AND operacion=$2 AND llave=$3',
    [cooperativa, operacion, llave])).rows[0];
}

// Pasos 2–3: bloquea intención, luego cuentas; confirma en la misma transacción del dinero.
async function cobrarConIntencion(db, s, intentoId, monto, llave) {
  await db.query('BEGIN');
  try {
    const i = (await db.query('SELECT * FROM intento_operacion WHERE id=$1 FOR UPDATE', [intentoId])).rows[0];
    if (i.estado === 'CONFIRMADA') { await db.query('COMMIT'); return { repetida: true, transaccion: i.transaccion_id }; }
    await db.query('SELECT id FROM cuenta_ledger WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[s.c.anticipo, s.c.ingreso]]);
    const t = (await db.query(`INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
      VALUES ($1,$2,$3,'COMPRA',$4,$5) RETURNING id`, [s.escuela, s.coop, s.alumno, llave, monto])).rows[0].id;
    await db.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
      VALUES ($1,$2,$3,'DEBITO',$5),($1,$2,$4,'CREDITO',$5)`, [t, s.coop, s.c.anticipo, s.c.ingreso, monto]);
    await insertarDetalleCompra(db, t, s.coop, monto);
    await db.query(`UPDATE intento_operacion SET estado='CONFIRMADA', evaluaciones=evaluaciones+1, resultado=$2, transaccion_id=$3
      WHERE id=$1`, [intentoId, { ok: true, transaccionId: t }, t]);
    await db.query('COMMIT');
    return { repetida: false, transaccion: t };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
}

// §4: otra transacción; transición condicional y auditoría + conteo deduplicados.
async function persistirRechazo(db, s, intentoId, motivo, { reglas = [], productos = [], alergenos = [], fallar = false, evaluadoEn = new Date() } = {}) {
  await db.query('BEGIN');
  try {
    const i = (await db.query('SELECT estado FROM intento_operacion WHERE id=$1 FOR UPDATE', [intentoId])).rows[0];
    if (i.estado !== 'CONFIRMADA') {
      await db.query("UPDATE intento_operacion SET estado='RECHAZADA', evaluaciones=evaluaciones+1, ultimo_motivo=$2 WHERE id=$1", [intentoId, motivo]);
    }
    // §1 paso 4: el hecho y su día CDMX salen del instante de evaluación, no del commit.
    const nuevo = (await db.query(`INSERT INTO auditoria_rechazo(intento_id,cooperativa_id,escuela_id,estudiante_id,motivo,reglas,productos,ocurrido_en)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (intento_id,motivo) DO NOTHING RETURNING id`,
    [intentoId, s.coop, s.escuela, motivo === 'CREDENCIAL_INVALIDA' ? null : s.alumno, motivo, reglas, productos, evaluadoEn])).rowCount === 1;
    if (nuevo) {
      for (const alergeno of new Set(alergenos)) {
        await db.query(`INSERT INTO conteo_bloqueo(cooperativa_id,fecha_cdmx,alergeno) VALUES ($1,($3::timestamptz AT TIME ZONE 'America/Mexico_City')::date,$2)
          ON CONFLICT (cooperativa_id,fecha_cdmx,alergeno) DO UPDATE SET n = conteo_bloqueo.n + 1`, [s.coop, alergeno, evaluadoEn]);
      }
    }
    if (fallar) throw new Error('fallo inyectado');
    await db.query('COMMIT');
    return { nuevo, confirmada: i.estado === 'CONFIRMADA' };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
}

async function enParalelo({ config, schema }, n, fn) {
  const clients = Array.from({ length: n }, () => new pg.Client(config));
  try {
    await Promise.all(clients.map(async (db) => { await db.connect(); await db.query(`SET search_path TO ${schema}, pg_catalog`); }));
    return await Promise.all(clients.map(fn));
  } finally { await Promise.all(clients.map((db) => db.end())); }
}
const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
async function recargar(s, monto) {
  const db = s.client;
  await db.query('BEGIN');
  const t = (await db.query(`INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
    VALUES ($1,$2,$3,'RECARGA_CODI',$4,$5) RETURNING id`, [s.escuela, s.coop, s.alumno, randomUUID(), monto])).rows[0].id;
  await db.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
    VALUES ($1,$2,$3,'DEBITO',$5),($1,$2,$4,'CREDITO',$5)`, [t, s.coop, s.c.banco, s.c.anticipo, monto]);
  await db.query('COMMIT');
}

test('alta: hash permanente, ámbito por cooperativa y supervivencia al rollback', () => isolated(async (s) => {
  const { client: db } = s;
  const a = await alta(db, s.coop, 'COBRAR', 'K1', { total: 5 });
  const b = await alta(db, s.coop, 'COBRAR', 'K1', { total: 9 });
  assert.equal(b.id, a.id);
  assert.ok(Buffer.compare(b.hash_entrada, hash({ total: 9 })) !== 0, 'otra entrada se detecta por hash → 409');
  const otra = await alta(db, s.otraCoop, 'COBRAR', 'K1', { total: 5 });
  assert.notEqual(otra.id, a.id, 'dos cooperativas con la misma llave no colisionan');
  assert.notEqual((await alta(db, s.coop, 'ANULAR', 'K1', { total: 5 })).id, a.id);
  await db.query('BEGIN');
  await db.query("UPDATE intento_operacion SET evaluaciones=1 WHERE id=$1", [a.id]);
  await db.query('ROLLBACK');
  assert.equal((await uno(db, 'SELECT count(*)::int n FROM intento_operacion WHERE id=$1', [a.id])).n, 1, 'la intención sobrevive al rollback del dinero');
  assert.equal(await codigo(db.query("INSERT INTO intento_operacion(cooperativa_id,operacion,llave,hash_entrada) VALUES ($1,'COBRAR','K2',$2)", [s.coop, Buffer.alloc(31)])), '23514');
  assert.equal(await codigo(db.query("INSERT INTO intento_operacion(cooperativa_id,operacion,llave,hash_entrada) VALUES ($1,'OTRA','K3',$2)", [s.coop, hash(1)])), '23514');
}));

test('confirmación: absorbente, coherente y sin borrado', () => isolated(async (s) => {
  const { client: db } = s;
  await recargar(s, 10);
  const i = await alta(db, s.coop, 'COBRAR', 'K', { total: 3 });
  assert.equal(await codigo(db.query("UPDATE intento_operacion SET estado='CONFIRMADA' WHERE id=$1", [i.id])), '23514');
  const r = await cobrarConIntencion(db, s, i.id, 3, 'K');
  for (const sql of ["UPDATE intento_operacion SET estado='RECHAZADA', resultado=NULL, transaccion_id=NULL WHERE id=$1",
    "UPDATE intento_operacion SET ultimo_motivo='SALDO_INSUFICIENTE' WHERE id=$1",
    "UPDATE intento_operacion SET hash_entrada=decode(repeat('00',32),'hex') WHERE id=$1"]) {
    assert.equal(await codigo(db.query(sql, [i.id])), '55000', sql);
  }
  assert.equal(await codigo(db.query('DELETE FROM intento_operacion WHERE id=$1', [i.id])), '55000');
  assert.equal(await codigo(db.query('TRUNCATE intento_operacion CASCADE')), '55000');
  const fila = await uno(db, 'SELECT estado, transaccion_id, resultado FROM intento_operacion WHERE id=$1', [i.id]);
  assert.deepEqual([fila.estado, fila.transaccion_id, fila.resultado.transaccionId], ['CONFIRMADA', r.transaccion, r.transaccion]);
  const j = await alta(db, s.coop, 'ANULAR', 'K', { x: 1 });
  assert.equal(await codigo(db.query("UPDATE intento_operacion SET estado='CONFIRMADA', resultado='{}', transaccion_id=$2 WHERE id=$1", [j.id, r.transaccion])), '23505', 'una transacción confirma una sola intención');
  const k = await alta(db, s.coop, 'ANULAR', 'K9', { x: 2 });
  await db.query("UPDATE intento_operacion SET evaluaciones=2 WHERE id=$1", [k.id]);
  assert.equal(await codigo(db.query("UPDATE intento_operacion SET evaluaciones=1 WHERE id=$1", [k.id])), '55000');
}));

test('misma llave en 10 conexiones simultáneas: un solo cobro y el mismo resultado', () => isolated(async (s) => {
  await recargar(s, 10);
  const i = await alta(s.client, s.coop, 'COBRAR', 'K', { total: 4 });
  const r = await enParalelo(s, 10, (db) => cobrarConIntencion(db, s, i.id, 4, 'K'));
  assert.equal(r.filter((x) => !x.repetida).length, 1);
  assert.equal(new Set(r.map((x) => x.transaccion)).size, 1);
  assert.equal((await uno(s.client, "SELECT count(*)::int n FROM transaccion WHERE tipo='COMPRA'")).n, 1);
  assert.equal((await uno(s.client, 'SELECT saldo_centavos::int n FROM cuenta_ledger WHERE id=$1', [s.c.anticipo])).n, 6);
}));

test('auditoría y conteo deduplicados por (intención, motivo), también en concurrencia', () => isolated(async (s) => {
  const { client: db } = s;
  const p = [randomUUID(), randomUUID()];
  const i = await alta(db, s.coop, 'COBRAR', 'K', { total: 5 });
  const bloqueo = { reglas: ['ALERGENO'], productos: p, alergenos: ['cacahuate', 'cacahuate', 'soya'] };
  const r = await enParalelo(s, 10, (c) => persistirRechazo(c, s, i.id, 'PRODUCTO_BLOQUEADO', bloqueo));
  assert.equal(r.filter((x) => x.nuevo).length, 1);
  const conteo = async () => (await db.query('SELECT alergeno, n::int FROM conteo_bloqueo ORDER BY alergeno')).rows.map((f) => `${f.alergeno}:${f.n}`);
  assert.deepEqual(await conteo(), ['cacahuate:1', 'soya:1'], 'dos productos con el mismo alérgeno cuentan una vez');
  await persistirRechazo(db, s, i.id, 'SALDO_INSUFICIENTE');
  assert.equal((await uno(db, 'SELECT count(*)::int n FROM auditoria_rechazo WHERE intento_id=$1', [i.id])).n, 2, 'motivo nuevo es otro hecho');
  const j = await alta(db, s.coop, 'COBRAR', 'K2', { total: 5 });
  await assert.rejects(persistirRechazo(db, s, j.id, 'PRODUCTO_BLOQUEADO', { ...bloqueo, fallar: true }));
  assert.deepEqual(await conteo(), ['cacahuate:1', 'soya:1'], 'el rollback de la auditoría revierte el incremento');
  assert.equal((await uno(db, 'SELECT estado FROM intento_operacion WHERE id=$1', [j.id])).estado, 'EN_CURSO');
  await persistirRechazo(db, s, j.id, 'PRODUCTO_BLOQUEADO', bloqueo);
  assert.deepEqual(await conteo(), ['cacahuate:2', 'soya:2'], 'otra llave suma otro hecho');
  const columnas = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='conteo_bloqueo'", [s.schema])).rows.map((f) => f.column_name).sort();
  assert.deepEqual(columnas, ['alergeno', 'cooperativa_id', 'fecha_cdmx', 'n'], 'el agregado no guarda alumno, intento ni hora');
  // Evaluado a las 23:59:59 CDMX y persistido después de medianoche: cuenta en el día de la evaluación.
  const k = await alta(db, s.coop, 'COBRAR', 'K3', { total: 5 });
  await persistirRechazo(db, s, k.id, 'PRODUCTO_BLOQUEADO', { ...bloqueo, alergenos: ['trigo'], evaluadoEn: new Date('2026-12-05T05:59:59Z') });
  assert.deepEqual(await uno(db, "SELECT fecha_cdmx::text f, n::int FROM conteo_bloqueo WHERE alergeno='trigo'"), { f: '2026-12-04', n: 1 });
  assert.equal((await uno(db, 'SELECT ocurrido_en FROM auditoria_rechazo WHERE intento_id=$1', [k.id])).ocurrido_en.toISOString(), '2026-12-05T05:59:59.000Z');
}));

test('A5: rechazo tardío tras una confirmación no altera la intención', () => isolated(async (s) => {
  const { client: db } = s;
  await recargar(s, 10);
  const i = await alta(db, s.coop, 'COBRAR', 'K', { total: 2 });
  const b = await cobrarConIntencion(db, s, i.id, 2, 'K');
  const a = await persistirRechazo(db, s, i.id, 'SALDO_INSUFICIENTE');
  assert.deepEqual(a, { nuevo: true, confirmada: true });
  const c = await cobrarConIntencion(db, s, i.id, 2, 'K');
  assert.deepEqual(c, { repetida: true, transaccion: b.transaccion });
  const fila = await uno(db, 'SELECT estado, ultimo_motivo, evaluaciones FROM intento_operacion WHERE id=$1', [i.id]);
  assert.deepEqual([fila.estado, fila.ultimo_motivo, fila.evaluaciones], ['CONFIRMADA', null, 1]);
}));

test('restricciones de auditoría y conteo', () => isolated(async (s) => {
  const { client: db } = s;
  const i = await alta(db, s.coop, 'COBRAR', 'K', { total: 1 });
  const insertar = (estudiante, motivo, reglas = [], productos = []) => codigo(db.query(`INSERT INTO auditoria_rechazo(intento_id,cooperativa_id,escuela_id,estudiante_id,motivo,reglas,productos)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [i.id, s.coop, s.escuela, estudiante, motivo, reglas, productos]));
  assert.equal(await insertar(s.alumno, 'CREDENCIAL_INVALIDA'), '23514');
  assert.equal(await insertar(null, 'SALDO_INSUFICIENTE'), '23514');
  assert.equal(await insertar(s.alumno, 'PRODUCTO_BLOQUEADO'), '23514', 'bloqueo exige tipo de regla y productos');
  assert.equal(await insertar(s.alumno, 'PRODUCTO_BLOQUEADO', ['cacahuate'], [randomUUID()]), '23514', 'nunca un código de alérgeno');
  assert.equal(await insertar(s.alumno, 'TOPE_DIARIO', ['CATEGORIA'], []), '23514');
  assert.equal(await insertar(null, 'CREDENCIAL_INVALIDA'), 'ok');
  assert.equal(await codigo(db.query("UPDATE auditoria_rechazo SET motivo='TOPE_DIARIO'")), '55000');
  assert.equal(await codigo(db.query('DELETE FROM auditoria_rechazo')), '55000');
  assert.equal(await codigo(db.query(`INSERT INTO auditoria_rechazo(intento_id,cooperativa_id,escuela_id,estudiante_id,motivo)
    VALUES ($1,$2,$3,$4,'ALUMNO_INACTIVO')`, [i.id, s.otraCoop, s.escuela, s.alumno])), '23503', 'la auditoría no cruza cooperativas');
  await db.query("INSERT INTO conteo_bloqueo(cooperativa_id,fecha_cdmx,alergeno,n) VALUES ($1,'2026-12-05','soya',3)", [s.coop]);
  assert.equal(await codigo(db.query("UPDATE conteo_bloqueo SET n=2")), '55000');
  assert.equal(await codigo(db.query("UPDATE conteo_bloqueo SET fecha_cdmx='2026-12-06'")), '55000');
  assert.equal(await codigo(db.query('DELETE FROM conteo_bloqueo')), '55000');
  assert.equal(await codigo(db.query("INSERT INTO conteo_bloqueo(cooperativa_id,fecha_cdmx,alergeno) VALUES ($1,'2026-12-05','Soya')", [s.coop])), '23514');
}));
