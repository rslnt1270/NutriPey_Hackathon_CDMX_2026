import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

// #45 entrega 2. Datos ficticios; ids de pey inventados para la prueba, sin llamadas a pey.
async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const config = { connectionString: url.toString(), connectionTimeoutMillis: 3000, query_timeout: 10000 };
  const client = new pg.Client(config);
  const schema = 'recargas_' + randomUUID().replaceAll('-', '');
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), alumno = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_R','Escuela R')", [escuela]);
    await client.query("INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ($1,$2,'R','PERSON')", [coop, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'R1','Alumno R')", [alumno, escuela]);
    const cuenta = async (tipo, estudiante = null) => (await client.query(
      'INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,tipo,estudiante_id) VALUES ($1,$2,$3,$4) RETURNING id',
      [escuela, coop, tipo, estudiante])).rows[0].id;
    const c = { banco: await cuenta('BANCO'), caja: await cuenta('CAJA_EFECTIVO'), anticipo: await cuenta('ANTICIPO_ALUMNO', alumno) };
    await fn({ client, config, schema, escuela, coop, alumno, c });
  } finally {
    try { await client.query(`ROLLBACK; DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await client.end(); }
  }
}

const codigo = (promesa) => promesa.then(() => 'ok', (error) => error.code);
const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const nuevaRecarga = async (s, { metodo = 'CODI_QR', monto = 1, qr = randomUUID() } = {}) => (await s.client.query(
  `INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,expira_en)
   VALUES ($1,$2,$3,$4,$5,$6, now() + interval '10 minutes') RETURNING id`,
  [s.escuela, s.coop, s.alumno, metodo, monto, metodo === 'CODI_QR' ? qr : null])).rows[0].id;

// Patrón de acreditarRecarga CoDi: lock de recarga, vínculo antes que estado, cuentas en orden.
async function acreditar(db, s, recargaId, pago, monto) {
  await db.query('BEGIN');
  try {
    const r = await uno(db, 'SELECT * FROM recarga WHERE id=$1 FOR UPDATE', [recargaId]);
    const incidencia = async (motivo) => db.query(`INSERT INTO incidencia_pago(pey_transaction_id,recarga_id,fuente,motivo,monto_centavos)
      VALUES ($1,$2,'WEBHOOK',$3,$4) ON CONFLICT (pey_transaction_id) WHERE webhook_id IS NULL DO NOTHING`, [pago, recargaId, motivo, monto]);
    const v = await uno(db, 'SELECT * FROM acreditacion_recarga WHERE recarga_id=$1', [recargaId]);
    if (v) {
      if (v.pey_transaction_id !== pago) await incidencia('PAGO_ADICIONAL');
      await db.query('COMMIT');
      return v.pey_transaction_id === pago ? { ok: true, yaAcreditada: true, transaccion: v.transaccion_id } : { ok: false, motivo: 'PAGO_ADICIONAL' };
    }
    const motivo = !['PENDIENTE', 'EXPIRADA'].includes(r.status) ? 'REVISION_MANUAL' : Number(r.monto_centavos) !== monto ? 'MONTO_DISTINTO' : null;
    if (motivo) {
      await incidencia(motivo);
      if (r.status !== 'REVISION') await db.query("UPDATE recarga SET status='REVISION' WHERE id=$1", [recargaId]);
      await db.query('COMMIT');
      return { ok: false, motivo };
    }
    await db.query('SELECT id FROM cuenta_ledger WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[s.c.banco, s.c.anticipo]]);
    const t = (await db.query(`INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
      VALUES ($1,$2,$3,'RECARGA_CODI',$4,$5) RETURNING id`, [s.escuela, s.coop, s.alumno, pago, monto])).rows[0].id;
    await db.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
      VALUES ($1,$2,$3,'DEBITO',$5),($1,$2,$4,'CREDITO',$5)`, [t, s.coop, s.c.banco, s.c.anticipo, monto]);
    await db.query('INSERT INTO acreditacion_recarga(recarga_id,cooperativa_id,transaccion_id,pey_transaction_id) VALUES ($1,$2,$3,$4)', [recargaId, s.coop, t, pago]);
    await db.query("UPDATE recarga SET status='PAGADA', pagada_en=now() WHERE id=$1", [recargaId]);
    await db.query('COMMIT');
    return { ok: true, yaAcreditada: false, transaccion: t };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
}

async function enParalelo({ config, schema }, n, fn) {
  const clients = Array.from({ length: n }, () => new pg.Client(config));
  try {
    await Promise.all(clients.map(async (db) => { await db.connect(); await db.query(`SET search_path TO ${schema}, pg_catalog`); }));
    return await Promise.all(clients.map(fn));
  } finally { await Promise.all(clients.map((db) => db.end())); }
}
const saldo = async (s) => Number((await uno(s.client, 'SELECT saldo_centavos FROM cuenta_ledger WHERE id=$1', [s.c.anticipo])).saldo_centavos);

