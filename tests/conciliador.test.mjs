/* global console, Response */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { Webhook } from 'standardwebhooks';
import { ErrorReintentable } from '../src/server/ledger/index.ts';
import { crearRecargas } from '../src/server/ledger/recargas.ts';
import { crearClientePey } from '../src/server/pey/cliente.ts';
import { conciliarCooperativas, conciliarCuenta, crearCronConciliacion } from '../src/server/pey/conciliador.ts';
import { crearWebhookPey } from '../src/server/pey/webhook.ts';

// #16: conciliador contra PostgreSQL real; fetch de pey simulado (nunca se llama a la API real).
const BANK = 'ba-ficticia';
const SECRETO_WH = 'whsec_' + randomBytes(24).toString('base64');

async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'conciliador_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 12, options: `-c search_path=${schema},pg_catalog` });
  const [warn, error, avisos] = [console.warn, console.error, []];
  console.warn = console.error = (...a) => avisos.push(JSON.stringify(a));
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), alumno = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_16','Escuela 16')", [escuela]);
    await client.query(`INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular,clabe,pey_bank_account_id,codi_status)
      VALUES ($1,$2,'A','PERSON','000000000000000001',$3,'ACTIVE')`, [coop, escuela, BANK]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'S16','Alumno Ficticio')", [alumno, escuela]);
    const { acreditarRecarga } = crearRecargas(pool);
    await fn({ client, pool, escuela, coop, alumno, acreditarRecarga, avisos });
  } finally {
    [console.warn, console.error] = [warn, error];
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const contar = async (s, tabla) => Number((await uno(s.client, `SELECT count(*) AS n FROM ${tabla}`)).n);
const saldo = async (s) => Number((await uno(s.client, "SELECT coalesce(sum(saldo_centavos),0) AS s FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO'")).s);

async function recarga(s, { monto = 100 } = {}) {
  return uno(s.client, `INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,expira_en)
    VALUES ($1,$2,$3,'CODI_QR',$4,$5, now() + interval '10 minutes') RETURNING id, pey_codi_qr_id AS qr`,
  [s.escuela, s.coop, s.alumno, monto, 'qr-' + randomUUID()]);
}
const estado = async (s, r) => (await uno(s.client, 'SELECT status FROM recarga WHERE id=$1', [r.id])).status;

/** Pago como lo devuelve GET /transaction/bank-account/{id} (OpenAPI 2026-10-20). metadata con CLABE ficticia. */
const pagoPey = (r, extra = {}) => ({ id: 'tx-' + randomUUID(), status: 'PAID', amount: 1, amountBreakdown: { base: 1 }, currency: 'MXN',
  paymentMethod: 'CODI', payableType: 'API_CODI_QR', payableId: r.qr, dateCreated: Math.floor(Date.now() / 1000) - 5,
  datePaid: Math.floor(Date.now() / 1000), metadata: { clabe: '999999999999999999' }, ...extra });

/** fetch simulado: cada llamada toma la siguiente respuesta; `paginas` puede ser cuerpo crudo. */
function peyFalso(paginas) {
  const urls = [];
  const fetch = async (url, init) => {
    assert.equal(init.method, 'GET');
    urls.push(url);
    const [status, cuerpo] = paginas.shift() ?? [500, { error: { type: 'SIN_RESPUESTA_SIMULADA' } }];
    return new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { urls, cliente: crearClientePey({ apiKey: 'clave-de-prueba', fetch }) };
}
const pagina = (items, nextToken = null) => [200, { items, nextToken }];
const deps = (s, cliente) => ({ db: () => s.pool, cliente, acreditarRecarga: s.acreditarRecarga });
const sinClabe = (s) => assert.ok(!s.avisos.some((a) => a.includes('999999999999999999')), 'la CLABE no aparece en logs');

test('acredita pagos de varias páginas; una segunda corrida no duplica', () => isolated(async (s) => {
  const r1 = await recarga(s), r2 = await recarga(s, { monto: 1050 });
  const p1 = pagoPey(r1), p2 = pagoPey(r2, { amount: 10.5 });
  const { cliente, urls } = peyFalso([pagina([p1], 'sig'), pagina([p2]), pagina([p1]), pagina([p2])]);
  assert.deepEqual(await conciliarCuenta(deps(s, cliente), BANK), { estado: 'COMPLETO', cuentas: 1, cuentasConContinuacion: 0, cuentasIncompletas: 0, cuentasNoVisibles: 0,
    pagos: 2, acreditados: 2, duplicados: 0, sinRecarga: 0, incidencias: 0, sinMonto: 0, errores: 0 });
  assert.match(urls[0], /\/transaction\/bank-account\/ba-ficticia$/);
  assert.match(urls[1], /nextToken=sig$/);
  assert.equal(await saldo(s), 1150);
  assert.deepEqual([await estado(s, r1), await estado(s, r2)], ['PAGADA', 'PAGADA']);
  assert.equal((await uno(s.client, "SELECT count(*)::int AS n FROM transaccion WHERE tipo='RECARGA_CODI' AND idempotency_key = ANY($1)",
    [[p1.id, p2.id]])).n, 2, 'la llave es el id del pago de pey');

  const otra = await conciliarCuenta(deps(s, peyFalso([pagina([p2, p1])]).cliente), BANK);
  assert.deepEqual([otra.duplicados, otra.acreditados], [2, 0]);
  assert.equal(await contar(s, 'transaccion'), 2);
  assert.equal(await saldo(s), 1150);
  sinClabe(s);
}));

test('webhook y conciliador simultáneos sobre el mismo pago: una sola acreditación', () => isolated(async (s) => {
  for (let ronda = 0; ronda < 3; ronda++) {
    const r = await recarga(s);
    const p = pagoPey(r);
    const cuerpoWh = JSON.stringify({ amount: 1, apiKeyId: 'key-ficticia', bankAccountId: BANK, codiQrId: r.qr, concept: 'Recarga',
      datePaid: p.datePaid, metadata: {}, numRef: '1234', transactionId: p.id, type: 'codi.qr.payment_received' });
    const webhook = crearWebhookPey({ secreto: SECRETO_WH, db: () => s.pool, acreditarRecarga: s.acreditarRecarga });
    const entrega = () => {
      const id = 'msg_' + randomUUID(), ahora = new Date();
      return webhook(new globalThis.Request('http://localhost/api/webhooks/pey', { method: 'POST', body: cuerpoWh, headers: {
        'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(Math.floor(ahora.getTime() / 1000)),
        'webhook-signature': new Webhook(SECRETO_WH).sign(id, ahora, cuerpoWh) } }));
    };
    const conciliar = () => conciliarCuenta(deps(s, peyFalso([pagina([p])]).cliente), BANK);
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? conciliar() : entrega())));
    const webhooks = await Promise.all(res.filter((x) => x instanceof Response).map((x) => x.json()));
    const conciliaciones = res.filter((x) => !(x instanceof Response));
    const nuevas = webhooks.filter((b) => b.resultado === 'ACREDITADO').length + conciliaciones.reduce((n, c) => n + c.acreditados, 0);
    assert.equal(nuevas, 1, `ronda ${ronda}: un solo efecto`);
    assert.ok(conciliaciones.every((c) => c.estado === 'COMPLETO' && c.acreditados + c.duplicados === 1));
    assert.equal(await estado(s, r), 'PAGADA');
  }
  assert.equal(await contar(s, 'transaccion'), 3);
  assert.equal(await contar(s, 'incidencia_pago'), 0);
  assert.equal(await saldo(s), 300);
  const descuadre = await uno(s.client, `SELECT count(*)::int AS n FROM cuenta_ledger c WHERE c.saldo_centavos <>
    (SELECT coalesce(sum(CASE WHEN (a.tipo_asiento='CREDITO') = (c.tipo='ANTICIPO_ALUMNO') THEN a.monto_centavos ELSE -a.monto_centavos END),0)
       FROM asiento_contable a WHERE a.cuenta_ledger_id=c.id)`);
  assert.equal(descuadre.n, 0, 'saldo materializado = neto de asientos');
}));

