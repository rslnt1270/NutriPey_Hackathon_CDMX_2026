import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { ErrorEntrada } from '../src/server/ledger/index.ts';
import { crearRecargas } from '../src/server/ledger/recargas.ts';

// #7: acreditarRecarga CODI contra PostgreSQL real. Datos e ids de pey ficticios; sin llamadas a pey.
async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'acreditar_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 12, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), otra = randomUUID(), alumno = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_7','Escuela 7')", [escuela]);
    await client.query(`INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular,clabe,pey_bank_account_id,codi_status) VALUES
      ($1,$3,'A','PERSON','000000000000000001','ba-A','ACTIVE'), ($2,$3,'B','PERSON','000000000000000002','ba-B','ACTIVE')`, [coop, otra, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'S7','Alumno Ficticio')", [alumno, escuela]);
    await fn({ client, pool, ledger: crearRecargas(pool), escuela, coop, alumno });
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
// expira_en en segundo exacto para probar "pago exactamente en expira_en".
async function recarga(s, { metodo = 'CODI_QR', monto = 100, qr = 'qr-' + randomUUID(), tx = null, minutos = 10 } = {}) {
  return uno(s.client, `INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,pey_transaction_id,expira_en)
    VALUES ($1,$2,$3,$4,$5,$6,$7, date_trunc('second', now()) + make_interval(mins => $8))
    RETURNING id, pey_codi_qr_id AS qr, extract(epoch from expira_en)::bigint::int AS expira`,
  [s.escuela, s.coop, s.alumno, metodo, monto, metodo === 'CODI_QR' ? qr : null, tx, minutos]);
}
const evidencia = (r, extra = {}) => ({ fuente: 'WEBHOOK', peyTransactionId: 'tx-' + randomUUID(), bankAccountId: 'ba-A',
  montoCentavos: 100, pagadoEn: r.expira - 60, codiQrId: r.qr, webhookId: 'msg-' + randomUUID(), ...extra });
const codi = (s, r, ev) => s.ledger.acreditarRecarga({ origen: 'CODI', recargaId: r.id, evidencia: ev });
const saldo = async (s) => Number((await uno(s.client, "SELECT coalesce(sum(saldo_centavos),0) AS s FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO'")).s);
const contar = async (s, tabla) => Number((await uno(s.client, `SELECT count(*) AS n FROM ${tabla}`)).n);
const estado = async (s, r) => (await uno(s.client, 'SELECT status FROM recarga WHERE id=$1', [r.id])).status;

async function partidaYReconstruccion(s) {
  assert.equal(Number((await uno(s.client, `SELECT count(*) AS n FROM (SELECT transaccion_id FROM asiento_contable GROUP BY transaccion_id
    HAVING sum(CASE WHEN tipo_asiento='DEBITO' THEN monto_centavos ELSE -monto_centavos END) <> 0) x`)).n), 0, 'partida doble');
  assert.equal(Number((await uno(s.client, `SELECT count(*) AS n FROM cuenta_ledger c WHERE saldo_centavos <> (SELECT coalesce(sum(
    CASE WHEN (c.tipo IN ('BANCO','CAJA_EFECTIVO')) = (a.tipo_asiento='DEBITO') THEN monto_centavos ELSE -monto_centavos END),0)
    FROM asiento_contable a WHERE a.cuenta_ledger_id=c.id)`)).n), 0, 'saldo materializado = asientos');
}

test('QR válido acredita: BANCO debe, ANTICIPO haber, PAGADA con datePaid; tres reintentos dan un efecto', () => isolated(async (s) => {
  const r = await recarga(s);
  const ev = evidencia(r);
  const primero = await codi(s, r, ev);
  assert.deepEqual({ ...primero, transaccionId: undefined }, { ok: true, transaccionId: undefined, saldoCentavos: 100, yaAcreditada: false });
  for (const fuente of ['WEBHOOK', 'CONCILIADOR', 'WEBHOOK']) {
    const otra = await codi(s, r, { ...ev, fuente, webhookId: fuente === 'WEBHOOK' ? ev.webhookId : null });
    assert.deepEqual(otra, { ok: true, transaccionId: primero.transaccionId, saldoCentavos: 100, yaAcreditada: true });
  }
  assert.equal(await contar(s, 'transaccion'), 1);
  assert.equal(await saldo(s), 100);
  const fila = await uno(s.client, 'SELECT status, extract(epoch from pagada_en)::int AS pagada FROM recarga WHERE id=$1', [r.id]);
  assert.deepEqual(fila, { status: 'PAGADA', pagada: ev.pagadoEn });
  await partidaYReconstruccion(s);
}));

test('webhook y conciliador en 10 conexiones simultáneas: una sola acreditación', () => isolated(async (s) => {
  const r = await recarga(s);
  const ev = evidencia(r);
  const res = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    codi(s, r, i % 2 ? { ...ev, fuente: 'CONCILIADOR', webhookId: null } : ev)));
  assert.equal(res.filter((x) => x.ok && !x.yaAcreditada).length, 1);
  assert.equal(res.filter((x) => x.ok && x.yaAcreditada).length, 9);
  assert.equal(new Set(res.map((x) => x.transaccionId)).size, 1);
  assert.equal(await saldo(s), 100);
  await partidaYReconstruccion(s);
}));