test('recarga: método, monto, referencias pey y transiciones', () => isolated(async (s) => {
  const { client: db } = s;
  const ins = (metodo, monto, qr, tx) => codigo(db.query(`INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,pey_transaction_id,expira_en)
    VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '10 minutes')`, [s.escuela, s.coop, s.alumno, metodo, monto, qr, tx]));
  assert.equal(await ins('CODI_QR', 0, null, null), '23514');
  assert.equal(await ins('CODI_QR', 1000001, null, null), '23514', 'tope por operación');
  assert.equal(await ins('EFECTIVO', 5, 'qr', null), '23514');
  assert.equal(await ins('CODI_QR', 5, null, 'tx'), '23514', 'transactionId de creación solo en push');
  assert.equal(await ins('CODI_PN', 5, null, 'tx-pn'), 'ok');
  const r = await nuevaRecarga(s, { qr: null });
  await db.query("UPDATE recarga SET pey_codi_qr_id='qr-1' WHERE id=$1", [r]);
  assert.equal(await codigo(db.query("UPDATE recarga SET pey_codi_qr_id='qr-2' WHERE id=$1", [r])), '55000', 'id de pey se asigna una vez');
  assert.equal(await codigo(db.query('UPDATE recarga SET monto_centavos=2 WHERE id=$1', [r])), '55000');
  assert.equal(await codigo(db.query("UPDATE recarga SET status='PAGADA', pagada_en=now() WHERE id=$1", [r])), '23514', 'PAGADA sin acreditación no confirma');
  await db.query("UPDATE recarga SET status='EXPIRADA' WHERE id=$1", [r]);
  assert.equal(await codigo(db.query("UPDATE recarga SET status='PENDIENTE' WHERE id=$1", [r])), '55000');
  assert.equal(await codigo(db.query('DELETE FROM recarga')), '55000');
}));

test('mismo pago en 10 conexiones simultáneas: una acreditación', () => isolated(async (s) => {
  const r = await nuevaRecarga(s);
  const res = await enParalelo(s, 10, (db) => acreditar(db, s, r, 'PAGO-1', 1));
  assert.equal(res.filter((x) => x.ok && !x.yaAcreditada).length, 1);
  assert.equal(res.filter((x) => x.yaAcreditada).length, 9);
  assert.equal(new Set(res.map((x) => x.transaccion)).size, 1);
  assert.equal(await saldo(s), 1);
  assert.equal((await uno(s.client, 'SELECT status FROM recarga WHERE id=$1', [r])).status, 'PAGADA');
}));

test('A6: pagos distintos al mismo QR, en carrera y repetidos, acreditan una vez', () => isolated(async (s) => {
  const r = await nuevaRecarga(s);
  const res = await enParalelo(s, 2, (db, i) => acreditar(db, s, r, `P${i + 1}`, 1));
  assert.equal(res.filter((x) => x.ok).length, 1);
  const ganador = res.findIndex((x) => x.ok) === 0 ? 'P1' : 'P2';
  const perdedor = ganador === 'P1' ? 'P2' : 'P1';
  assert.deepEqual(await acreditar(s.client, s, r, perdedor, 1), { ok: false, motivo: 'PAGO_ADICIONAL' });
  assert.deepEqual(await acreditar(s.client, s, r, 'P3', 1), { ok: false, motivo: 'PAGO_ADICIONAL' });
  assert.equal((await acreditar(s.client, s, r, ganador, 1)).yaAcreditada, true);
  assert.equal(await saldo(s), 1);
  const inc = (await s.client.query('SELECT pey_transaction_id FROM incidencia_pago ORDER BY 1')).rows.map((f) => f.pey_transaction_id);
  assert.deepEqual(inc, [perdedor, 'P3'].sort(), 'incidencias deduplicadas por pago');
  assert.equal((await uno(s.client, 'SELECT status FROM recarga WHERE id=$1', [r])).status, 'PAGADA', 'un pago adicional no pasa PAGADA a REVISION');
}));

test('monto distinto y REVISION: incidencia sin asientos; EXPIRADA se recupera', () => isolated(async (s) => {
  const { client: db } = s;
  const r = await nuevaRecarga(s, { monto: 5 });
  assert.deepEqual(await acreditar(db, s, r, 'X', 4), { ok: false, motivo: 'MONTO_DISTINTO' });
  assert.deepEqual(await acreditar(db, s, r, 'Y', 5), { ok: false, motivo: 'REVISION_MANUAL' });
  assert.equal((await uno(db, "SELECT count(*)::int n FROM transaccion")).n, 0);
  assert.equal(await codigo(db.query("UPDATE incidencia_pago SET motivo='PAGO_ADICIONAL'")), '55000');
  const e = await nuevaRecarga(s);
  await db.query("UPDATE recarga SET status='EXPIRADA' WHERE id=$1", [e]);
  assert.equal((await acreditar(db, s, e, 'Z', 1)).ok, true, 'acreditar recupera EXPIRADA');
  assert.equal(await codigo(db.query("UPDATE recarga SET status='EXPIRADA' WHERE id=$1", [e])), '55000', 'el cron no toca PAGADA');
}));