test('monto null, $0 o sobre el tope: no acredita ni detiene a los demás', () => isolated(async (s) => {
  const buena = await recarga(s), r = await recarga(s);
  const crudo = JSON.stringify({ items: [
    pagoPey(r, { id: 'tx-precision', amount: 7 }), pagoPey(r, { id: 'tx-cero', amount: 0 }), pagoPey(r, { id: 'tx-tope', amount: 10000.01 }),
    pagoPey(buena, { id: 'tx-buena' })], nextToken: null }).replace('"amount":7', '"amount":1.0000000000000001');
  const res = await conciliarCuenta(deps(s, peyFalso([[200, crudo]]).cliente), BANK);
  assert.equal(res.estado, 'PARCIAL');
  assert.deepEqual([res.pagos, res.sinMonto, res.acreditados], [4, 3, 1]);
  assert.equal(await saldo(s), 100);
  assert.equal(await estado(s, r), 'PENDIENTE', 'sin monto válido no se toca la recarga');
  assert.equal(await contar(s, 'transaccion'), 1);
  sinClabe(s);
}));

test('pago sin recarga, de otro QR o sin tipo: incidencia del ledger sin asientos', () => isolated(async (s) => {
  const r = await recarga(s, { monto: 200 });
  const pagos = [pagoPey({ qr: 'qr-desconocido' }), pagoPey(r), pagoPey(r, { payableType: undefined }),
    pagoPey(r, { payableType: 'API_CODI_PN', payableId: 'pn-1' })];
  const res = await conciliarCuenta(deps(s, peyFalso([pagina(pagos)]).cliente), BANK);
  assert.deepEqual([res.estado, res.sinRecarga, res.incidencias, res.acreditados], ['COMPLETO', 3, 1, 0]);
  const motivos = (await s.client.query('SELECT motivo, fuente FROM incidencia_pago ORDER BY motivo')).rows;
  assert.deepEqual(motivos.map((m) => m.motivo), ['MONTO_DISTINTO', 'RECARGA_NO_ENCONTRADA', 'RECARGA_NO_ENCONTRADA', 'RECARGA_NO_ENCONTRADA']);
  assert.ok(motivos.every((m) => m.fuente === 'CONCILIADOR'));
  assert.deepEqual([await contar(s, 'transaccion'), await estado(s, r)], [0, 'REVISION']);
  // Repetir no duplica incidencias.
  await conciliarCuenta(deps(s, peyFalso([pagina(pagos)]).cliente), BANK);
  assert.equal(await contar(s, 'incidencia_pago'), 4);
}));

