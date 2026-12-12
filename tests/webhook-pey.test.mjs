import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { Webhook } from 'standardwebhooks';
import { ErrorEntrada, ErrorReintentable } from '../src/server/ledger/index.ts';
import { crearRecargas } from '../src/server/ledger/recargas.ts';
import { crearWebhookPey, pesosACentavos } from '../src/server/pey/webhook.ts';

// #9: webhook pey contra PostgreSQL real. Secreto generado por prueba; ids de pey y datos ficticios.
const SECRETO = 'whsec_' + randomBytes(24).toString('base64');

async function isolated(fn, antesDeMigracion75) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'webhook_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 12, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      if (file === '20261208_2250_incidencias_pago.sql' && antesDeMigracion75) await antesDeMigracion75(client);
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), alumno = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_9','Escuela 9')", [escuela]);
    await client.query(`INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular,clabe,pey_bank_account_id,codi_status)
      VALUES ($1,$2,'A','PERSON','000000000000000001','ba-ficticia','ACTIVE')`, [coop, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'S9','Alumno Ficticio')", [alumno, escuela]);
    const ledger = crearRecargas(pool);
    const s = { client, pool, escuela, coop, alumno, acreditarRecarga: ledger.acreditarRecarga };
    s.recibir = (req, deps = {}) => crearWebhookPey({ secreto: SECRETO, db: () => pool, acreditarRecarga: s.acreditarRecarga, ...deps })(req);
    await fn(s);
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const contar = async (s, tabla) => Number((await uno(s.client, `SELECT count(*) AS n FROM ${tabla}`)).n);
const saldo = async (s) => Number((await uno(s.client, "SELECT coalesce(sum(saldo_centavos),0) AS s FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO'")).s);
const evento = async (s, id) => uno(s.client, 'SELECT estado, resultado, intentos, procesado_en IS NOT NULL AS cerrado FROM webhook_evento WHERE webhook_id=$1', [id]);

async function recarga(s, { metodo = 'CODI_QR', monto = 100, tx = null, qr = 'qr-' + randomUUID() } = {}) {
  return uno(s.client, `INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,pey_transaction_id,expira_en)
    VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '10 minutes') RETURNING id, pey_codi_qr_id AS qr, pey_transaction_id AS tx`,
  [s.escuela, s.coop, s.alumno, metodo, monto, metodo === 'CODI_QR' ? qr : null, tx]);
}

/** Campos de docs.pey.mx/docs/webhooks/codi/{qr,pn}; metadata sin CLABE. */
function pago(r, extra = {}) {
  const qr = r.qr !== null;
  return { amount: 1, apiKeyId: 'key-ficticia', bankAccountId: 'ba-ficticia', ...(qr ? { codiQrId: r.qr } : {}), concept: 'Recarga',
    datePaid: Math.floor(Date.now() / 1000), metadata: {}, numRef: '1234', transactionId: r.tx ?? 'tx-' + randomUUID(),
    type: qr ? 'codi.qr.payment_received' : 'codi.pn.payment_received', ...extra };
}

function entrega(cuerpo, { id = 'msg_' + randomUUID(), secreto = SECRETO, firma } = {}) {
  const crudo = typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo);
  const ahora = new Date();
  const headers = { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(Math.floor(ahora.getTime() / 1000)) };
  if (firma !== null) headers['webhook-signature'] = firma ?? new Webhook(secreto).sign(id, ahora, crudo);
  return new globalThis.Request('http://localhost/api/webhooks/pey', { method: 'POST', headers, body: crudo });
}
const enviar = async (s, cuerpo, opciones) => {
  const res = await s.recibir(entrega(cuerpo, opciones));
  return { status: res.status, body: await res.json() };
};

test('firma inválida, ausente, de otro secreto o sin secreto configurado (500): sin filas', () => isolated(async (s) => {
  const r = await recarga(s);
  const otro = 'whsec_' + randomBytes(24).toString('base64');
  for (const opciones of [{ firma: null }, { firma: 'v1,AAAA' }, { secreto: otro }]) {
    assert.equal((await enviar(s, pago(r), opciones)).status, 401, JSON.stringify(opciones));
  }
  const alterado = entrega(pago(r));
  const manipulado = new globalThis.Request(alterado.url, { method: 'POST', headers: alterado.headers,
    body: JSON.stringify(pago(r, { amount: 999 })) });
  assert.equal((await s.recibir(manipulado)).status, 401, 'cuerpo cambiado tras firmar');
  // Sin secreto es falla de configuración nuestra: 500 para que pey reintente, y sin filas.
  for (const secreto of [undefined, '']) assert.equal((await s.recibir(entrega(pago(r)), { secreto })).status, 500);
  for (const tabla of ['webhook_evento', 'incidencia_pago', 'transaccion']) assert.equal(await contar(s, tabla), 0, tabla);
}));