test('A6: P1 acredita; P2, P2 repetido y P3 dan PAGO_ADICIONAL sin otro anticipo; P1 reproduce su resultado', () => isolated(async (s) => {
  const r = await recarga(s);
  const p1 = evidencia(r);
  const ok = await codi(s, r, p1);
  const p2 = evidencia(r);
  assert.deepEqual(await codi(s, r, p2), { ok: false, motivo: 'PAGO_ADICIONAL' });
  assert.deepEqual(await codi(s, r, p2), { ok: false, motivo: 'PAGO_ADICIONAL' });
  assert.deepEqual(await codi(s, r, evidencia(r)), { ok: false, motivo: 'PAGO_ADICIONAL' });
  assert.equal((await codi(s, r, p1)).transaccionId, ok.transaccionId);
  assert.equal(await estado(s, r), 'PAGADA', 'un pago adicional no pasa PAGADA a REVISION');
  assert.equal(await contar(s, 'incidencia_pago'), 2, 'deduplicada por pago');
  assert.equal(await saldo(s), 100);
}));

test('A6 en carrera: dos pagos distintos al mismo QR acreditan como máximo uno', () => isolated(async (s) => {
  const r = await recarga(s);
  const res = await Promise.all([codi(s, r, evidencia(r)), codi(s, r, evidencia(r))]);
  assert.equal(res.filter((x) => x.ok).length, 1);
  assert.deepEqual(res.find((x) => !x.ok), { ok: false, motivo: 'PAGO_ADICIONAL' });
  assert.equal(await saldo(s), 100);
}));

test('evidencia que no corresponde: sin asientos, incidencia y recarga a REVISION', () => isolated(async (s) => {
  for (const [motivo, cambio] of [['CUENTA_DISTINTA', { bankAccountId: 'ba-B' }], ['NO_CORRELACIONA', { codiQrId: 'qr-ajeno' }],
    ['NO_CORRELACIONA', { codiQrId: null }], ['MONTO_DISTINTO', { montoCentavos: 101 }]]) {
    const r = await recarga(s);
    assert.deepEqual(await codi(s, r, evidencia(r, cambio)), { ok: false, motivo }, motivo);
    assert.equal(await estado(s, r), 'REVISION');
    assert.deepEqual(await codi(s, r, evidencia(r)), { ok: false, motivo: 'REVISION_MANUAL' },
      'una recarga en REVISION no se acredita sola, ni con evidencia válida');
  }
  assert.equal(await contar(s, 'transaccion'), 0);
  assert.equal(await saldo(s), 0);
}));

test('push: correlaciona por transactionId de la recarga', () => isolated(async (s) => {
  const r = await recarga(s, { metodo: 'CODI_PN', tx: 'tx-push-1' });
  assert.deepEqual(await codi(s, r, evidencia(r, { peyTransactionId: 'tx-push-2', codiQrId: null })), { ok: false, motivo: 'NO_CORRELACIONA' });
  const r2 = await recarga(s, { metodo: 'CODI_PN', tx: 'tx-push-3' });
  assert.equal((await codi(s, r2, evidencia(r2, { peyTransactionId: 'tx-push-3', codiQrId: null }))).ok, true);
}));

test('un pago ya vinculado a otra recarga no acredita una segunda, ni en carrera', () => isolated(async (s) => {
  const a = await recarga(s), b = await recarga(s, { qr: a.qr + '-b' });
  const ev = evidencia(a);
  const res = await Promise.all([codi(s, a, ev), codi(s, b, { ...ev, codiQrId: b.qr })]);
  assert.equal(res.filter((x) => x.ok).length, 1);
  assert.deepEqual(res.find((x) => !x.ok), { ok: false, motivo: 'NO_CORRELACIONA' });
  assert.equal(await saldo(s), 100);
}));