test('recorrido parcial (error de pey o tope): estado PARCIAL; lo entregado se acredita una vez', () => isolated(async (s) => {
  const r1 = await recarga(s), r2 = await recarga(s);
  const p1 = pagoPey(r1), p2 = pagoPey(r2);
  const conError = await conciliarCuenta(deps(s, peyFalso([pagina([p1], 't2'), [503, { error: { type: 'MAINTENANCE', requestId: 'req-1' } }]]).cliente), BANK);
  assert.deepEqual([conError.estado, conError.cuentasIncompletas, conError.acreditados], ['PARCIAL', 1, 1]);
  assert.ok(s.avisos.some((a) => a.includes('recorrido incompleto') && a.includes('req-1')));

  const conTope = await conciliarCuenta({ ...deps(s, peyFalso([pagina([p1], 't2'), pagina([p2], 't3')]).cliente), maxPaginas: 2 }, BANK);
  assert.deepEqual([conTope.estado, conTope.cuentasIncompletas, conTope.duplicados, conTope.acreditados], ['PARCIAL', 1, 1, 1]);

  const total = await conciliarCooperativas(deps(s, peyFalso([[404, { error: { type: 'NOT_FOUND' } }]]).cliente));
  assert.deepEqual([total.estado, total.cuentas, total.cuentasNoVisibles, total.cuentasIncompletas, total.pagos], ['COMPLETO', 1, 1, 0, 0]);
  assert.equal(await contar(s, 'transaccion'), 2);
  assert.equal(await saldo(s), 200);
}));