test('evento válido acredita; el mismo webhook-id tres veces da una acreditación', () => isolated(async (s) => {
  const r = await recarga(s);
  const cuerpo = pago(r);
  const id = 'msg_' + randomUUID();
  assert.deepEqual(await enviar(s, cuerpo, { id }), { status: 200, body: { resultado: 'ACREDITADO' } });
  for (let i = 0; i < 2; i++) assert.deepEqual(await enviar(s, cuerpo, { id }), { status: 200, body: { resultado: 'ACREDITADO' } });
  assert.deepEqual(await evento(s, id), { estado: 'PROCESADO', resultado: 'ACREDITADO', intentos: 1, cerrado: true });
  assert.equal(await contar(s, 'transaccion'), 1);
  assert.equal(await saldo(s), 100);
  assert.equal((await uno(s.client, 'SELECT status FROM recarga WHERE id=$1', [r.id])).status, 'PAGADA');
}));

test('el mismo pago con otro webhook-id da DUPLICADO sin otro efecto', () => isolated(async (s) => {
  const r = await recarga(s);
  const cuerpo = pago(r);
  assert.equal((await enviar(s, cuerpo)).body.resultado, 'ACREDITADO');
  const id = 'msg_' + randomUUID();
  assert.deepEqual(await enviar(s, cuerpo, { id }), { status: 200, body: { resultado: 'DUPLICADO' } });
  assert.equal((await evento(s, id)).resultado, 'DUPLICADO');
  assert.equal(await contar(s, 'transaccion'), 1);
  assert.equal(await saldo(s), 100);
}));

test('pago sin recarga da SIN_RECARGA con incidencia; monto distinto da INCIDENCIA', () => isolated(async (s) => {
  const fantasma = { qr: 'qr-inexistente', tx: null };
  assert.equal((await enviar(s, pago(fantasma))).body.resultado, 'SIN_RECARGA');
  assert.deepEqual(await uno(s.client, 'SELECT motivo, recarga_id FROM incidencia_pago'), { motivo: 'RECARGA_NO_ENCONTRADA', recarga_id: null });
  const r = await recarga(s);
  const cuerpo = pago(r, { amount: 1.01 });
  assert.equal((await enviar(s, cuerpo)).body.resultado, 'INCIDENCIA');
  assert.equal((await uno(s.client, 'SELECT motivo FROM incidencia_pago WHERE pey_transaction_id=$1', [cuerpo.transactionId])).motivo, 'MONTO_DISTINTO');
  const sinQr = pago(r);
  delete sinQr.codiQrId;
  assert.equal((await enviar(s, sinQr)).body.resultado, 'SIN_RECARGA', 'QR sin codiQrId no se ignora');
  assert.equal(await contar(s, 'transaccion'), 0);
}));

test('amount en pesos a centavos con aritmética entera; 0.001 se rechaza', () => isolated(async (s) => {
  assert.deepEqual([0.01, 10.5, 1234.56, 1, 0.1, 19.99].map(pesosACentavos), [1, 1050, 123456, 100, 10, 1999]);
  for (const malo of [0.001, 1.005, -1, 1e21, Number.NaN, Infinity, '10', null, undefined]) {
    assert.throws(() => pesosACentavos(malo), (e) => e instanceof ErrorEntrada && e.campo === 'amount', String(malo));
  }
  for (const [amount, monto] of [[0.01, 1], [10.5, 1050], [1234.56, 123456]]) {
    const r = await recarga(s, { monto });
    assert.equal((await enviar(s, pago(r, { amount }))).body.resultado, 'ACREDITADO', String(amount));
  }
  const r = await recarga(s, { monto: 1050 });
  assert.equal((await enviar(s, JSON.stringify(pago(r)).replace('"amount":1', '"amount":10.50'))).body.resultado, 'ACREDITADO',
    'el texto 10.50 del cuerpo crudo');
  const id = 'msg_' + randomUUID();
  // Pago real con monto imposible de acreditar: se corta el reenvío, pero queda visible como INCIDENCIA.
  assert.deepEqual(await enviar(s, pago(await recarga(s, { monto: 1 }), { amount: 0.001 }), { id }), { status: 200, body: { resultado: 'INCIDENCIA' } });
  assert.deepEqual(await evento(s, id), { estado: 'PROCESADO', resultado: 'INCIDENCIA', intentos: 1, cerrado: true });
  assert.equal(await saldo(s), 1 + 1050 + 123456 + 1050);
}));

