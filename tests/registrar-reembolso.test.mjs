import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { ErrorEntrada, ErrorIdempotencia, ErrorNoAutorizado } from '../src/server/ledger/index.ts';
import { crearRecargas } from '../src/server/ledger/recargas.ts';
import { crearReembolsos } from '../src/server/ledger/reembolsos.ts';

// #29: registrarReembolso contra PostgreSQL real. Datos ficticios; no se mueve dinero real.
async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'reembolso_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 22, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const [escuela, otraEscuela, coop, coopB, coopX, alumno, alumnoB, alumnoX] = Array.from({ length: 8 }, randomUUID);
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_29','E29'), ($2,'FICTICIA_29X','E29X')", [escuela, otraEscuela]);
    await client.query(`INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES
      ($1,$4,'A','PERSON'), ($2,$4,'B','PERSON'), ($3,$5,'X','PERSON')`, [coop, coopB, coopX, escuela, otraEscuela]);
    await client.query(`INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES
      ($1,$4,'S29','Alumno Ficticio'), ($2,$4,'S29B','Alumno Ficticio B'), ($3,$5,'S29X','Alumno Ficticio X')`,
    [alumno, alumnoB, alumnoX, escuela, otraEscuela]);
    const op = async (cooperativa, rol, activo = true) => (await client.query(
      'INSERT INTO operador(cooperativa_id,nombre,rol,activo) VALUES ($1,$2,$3,$4) RETURNING id', [cooperativa, 'Operador ficticio', rol, activo])).rows[0].id;
    const ops = { admin: await op(coop, 'ADMIN'), cajero: await op(coop, 'CAJERO'), inactivo: await op(coop, 'ADMIN', false), adminB: await op(coopB, 'ADMIN') };
    await fn({ client, pool, ledger: crearReembolsos(pool), escuela, coop, coopB, alumno, alumnoB, alumnoX, ops });
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const contar = async (s, sql, params = []) => Number((await uno(s.client, `SELECT count(*) AS n FROM ${sql}`, params)).n);
const saldo = async (s, alumno = s.alumno) => Number((await uno(s.client,
  "SELECT coalesce(sum(saldo_centavos),0) AS s FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO' AND estudiante_id=$1", [alumno])).s);