test('vínculo: valida tipo, monto y alumno; inmutable', () => isolated(async (s) => {
  const { client: db } = s;
  const r = await nuevaRecarga(s, { monto: 3 });
  const otro = randomUUID();
  await db.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'R2','Alumno S')", [otro, s.escuela]);
  const anticipoOtro = (await db.query("INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,tipo,estudiante_id) VALUES ($1,$2,'ANTICIPO_ALUMNO',$3) RETURNING id",
    [s.escuela, s.coop, otro])).rows[0].id;
  const vincular = async (tipo, monto, debito, alumno = s.alumno, anticipo = s.c.anticipo) => {
    await db.query('BEGIN');
    try {
      const t = (await db.query(`INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [s.escuela, s.coop, alumno, tipo, randomUUID(), monto])).rows[0].id;
      await db.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
        VALUES ($1,$2,$3,'DEBITO',$5),($1,$2,$4,'CREDITO',$5)`, [t, s.coop, debito, anticipo, monto]);
      await db.query("INSERT INTO acreditacion_recarga(recarga_id,cooperativa_id,transaccion_id,pey_transaction_id) VALUES ($1,$2,$3,'V')", [r, s.coop, t]);
      await db.query("UPDATE recarga SET status='PAGADA', pagada_en=now() WHERE id=$1", [r]);
      await db.query('COMMIT');
      return 'ok';
    } catch (error) { await db.query('ROLLBACK'); return error.code; }
  };
  assert.equal(await vincular('RECARGA_EFECTIVO', 3, s.c.caja), '23514');
  assert.equal(await vincular('RECARGA_CODI', 2, s.c.banco), '23514');
  assert.equal(await vincular('RECARGA_CODI', 3, s.c.banco, otro, anticipoOtro), '23514', 'otro alumno');
  assert.equal(await vincular('RECARGA_CODI', 3, s.c.banco), 'ok');
  assert.equal(await codigo(db.query('DELETE FROM acreditacion_recarga')), '55000');
  assert.equal(await codigo(db.query("UPDATE acreditacion_recarga SET pey_transaction_id='W'")), '55000');
}));

test('webhook: un evento por webhook-id, reproceso tras fallo y PROCESADO absorbente', () => isolated(async (s) => {
  const { client: db } = s;
  const recibir = () => db.query(`INSERT INTO webhook_evento(webhook_id,tipo,payload) VALUES ('msg_1','codi.qr.payment_received','{"transactionId":"T"}')
    ON CONFLICT (webhook_id) DO NOTHING RETURNING estado`);
  assert.equal((await recibir()).rowCount, 1);
  await db.query('BEGIN');
  await db.query("UPDATE webhook_evento SET intentos=intentos+1 WHERE webhook_id='msg_1'");
  await db.query('ROLLBACK');
  assert.equal((await recibir()).rowCount, 0, 'reenvío no duplica');
  assert.equal((await uno(db, "SELECT estado FROM webhook_evento WHERE webhook_id='msg_1'")).estado, 'PENDIENTE', 'un fallo deja el evento para reprocesar');
  assert.equal(await codigo(db.query("UPDATE webhook_evento SET estado='PROCESADO' WHERE webhook_id='msg_1'")), '23514');
  await db.query("UPDATE webhook_evento SET estado='PROCESADO', resultado='ACREDITADO', procesado_en=now(), intentos=1 WHERE webhook_id='msg_1'");
  assert.equal(await codigo(db.query("UPDATE webhook_evento SET resultado='DUPLICADO' WHERE webhook_id='msg_1'")), '55000');
  assert.equal(await codigo(db.query("UPDATE webhook_evento SET payload='{}' WHERE webhook_id='msg_1'")), '55000');
  assert.equal(await codigo(db.query('DELETE FROM webhook_evento')), '55000');
  for (const extra of ["resultado='ACREDITADO'", 'procesado_en=now()']) {
    assert.equal(await codigo(db.query(`INSERT INTO webhook_evento(webhook_id,tipo,payload) VALUES ('msg_x','t','{}');
      UPDATE webhook_evento SET ${extra} WHERE webhook_id='msg_x'`)), '23514', `PENDIENTE con ${extra}`);
  }
}));