test('ledger caído detiene la cuenta como PARCIAL sin seguir llamando', () => isolated(async (s) => {
  const r = await recarga(s);
  const llamadas = [];
  const caido = async (input) => { llamadas.push(input.evidencia.peyTransactionId); throw new ErrorReintentable(); };
  const res = await conciliarCuenta({ ...deps(s, peyFalso([pagina([pagoPey(r), pagoPey(r)])]).cliente), acreditarRecarga: caido }, BANK);
  assert.deepEqual([res.estado, res.errores, res.cuentasIncompletas, llamadas.length], ['PARCIAL', 1, 1, 1]);
}));

test('cron: secreto ausente o corto falla cerrado; token incorrecto 401; correcto da el resumen', async () => {
  const secreto = randomBytes(32).toString('base64url');
  let corridas = 0;
  const resumen = { estado: 'COMPLETO', cuentas: 1, cuentasConContinuacion: 0, cuentasIncompletas: 0, cuentasNoVisibles: 0, pagos: 3, acreditados: 1, duplicados: 2,
    sinRecarga: 0, incidencias: 0, sinMonto: 0, errores: 0 };
  const conciliar = async () => { corridas++; return resumen; };
  const req = (auth) => new globalThis.Request('http://localhost/api/cron/conciliar', { method: 'POST', headers: auth === undefined ? {} : { authorization: auth } });
  const error = console.error;
  console.error = () => {};
  try {
    for (const malo of [undefined, '', 'corto']) {
      const res = await crearCronConciliacion({ secreto: malo, conciliar })(req(`Bearer ${malo}`));
      assert.equal(res.status, 500, String(malo));
    }
    const cron = crearCronConciliacion({ secreto, conciliar });
    for (const auth of [undefined, '', secreto, `Bearer ${secreto}x`, `bearer ${secreto}`, `Bearer ${secreto.slice(1)}`]) {
      const res = await cron(req(auth));
      assert.equal(res.status, 401, String(auth));
      assert.deepEqual(await res.json(), { error: 'NO_AUTORIZADO' });
    }
    assert.equal(corridas, 0, 'sin autorización no se concilia');
    const ok = await cron(req(`Bearer ${secreto}`));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await ok.json(), resumen);
    const parcial = await crearCronConciliacion({ secreto, conciliar: async () => ({ ...resumen, estado: 'PARCIAL' }) })(req(`Bearer ${secreto}`));
    assert.equal(parcial.status, 503);
    const roto = await crearCronConciliacion({ secreto, conciliar: async () => { throw new Error('PEY_API_KEY no configurada'); } })(req(`Bearer ${secreto}`));
    assert.deepEqual([roto.status, await roto.json()], [500, { error: 'INTERNO' }]);
  } finally {
    console.error = error;
  }
});

test('una cuenta mal configurada no cancela la siguiente', async () => {
  const db = () => ({ query: async () => ({ rows: [{ bank: '' }, { bank: BANK }] }) });
  const { cliente } = peyFalso([pagina([])]);
  const resumen = await conciliarCooperativas({ db, cliente });
  assert.deepEqual([resumen.estado, resumen.cuentas, resumen.cuentasIncompletas, resumen.errores], ['PARCIAL', 2, 1, 1]);
});

test('un error SQL permanente de correlación se cuenta y permite procesar el pago siguiente', () => isolated(async (s) => {
  const r = await recarga(s);
  let consultas = 0;
  const db = () => ({ query(sql, params) {
    if (++consultas === 1) throw Object.assign(new Error('dato inválido'), { code: '22021' });
    return s.pool.query(sql, params);
  } });
  const { cliente } = peyFalso([pagina([pagoPey(r), pagoPey(r)])]);
  const resumen = await conciliarCuenta({ ...deps(s, cliente), db }, BANK);
  assert.deepEqual([resumen.estado, resumen.pagos, resumen.acreditados, resumen.errores], ['PARCIAL', 2, 1, 1]);
}));