test('push correlaciona por transactionId; tipo desconocido se ignora', () => isolated(async (s) => {
  const r = await recarga(s, { metodo: 'CODI_PN', tx: 'tx-push-' + randomUUID() });
  assert.equal((await enviar(s, pago(r))).body.resultado, 'ACREDITADO');
  assert.equal((await enviar(s, pago({ qr: null, tx: 'tx-push-otro' }))).body.resultado, 'SIN_RECARGA');
  const id = 'msg_' + randomUUID();
  assert.deepEqual(await enviar(s, { type: 'bank_account.updated', id: 'ba-ficticia', codiStatus: 'ACTIVE' }, { id }),
    { status: 200, body: { resultado: 'IGNORADO' } });
  assert.deepEqual(await enviar(s, [1, 2]), { status: 200, body: { resultado: 'IGNORADO' } });
  assert.equal((await evento(s, id)).estado, 'PROCESADO');
  assert.equal(await contar(s, 'incidencia_pago'), 1);
  assert.equal(await saldo(s), 100);
}));

test('10 entregas simultáneas del mismo evento: un efecto y una fila', () => isolated(async (s) => {
  const r = await recarga(s);
  const cuerpo = pago(r);
  const id = 'msg_' + randomUUID();
  const res = await Promise.all(Array.from({ length: 10 }, () => enviar(s, cuerpo, { id })));
  assert.ok(res.every((x) => x.status === 200), JSON.stringify(res));
  assert.equal(await contar(s, 'webhook_evento'), 1);
  assert.equal(await contar(s, 'transaccion'), 1);
  assert.equal(await saldo(s), 100);
  const fila = await evento(s, id);
  assert.equal(fila.estado, 'PROCESADO');
  assert.ok(['ACREDITADO', 'DUPLICADO'].includes(fila.resultado), fila.resultado);
}));

test('error del ledger deja el evento PENDIENTE con 503/500; el reenvío lo procesa', () => isolated(async (s) => {
  const r = await recarga(s);
  const cuerpo = pago(r);
  const id = 'msg_' + randomUUID();
  const falla = async () => { throw new ErrorReintentable(); };
  const res = await s.recibir(entrega(cuerpo, { id }), { acreditarRecarga: falla });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '1');
  const { ErrorInterno } = await import('../src/server/ledger/index.ts');
  const interno = await s.recibir(entrega(cuerpo, { id }), { acreditarRecarga: async () => { throw new ErrorInterno(); } });
  assert.deepEqual([interno.status, await interno.json()], [500, { error: 'INTERNO' }]);
  assert.deepEqual(await evento(s, id), { estado: 'PENDIENTE', resultado: null, intentos: 2, cerrado: false });
  assert.equal((await enviar(s, cuerpo, { id })).body.resultado, 'ACREDITADO');
  assert.deepEqual(await evento(s, id), { estado: 'PROCESADO', resultado: 'ACREDITADO', intentos: 3, cerrado: true });
  assert.equal(await saldo(s), 100);
}));

test('la CLABE del pagador se guarda enmascarada', () => isolated(async (s) => {
  const id = 'msg_' + randomUUID();
  const r = await recarga(s, { monto: 100 });
  assert.equal((await enviar(s, pago(r, { metadata: { clabe: '000000000000001234', numRef: '9' } }), { id })).body.resultado, 'ACREDITADO');
  const m = (await uno(s.client, 'SELECT payload->\'metadata\' AS m FROM webhook_evento WHERE webhook_id=$1', [id])).m;
  assert.deepEqual(m, { clabe: '…1234', numRef: '9' });
}));