/** Recarga CoDi ficticia directa en el ledger, para tener saldo que reembolsar. */
async function fondear(s, monto, { alumno = s.alumno, coop = s.coop } = {}) {
  await s.client.query('BEGIN');
  await s.client.query(`INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,estudiante_id,tipo) VALUES ($1,$2,NULL,'BANCO'),
    ($1,$2,$3,'ANTICIPO_ALUMNO') ON CONFLICT DO NOTHING`, [s.escuela, coop, alumno]);
  const t = await uno(s.client, `INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
    VALUES ($1,$2,$3,'RECARGA_CODI',$4,$5) RETURNING id`, [s.escuela, coop, alumno, 'tx-' + randomUUID(), monto]);
  await s.client.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
    SELECT $1, $2, id, CASE tipo WHEN 'BANCO' THEN 'DEBITO' ELSE 'CREDITO' END, $4 FROM cuenta_ledger
     WHERE cooperativa_id=$2 AND (tipo='BANCO' OR estudiante_id=$3)`, [t.id, coop, alumno, monto]);
  await s.client.query('COMMIT');
}

let ref = 0;
const entrada = (s, extra = {}) => ({ idempotencyKey: randomUUID(), operadorId: s.ops.admin, cooperativaId: s.coop,
  estudianteId: s.alumno, montoCentavos: 100, referenciaTransferencia: `RASTREO29${++ref}`, motivo: 'SOLICITUD_TUTOR', ...extra });

async function partidaYReconstruccion(s) {
  assert.equal(await contar(s, `(SELECT transaccion_id FROM asiento_contable GROUP BY transaccion_id
    HAVING sum(CASE WHEN tipo_asiento='DEBITO' THEN monto_centavos ELSE -monto_centavos END) <> 0) x`), 0, 'partida doble');
  assert.equal(await contar(s, `cuenta_ledger c WHERE saldo_centavos <> (SELECT coalesce(sum(
    CASE WHEN (c.tipo IN ('BANCO','CAJA_EFECTIVO')) = (a.tipo_asiento='DEBITO') THEN monto_centavos ELSE -monto_centavos END),0)
    FROM asiento_contable a WHERE a.cuenta_ledger_id=c.id)`), 0, 'saldo materializado = asientos');
}

test('ADMIN reembolsa: débito ANTICIPO, crédito BANCO, auditoría; tres reintentos dan un efecto', () => isolated(async (s) => {
  await fondear(s, 1000);
  const e = entrada(s, { montoCentavos: 400, referenciaTransferencia: 'rastreo29a' });
  const r = await s.ledger.registrarReembolso(e);
  assert.deepEqual({ ...r, transaccionId: undefined }, { ok: true, transaccionId: undefined, saldoCentavos: 600 });
  for (let i = 0; i < 3; i++) assert.deepEqual(await s.ledger.registrarReembolso(e), r);
  await fondear(s, 50);
  assert.deepEqual(await s.ledger.registrarReembolso(e), r, 'la repetición devuelve el resultado original');
  assert.equal(await contar(s, "transaccion WHERE tipo='REEMBOLSO'"), 1);
  const asientos = (await s.client.query(`SELECT a.tipo_asiento, c.tipo, a.monto_centavos::int AS m FROM asiento_contable a
    JOIN cuenta_ledger c ON c.id=a.cuenta_ledger_id WHERE a.transaccion_id=$1 ORDER BY a.tipo_asiento`, [r.transaccionId])).rows;
  assert.deepEqual(asientos, [{ tipo_asiento: 'CREDITO', tipo: 'BANCO', m: 400 }, { tipo_asiento: 'DEBITO', tipo: 'ANTICIPO_ALUMNO', m: 400 }]);
  const audit = await uno(s.client, 'SELECT operador_id, referencia_transferencia, motivo FROM reembolso WHERE transaccion_id=$1', [r.transaccionId]);
  assert.deepEqual(audit, { operador_id: s.ops.admin, referencia_transferencia: 'RASTREO29A', motivo: 'SOLICITUD_TUTOR' });
  assert.equal((await s.client.query('UPDATE reembolso SET motivo=$1', ['CORRECCION']).catch((x) => x)).code, '55000', 'auditoría inmutable');
  const recarga = await uno(s.client, "SELECT id FROM transaccion WHERE tipo='RECARGA_CODI' LIMIT 1");
  assert.equal((await s.client.query(`INSERT INTO reembolso(transaccion_id,cooperativa_id,operador_id,referencia_transferencia,motivo)
    VALUES ($1,$2,$3,'OTRA','CORRECCION')`, [recarga.id, s.coop, s.ops.admin]).catch((x) => x)).code, '23514', 'solo REEMBOLSO');
  await partidaYReconstruccion(s);
}));

test('autorización: CAJERO, ADMIN de otra cooperativa, inactivo y ADMIN revocado al reproducir dan 403', () => isolated(async (s) => {
  await fondear(s, 1000);
  for (const operadorId of [s.ops.cajero, s.ops.adminB, s.ops.inactivo, randomUUID()]) {
    await assert.rejects(s.ledger.registrarReembolso(entrada(s, { operadorId })), ErrorNoAutorizado);
  }
  assert.equal(await contar(s, 'intento_operacion'), 0, 'sin permiso no se ata ninguna llave');
  assert.deepEqual(await s.ledger.registrarReembolso(entrada(s, { operadorId: s.ops.adminB, cooperativaId: s.coopB })),
    { ok: false, motivo: 'ALUMNO_DE_OTRA_COOPERATIVA' }, 'ADMIN B no reembolsa desde su cooperativa al alumno de A');
  const e = entrada(s);
  assert.equal((await s.ledger.registrarReembolso(e)).ok, true);
  await s.client.query('UPDATE operador SET activo=false WHERE id=$1', [s.ops.admin]);
  await assert.rejects(s.ledger.registrarReembolso(e), ErrorNoAutorizado);
  assert.equal(await saldo(s), 900);
}));

test('idempotencia: misma llave con otra entrada o misma referencia con otra llave dan 409 sin efecto', () => isolated(async (s) => {
  await fondear(s, 1000);
  const e = entrada(s);
  await s.ledger.registrarReembolso(e);
  await assert.rejects(s.ledger.registrarReembolso({ ...e, montoCentavos: 101 }), ErrorIdempotencia);
  await assert.rejects(s.ledger.registrarReembolso({ ...e, idempotencyKey: randomUUID() }), ErrorIdempotencia);
  await assert.rejects(s.ledger.registrarReembolso({ ...e, idempotencyKey: randomUUID(), referenciaTransferencia: e.referenciaTransferencia.toLowerCase() }), ErrorIdempotencia);
  // Otro cajero ADMIN de la misma cooperativa puede reintentar: operadorId no entra en el hash.
  const otroAdmin = (await uno(s.client, "INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'Otro ficticio','ADMIN') RETURNING id", [s.coop])).id;
  assert.equal((await s.ledger.registrarReembolso({ ...e, operadorId: otroAdmin })).ok, true);
  // Cinco solicitudes simultáneas con la misma llave: un solo efecto.
  const f = entrada(s);
  const res = await Promise.all(Array.from({ length: 5 }, () => s.ledger.registrarReembolso(f)));
  assert.equal(new Set(res.map((x) => x.transaccionId)).size, 1);
  assert.equal(await contar(s, "transaccion WHERE tipo='REEMBOLSO'"), 2);
  assert.equal(await saldo(s), 800);
  await partidaYReconstruccion(s);
}));

test('concurrencia: dos reembolsos que juntos exceden el saldo, pasa uno; 20 de 100 sobre 500, pasan 5', () => isolated(async (s) => {
  await fondear(s, 1000);
  const dos = await Promise.all([600, 600].map((m) => s.ledger.registrarReembolso(entrada(s, { montoCentavos: m }))));
  assert.deepEqual(dos.map((x) => x.ok).sort(), [false, true]);
  assert.equal(dos.find((x) => !x.ok).motivo, 'SALDO_INSUFICIENTE');
  assert.equal(await saldo(s), 400);
  // Dos llaves con la misma referencia a la vez: un reembolso; la otra, 409 tras el 23505 y el reintento.
  const misma = await Promise.allSettled([1, 2].map(() => s.ledger.registrarReembolso(entrada(s, { referenciaTransferencia: 'MISMA29' }))));
  assert.deepEqual(misma.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.ok(misma.find((x) => x.status === 'rejected').reason instanceof ErrorIdempotencia);
  assert.equal(await saldo(s), 300);
  await fondear(s, 200);
  const veinte = await Promise.all(Array.from({ length: 20 }, () => s.ledger.registrarReembolso(entrada(s))));
  assert.equal(veinte.filter((x) => x.ok).length, 5);
  assert.ok(veinte.filter((x) => !x.ok).every((x) => x.motivo === 'SALDO_INSUFICIENTE'));
  assert.equal(await saldo(s), 0);
  assert.deepEqual([await contar(s, "transaccion WHERE tipo='REEMBOLSO'"), await contar(s, 'reembolso')], [7, 7]);
  await partidaYReconstruccion(s);
}));

test('rechazos: sobregiro sin asientos y reevaluable; alumno de otra cooperativa o escuela', () => isolated(async (s) => {
  const e = entrada(s, { montoCentavos: 300 });
  assert.deepEqual(await s.ledger.registrarReembolso(e), { ok: false, motivo: 'SALDO_INSUFICIENTE' }, 'sin anticipo');
  await fondear(s, 200);
  assert.deepEqual(await s.ledger.registrarReembolso(e), { ok: false, motivo: 'SALDO_INSUFICIENTE' });
  assert.deepEqual([await contar(s, "transaccion WHERE tipo='REEMBOLSO'"), await saldo(s)], [0, 200], 'sin asientos');
  await fondear(s, 100);
  assert.deepEqual({ ...(await s.ledger.registrarReembolso(e)), transaccionId: 0 }, { ok: true, transaccionId: 0, saldoCentavos: 0 },
    'la misma llave se reevalúa tras un rechazo');
  assert.deepEqual(await s.ledger.registrarReembolso(entrada(s, { estudianteId: s.alumnoX })), { ok: false, motivo: 'ALUMNO_DE_OTRA_COOPERATIVA' });
  assert.deepEqual(await s.ledger.registrarReembolso(entrada(s, { estudianteId: randomUUID() })), { ok: false, motivo: 'ALUMNO_DE_OTRA_COOPERATIVA' });
  await fondear(s, 500, { alumno: s.alumnoB, coop: s.coopB });
  assert.deepEqual(await s.ledger.registrarReembolso(entrada(s, { estudianteId: s.alumnoB })), { ok: false, motivo: 'ALUMNO_DE_OTRA_COOPERATIVA' });
  assert.equal(await saldo(s, s.alumnoB), 500);
  await partidaYReconstruccion(s);
}));

test('entrada inválida da 400 antes de abrir la transacción', () => isolated(async (s) => {
  await fondear(s, 1_000_000);
  const casos = [['montoCentavos', 0], ['montoCentavos', -1], ['montoCentavos', 1.5], ['montoCentavos', 2 ** 53], ['montoCentavos', '100'],
    ['montoCentavos', 1_000_001], ['referenciaTransferencia', '012345678901234567'], ['referenciaTransferencia', '4111111111111111'],
    ['referenciaTransferencia', 'con espacio'], ['referenciaTransferencia', 'X'.repeat(31)], ['referenciaTransferencia', ''],
    ['motivo', 'OTRO'], ['idempotencyKey', 'k'], ['estudianteId', 'nope'], ['operadorId', null]];
  for (const [campo, valor] of casos) {
    await assert.rejects(s.ledger.registrarReembolso(entrada(s, { [campo]: valor })), (x) => x instanceof ErrorEntrada && x.campo === campo, `${campo}=${valor}`);
  }
  assert.equal((await s.ledger.registrarReembolso(entrada(s, { montoCentavos: 1_000_000 }))).ok, true, 'el tope exacto se admite');
  assert.equal(await contar(s, 'intento_operacion'), 1);
}));

test('reembolsos y acreditarRecarga simultáneos sobre el mismo alumno: sin interbloqueo, saldo = asientos', () => isolated(async (s) => {
  await s.client.query("UPDATE cooperativa SET clabe='000000000000000029', pey_bank_account_id='ba-29', codi_status='ACTIVE' WHERE id=$1", [s.coop]);
  await fondear(s, 500);
  const qrs = (await s.client.query(`INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,expira_en)
    SELECT $1,$2,$3,'CODI_QR',100,'qr29-'||g, now()+interval '10 minutes' FROM generate_series(1,8) g RETURNING id, pey_codi_qr_id AS qr`,
  [s.escuela, s.coop, s.alumno])).rows;
  const pagadoEn = Math.floor(Date.now() / 1000);
  const recargas = crearRecargas(s.pool);
  const res = await Promise.all([...qrs.map((r) => recargas.acreditarRecarga({ origen: 'CODI', recargaId: r.id, evidencia: {
    fuente: 'CONCILIADOR', peyTransactionId: 'tx-' + randomUUID(), bankAccountId: 'ba-29', montoCentavos: 100, pagadoEn, codiQrId: r.qr, webhookId: null } })),
  ...Array.from({ length: 8 }, () => s.ledger.registrarReembolso(entrada(s)))]);
  assert.ok(res.slice(0, 8).every((x) => x.ok), 'las 8 recargas acreditan');
  assert.ok(res.slice(8).every((x) => x.ok || x.motivo === 'SALDO_INSUFICIENTE'));
  assert.equal(await saldo(s), 500 + 800 - 100 * res.slice(8).filter((x) => x.ok).length);
  await partidaYReconstruccion(s);
}));