test('C2: vigencia por datePaid en segundos; EXPIRADA se recupera; tarde, ausente o en ms va a revisión', () => isolated(async (s) => {
  const exacta = await recarga(s);
  assert.equal((await codi(s, exacta, evidencia(exacta, { pagadoEn: exacta.expira }))).ok, true, 'pago exactamente en expira_en');
  const vencida = await recarga(s);
  await s.client.query("UPDATE recarga SET status='EXPIRADA' WHERE id=$1", [vencida.id]);
  assert.equal((await codi(s, vencida, evidencia(vencida))).ok, true, 'el cron ganó pero el pago fue a tiempo');
  for (const pagadoEn of [null, undefined, -1, 1.5, '1700000000', 253402300800, Number.MAX_SAFE_INTEGER, 1e13]) {
    const r = await recarga(s);
    assert.deepEqual(await codi(s, r, evidencia(r, { pagadoEn })), { ok: false, motivo: 'REVISION_MANUAL' }, String(pagadoEn));
  }
  const tarde = await recarga(s);
  assert.deepEqual(await codi(s, tarde, evidencia(tarde, { pagadoEn: tarde.expira + 1 })), { ok: false, motivo: 'REVISION_MANUAL' });
  const ms = await recarga(s);
  assert.deepEqual(await codi(s, ms, evidencia(ms, { pagadoEn: (ms.expira - 60) * 1000 })), { ok: false, motivo: 'REVISION_MANUAL' });
  assert.equal(await saldo(s), 200);
  assert.equal(Number((await uno(s.client, "SELECT count(*) AS n FROM incidencia_pago WHERE motivo='REVISION_MANUAL'")).n), 10,
    'cada fecha inválida o fuera de rango deja incidencia, no un 503 eterno');
}));

test('dos escritores concurrentes de una incidencia preservan una sola evidencia', () => isolated(async (s) => {
  const r = await recarga(s);
  const ev = evidencia(r, { montoCentavos: 200 });
  const resultados = await Promise.all([
    codi(s, r, ev), codi(s, r, { ...ev, fuente: 'CONCILIADOR', webhookId: null }),
  ]);
  for (const resultado of resultados) assert.deepEqual(resultado, { ok: false, motivo: 'MONTO_DISTINTO' });
  assert.equal(await contar(s, 'incidencia_pago'), 1);
  assert.equal(await contar(s, 'transaccion'), 0);
}));

test('recarga inexistente: solo incidencia sin recarga', () => isolated(async (s) => {
  const fantasma = { id: randomUUID(), qr: 'qr-x', expira: Math.floor(Date.now() / 1000) + 600 };
  assert.deepEqual(await codi(s, fantasma, evidencia(fantasma)), { ok: false, motivo: 'RECARGA_NO_ENCONTRADA' });
  assert.equal((await uno(s.client, 'SELECT recarga_id FROM incidencia_pago')).recarga_id, null);
}));

test('entrada inválida da ErrorEntrada antes de abrir la transacción', () => isolated(async (s) => {
  const r = await recarga(s);
  for (const [campo, cambio] of [['montoCentavos', { montoCentavos: 1.5 }], ['montoCentavos', { montoCentavos: '100' }],
    ['montoCentavos', { montoCentavos: -1 }], ['montoCentavos', { montoCentavos: 2 ** 53 }], ['fuente', { fuente: 'OTRA' }],
    ['webhookId', { fuente: 'CONCILIADOR' }], ['webhookId', { webhookId: null }], ['peyTransactionId', { peyTransactionId: '' }],
    ['bankAccountId', { bankAccountId: 7 }]]) {
    await assert.rejects(codi(s, r, evidencia(r, cambio)), (e) => e instanceof ErrorEntrada && e.campo === campo, JSON.stringify(cambio));
  }
  await assert.rejects(s.ledger.acreditarRecarga({ origen: 'CODI', recargaId: 'x', evidencia: evidencia(r) }), ErrorEntrada);
  await assert.rejects(s.ledger.acreditarRecarga({ origen: 'EFECTIVO', recargaId: r.id }), ErrorEntrada);
  assert.equal(await contar(s, 'incidencia_pago'), 0);
  assert.equal(await estado(s, r), 'PENDIENTE');
}));

test('enTransaccion: reintenta solo rollback confirmado; lo permanente es ErrorInterno sin reintentos', () => isolated(async (s) => {
  const { enTransaccion } = await import('../src/server/ledger/db.ts');
  const { ErrorInterno, ErrorReintentable } = await import('../src/server/ledger/index.ts');
  let n = 0;
  assert.equal(await enTransaccion(s.pool, async () => {
    n += 1;
    if (n < 3) throw Object.assign(new Error('deadlock'), { code: '40P01' });
    return 'ok';
  }), 'ok');
  assert.equal(n, 3, 'dos interbloqueos y éxito al tercer intento');
  n = 0;
  await assert.rejects(enTransaccion(s.pool, async () => { n += 1; throw Object.assign(new Error('x'), { code: '40001' }); }), ErrorReintentable);
  assert.equal(n, 3, 'tras 3 serializaciones fallidas: 503, el llamador repite con la misma llave');
  for (const fn of [async (c) => c.query('SELEC 1'), async () => { throw new TypeError('bug'); },
    async (c) => c.query('SELECT * FROM tabla_que_no_existe')]) {
    n = 0;
    await assert.rejects(enTransaccion(s.pool, async (c) => { n += 1; return fn(c); }), ErrorInterno);
    assert.equal(n, 1, 'un error permanente no se reintenta');
  }
  await assert.rejects(enTransaccion(s.pool, async () => { throw Object.assign(new Error('caída'), { code: '57P01' }); }), ErrorReintentable);
}));