test('revisión de Codex: literal de amount con más precisión, NUL, CLABE en cualquier nivel y cuerpo no JSON', () => isolated(async (s) => {
  // JSON.parse redondea 1.00000000000000001 a 1: se valida el literal crudo y va a INCIDENCIA, no se acredita $1.00.
  const r = await recarga(s, { monto: 100 });
  const crudo = JSON.stringify(pago(r, { amount: 1 })).replace('"amount":1', '"amount":1.00000000000000001');
  assert.equal((await enviar(s, crudo)).body.resultado, 'INCIDENCIA');
  assert.equal(await saldo(s), 0);
  // \u0000 dentro del payload: se guarda (como U+FFFD) y se acredita, sin 503 eterno.
  const id = 'msg_' + randomUUID();
  const r2 = await recarga(s, { monto: 100 });
  assert.equal((await enviar(s, pago(r2, { description: 'a\u0000b' }), { id })).body.resultado, 'ACREDITADO');
  assert.equal((await uno(s.client, 'SELECT payload->>\'description\' AS d FROM webhook_evento WHERE webhook_id=$1', [id])).d, 'a\ufffdb');
  // CLABE fuera de metadata-objeto: también enmascarada.
  const id2 = 'msg_' + randomUUID();
  await enviar(s, { type: 'otro.evento', metadata: [{ clabe: '000000000000005678' }], cuentaClabe: '000000000000009999' }, { id: id2 });
  const g = (await uno(s.client, 'SELECT payload::text AS t FROM webhook_evento WHERE webhook_id=$1', [id2])).t;
  assert.ok(!g.includes('000000000000005678') && !g.includes('000000000000009999'), g);
  assert.ok(g.includes('…5678') && g.includes('…9999'), g);
  // Cuerpo firmado que no es JSON: 500 para que pey reenvíe.
  assert.equal((await s.recibir(entrega('no-es-json'))).status, 500);
}));

test('los pagos firmados malformados quedan en la bandeja, deduplicados por pago o evento', () => isolated(async (s) => {
  const r = await recarga(s);
  for (const campos of [{ amount: 0.001 }, { amount: 10_000.01 }, { bankAccountId: null }, { transactionId: null }]) {
    const cuerpo = pago(r, campos);
    const id = 'msg_' + randomUUID();
    const reenvios = await Promise.all(Array.from({ length: 3 }, () => enviar(s, cuerpo, { id })));
    assert.ok(reenvios.every((x) => x.status === 200 && x.body.resultado === 'INCIDENCIA'));
    if (cuerpo.transactionId) assert.equal((await enviar(s, cuerpo)).body.resultado, 'INCIDENCIA');
    assert.deepEqual(await uno(s.client, 'SELECT motivo, pey_transaction_id FROM incidencia_pago_pendiente WHERE webhook_id=$1', [id]),
      { motivo: 'REVISION_MANUAL', pey_transaction_id: cuerpo.transactionId });
  }
  assert.equal(await contar(s, 'incidencia_pago_pendiente'), 4);
  assert.equal(await contar(s, 'transaccion'), 0);
}));

test('webhook y conciliación concurrentes retiran la incidencia una sola vez al acreditar', () => isolated(async (s) => {
  const r = await recarga(s);
  const cuerpo = pago(r);
  const sinRecarga = { ...cuerpo, codiQrId: 'qr-aun-desconocido' };
  assert.equal((await enviar(s, sinRecarga)).body.resultado, 'SIN_RECARGA');
  assert.equal(await contar(s, 'incidencia_pago_pendiente'), 1);

  const conciliacion = () => s.acreditarRecarga({ origen: 'CODI', recargaId: r.id, evidencia: {
    fuente: 'CONCILIADOR', webhookId: null, peyTransactionId: cuerpo.transactionId, bankAccountId: cuerpo.bankAccountId,
    montoCentavos: 100, pagadoEn: cuerpo.datePaid, codiQrId: r.qr,
  } });
  const [primera, segunda, reenvio] = await Promise.all([conciliacion(), conciliacion(), enviar(s, sinRecarga)]);
  assert.ok(primera.ok && segunda.ok);
  assert.equal(primera.transaccionId, segunda.transaccionId);
  assert.equal(reenvio.status, 200);
  assert.equal(await contar(s, 'incidencia_pago'), 1);
  assert.equal(await contar(s, 'incidencia_pago_pendiente'), 0);
  assert.equal(await contar(s, 'transaccion'), 1);
  assert.equal(await contar(s, 'asiento_contable'), 2);
  assert.equal(await saldo(s), 100);
}));