test('51 páginas en dos corridas con pago nuevo en la página más reciente', () => isolated(async (s) => {
  const pagos = [];
  for (let i = 0; i < 51; i++) pagos.push(pagoPey(await recarga(s)));
  const paginas = pagos.map((p, i) => pagina([p], i === 50 ? null : 'pagina-' + (i + 1)));
  const inicial = await conciliarCooperativas(deps(s, peyFalso(paginas.slice()).cliente));
  assert.deepEqual([inicial.estado, inicial.acreditados, inicial.cuentasConContinuacion], ['COMPLETO', 50, 1]);
  const leer = () => uno(s.pool, 'SELECT next_token,version FROM cursor_conciliacion');
  assert.deepEqual(await leer(), { next_token: 'pagina-50', version: '1' });
  const reciente = pagoPey(await recarga(s));
  const segunda = peyFalso([pagina([reciente, pagos[0]], 'pagina-1'), paginas[50]]);
  const final = await conciliarCooperativas(deps(s, segunda.cliente));
  assert.deepEqual([final.estado, final.acreditados, final.duplicados, final.cuentasConContinuacion], ['COMPLETO', 2, 1, 0]);
  assert.match(segunda.urls[1], /nextToken=pagina-50$/);
  assert.deepEqual(await leer(), { next_token: null, version: '2' });
  assert.equal(await saldo(s), 5200);
}));

test('token rechazado reinicia el historial y cambio de cuenta descarta el token anterior', () => isolated(async (s) => {
  await s.pool.query('INSERT INTO cursor_conciliacion(cooperativa_id,bank_account_id,next_token) VALUES($1,$2,$3)', [s.coop, BANK, 'caducado']);
  const invalido = peyFalso([pagina([]), [400, { error: { type: 'INVALID_TOKEN' } }]]);
  const fallo = await conciliarCooperativas(deps(s, invalido.cliente));
  assert.deepEqual([fallo.estado, fallo.errores], ['PARCIAL', 1]);
  assert.equal((await uno(s.pool, 'SELECT next_token FROM cursor_conciliacion')).next_token, null);
  await s.pool.query("UPDATE cursor_conciliacion SET next_token='otro-token-antiguo'");
  await s.pool.query("UPDATE cooperativa SET pey_bank_account_id='ba-nueva' WHERE id=$1", [s.coop]);
  const nueva = peyFalso([pagina([])]);
  assert.equal((await conciliarCooperativas(deps(s, nueva.cliente))).estado, 'COMPLETO');
  assert.deepEqual(nueva.urls, ['https://api.pey.mx/transaction/bank-account/ba-nueva']);
  assert.deepEqual(await uno(s.pool, 'SELECT bank_account_id,next_token FROM cursor_conciliacion'), { bank_account_id: 'ba-nueva', next_token: null });
}));

test('fallo parcial conserva el cursor y una corrida lenta respeta el avance concurrente', () => isolated(async (s) => {
  await s.pool.query('INSERT INTO cursor_conciliacion(cooperativa_id,bank_account_id,next_token) VALUES($1,$2,$3)', [s.coop, BANK, 't1']);
  const parcial = peyFalso([pagina([]), pagina([], 't2'), [503, { error: { type: 'MAINTENANCE' } }]]);
  assert.equal((await conciliarCooperativas(deps(s, parcial.cliente))).estado, 'PARCIAL');
  const leer = () => uno(s.pool, 'SELECT next_token,version FROM cursor_conciliacion');
  assert.deepEqual(await leer(), { next_token: 't1', version: '1' });
  let iniciar, liberar;
  const iniciada = new Promise((resolver) => { iniciar = resolver; });
  const espera = new Promise((resolver) => { liberar = resolver; });
  const lenta = peyFalso([pagina([]), pagina([], 'obsoleto')]);
  const pagosDeCuenta = async (id, token) => {
    if (token) { iniciar(); await espera; }
    return lenta.cliente.pagosDeCuenta(id, token);
  };
  const corrida = conciliarCooperativas({ ...deps(s, { pagosDeCuenta }), maxPaginas: 1 });
  await iniciada;
  try {
    await conciliarCooperativas({ ...deps(s, peyFalso([pagina([]), pagina([], 'vigente')]).cliente), maxPaginas: 1 });
  } finally { liberar(); }
  await corrida;
  assert.deepEqual(await leer(), { next_token: 'vigente', version: '2' });
}));