test('la migración recupera incidencias procesadas antes del despliegue', () => isolated(async (s) => {
  assert.deepEqual(await uno(s.client, 'SELECT webhook_id, pey_transaction_id, motivo FROM incidencia_pago_pendiente'),
    { webhook_id: 'msg-historico', pey_transaction_id: null, motivo: 'REVISION_MANUAL' });
}, async (client) => {
  await client.query(`INSERT INTO webhook_evento(webhook_id,tipo,payload,estado,resultado,procesado_en)
    VALUES ('msg-historico','codi.qr.payment_received','{}','PROCESADO','INCIDENCIA',now())`);
}));

const conciliar = (s, r, peyTransactionId, montoCentavos = 100) => s.acreditarRecarga({ origen: 'CODI', recargaId: r.id, evidencia: {
  fuente: 'CONCILIADOR', webhookId: null, peyTransactionId, bankAccountId: 'ba-ficticia', montoCentavos,
  pagadoEn: Math.floor(Date.now() / 1000), codiQrId: r.qr } });

test('un evento nuevo recibido después de acreditar conserva evidencia fuera de la bandeja', () => isolated(async (s) => {
  const r = await recarga(s);
  const tx = 'tx-' + randomUUID();
  assert.equal((await conciliar(s, r, tx)).ok, true);
  const id = 'msg_' + randomUUID();
  assert.equal((await enviar(s, pago(r, { transactionId: tx, amount: 0.001 }), { id })).body.resultado, 'INCIDENCIA');
  assert.deepEqual(await uno(s.client, 'SELECT webhook_id, pey_transaction_id FROM incidencia_pago WHERE webhook_id=$1', [id]),
    { webhook_id: id, pey_transaction_id: tx });
  assert.equal(await contar(s, 'incidencia_pago_pendiente'), 0);
  assert.equal(await contar(s, 'acreditacion_recarga'), 1);
  assert.equal(await saldo(s), 100);
}));

test('pago sin transactionId sigue en la bandeja y se marca cuando su recarga se acredita', () => isolated(async (s) => {
  const r = await recarga(s);
  const malformado = pago(r, { transactionId: null });
  const id = 'msg_' + randomUUID();
  assert.equal((await enviar(s, malformado, { id })).body.resultado, 'INCIDENCIA');
  const marca = async () => (await uno(s.client,
    'SELECT recarga_ya_acreditada AS v FROM incidencia_pago_pendiente WHERE webhook_id=$1', [id])).v;
  assert.equal(await marca(), false);

  const tx = 'tx-' + randomUUID();
  const res = await Promise.all([...Array.from({ length: 3 }, () => conciliar(s, r, tx)),
    ...Array.from({ length: 3 }, () => enviar(s, malformado, { id }))]);
  assert.equal(new Set(res.slice(0, 3).map((x) => x.ok && x.transaccionId)).size, 1);
  assert.ok(res.slice(3).every((x) => x.status === 200 && x.body.resultado === 'INCIDENCIA'));
  assert.equal(await contar(s, 'incidencia_pago'), 1);
  assert.equal(await marca(), true, 'visible pero marcada: puede ser otro pago');
  assert.equal(await contar(s, 'transaccion'), 1);
  assert.equal(await saldo(s), 100);
}));

test('recarga_ya_acreditada es NULL cuando no se puede determinar la recarga', () => isolated(async (s) => {
  const r = await recarga(s, { qr: '7' });
  const casos = [{ transactionId: null, codiQrId: null }, { transactionId: null, codiQrId: 'qr-desconocido' }, { transactionId: null, codiQrId: 7 }];
  for (const campos of casos) {
    const id = 'msg_' + randomUUID();
    assert.equal((await enviar(s, pago(r, campos), { id })).body.resultado, 'INCIDENCIA');
    assert.equal((await uno(s.client, 'SELECT recarga_ya_acreditada AS v FROM incidencia_pago_pendiente WHERE webhook_id=$1', [id])).v, null);
  }
  await conciliar(s, r, 'tx-' + randomUUID());
  assert.equal(await contar(s, 'incidencia_pago_pendiente WHERE recarga_ya_acreditada IS NULL'), 3, 'acreditar no los convierte en true');
}));

test('un evento malformado no bloquea la incidencia del ledger con la causa real, en ningún orden', () => isolated(async (s) => {
  // Primero el evento malformado y luego el conciliador con un monto distinto.
  const r = await recarga(s);
  const malformado = pago(r, { amount: 0.001 });
  const id = 'msg_' + randomUUID();
  await Promise.all(Array.from({ length: 3 }, () => enviar(s, malformado, { id })));
  const conciliaciones = await Promise.all([...Array.from({ length: 3 }, () => conciliar(s, r, malformado.transactionId, 200)),
    enviar(s, malformado, { id }), enviar(s, malformado)]);
  assert.ok(conciliaciones.slice(0, 3).every((x) => !x.ok && x.motivo === 'MONTO_DISTINTO'));
  assert.equal(await contar(s, 'incidencia_pago'), 2, 'evidencia del evento y del ledger, inmutables');
  assert.deepEqual(await uno(s.client, `SELECT motivo, recarga_id, monto_centavos::int AS monto, pagado_en IS NOT NULL AS fecha,
    webhook_id FROM incidencia_pago_pendiente`), { motivo: 'MONTO_DISTINTO', recarga_id: r.id, monto: 200, fecha: true, webhook_id: null });

  // Orden inverso: el ledger ya registró el pago y el trigger no agrega otra fila.
  const r2 = await recarga(s);
  const otro = pago(r2, { amount: 0.001 });
  await Promise.all(Array.from({ length: 3 }, () => conciliar(s, r2, otro.transactionId, 200)));
  const id2 = 'msg_' + randomUUID();
  await Promise.all(Array.from({ length: 3 }, () => enviar(s, otro, { id: id2 })));
  assert.equal(Number((await uno(s.client, 'SELECT count(*) AS n FROM incidencia_pago WHERE pey_transaction_id=$1',
    [otro.transactionId])).n), 1);
  assert.equal(await contar(s, 'incidencia_pago_pendiente'), 2);
  assert.equal(await contar(s, 'transaccion'), 0);
}));

test('con los grants de roles.sql, la app cierra en INCIDENCIA y el trigger registra una sola fila', () => isolated(async (s) => {
  const roles = await readFile(new URL('../infrastructure/postgres/roles.sql', import.meta.url), 'utf8');
  const grants = Object.fromEntries([...roles.matchAll(/\('(\w+)', '([^']+)'\)/g)].map((m) => [m[1], m[2]]));
  const schema = (await uno(s.client, 'SELECT current_schema() AS s')).s;
  const rol = 'app_' + randomUUID().replaceAll('-', '');
  await s.client.query(`CREATE ROLE ${rol} NOLOGIN NOINHERIT; GRANT USAGE ON SCHEMA ${schema} TO ${rol}`);
  try {
    for (const tabla of ['webhook_evento', 'incidencia_pago']) {
      await s.client.query(`GRANT ${grants[tabla]} ON ${schema}.${tabla} TO ${rol}`);
    }
    await s.client.query(`INSERT INTO webhook_evento(webhook_id,tipo,payload) VALUES ('msg-rol','codi.qr.payment_received','{}')`);
    const comoApp = async (sql) => {
      const c = await s.pool.connect();
      try {
        await c.query(`SET ROLE ${rol}`);
        return await c.query(sql).then(() => 'ok', (e) => e.code);
      } finally {
        await c.query('RESET ROLE');
        c.release();
      }
    };
    const cerrar = `UPDATE webhook_evento SET estado='PROCESADO', resultado='INCIDENCIA', intentos=intentos+1, procesado_en=now()
      WHERE webhook_id='msg-rol' AND estado='PENDIENTE'`;
    assert.deepEqual(await Promise.all(Array.from({ length: 3 }, () => comoApp(cerrar))), ['ok', 'ok', 'ok']);
    assert.equal(await comoApp("INSERT INTO incidencia_pago(webhook_id,fuente,motivo) VALUES ('msg-rol','WEBHOOK','REVISION_MANUAL')"), '42501');
    assert.equal(await comoApp('SELECT registrar_incidencia_webhook(e) FROM webhook_evento e'), '42501');
    assert.deepEqual(await uno(s.client, 'SELECT webhook_id, pey_transaction_id, motivo FROM incidencia_pago'),
      { webhook_id: 'msg-rol', pey_transaction_id: null, motivo: 'REVISION_MANUAL' });
    assert.equal(await contar(s, 'incidencia_pago'), 1);
  } finally {
    await s.client.query(`DROP OWNED BY ${rol}; DROP ROLE ${rol}`);
  }
}));
