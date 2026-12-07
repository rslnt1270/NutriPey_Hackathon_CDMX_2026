/* global console, Request, Response */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { ErrorEntrada, ErrorInterno, ErrorNoAutorizado, ErrorReintentable } from '../src/server/ledger/index.ts';
import { ErrorPey, centavosAPesos, crearClientePey } from '../src/server/pey/cliente.ts';
import { crearRecargasQr } from '../src/server/pey/recargas.ts';

// #8: recarga CoDi QR contra PostgreSQL real. fetch simulado: nunca se llama a la API real de pey.
function peyFalso(respuestas) {
  const llamadas = [];
  const fetch = async (url, init) => {
    llamadas.push({ url, init, cuerpo: init.body === undefined ? undefined : JSON.parse(init.body) });
    const [status, cuerpo] = respuestas.length > 1 ? respuestas.shift() : respuestas[0];
    return new Response(JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { llamadas, cliente: crearClientePey({ apiKey: 'clave-de-prueba', fetch }) };
}
const QR_OK = () => [201, { id: 'qr-' + randomUUID(), qrString: 'codi-payload' }];
const ERROR_503 = [503, { error: { message: 'mantenimiento', type: 'SERVICE_UNAVAILABLE', requestId: 'req-1' } }];

async function isolated(fn, respuestas = [QR_OK()]) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'recarga_qr_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), pendiente = randomUUID(), alumno = randomUUID(), hermano = randomUUID();
    const tutor = randomUUID(), otroTutor = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_8','Escuela 8')", [escuela]);
    await client.query(`INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular,clabe,pey_bank_account_id,codi_status) VALUES
      ($1,$3,'A','PERSON','000000000000000001','ba-A','ACTIVE'), ($2,$3,'B','PERSON',NULL,NULL,'PENDING')`, [coop, pendiente, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$3,'S8','Alumno Ficticio'), ($2,$3,'S9','Otro Ficticio')",
      [alumno, hermano, escuela]);
    await client.query("INSERT INTO tutor(id,nombre_completo) VALUES ($1,'Tutor Ficticio'), ($2,'Otro Tutor Ficticio')", [tutor, otroTutor]);
    await client.query('INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2), ($3,$4)', [tutor, alumno, otroTutor, hermano]);
    const pey = peyFalso(respuestas);
    await fn({ client, pool, pey, svc: crearRecargasQr(pool, pey.cliente), escuela, coop, pendiente, alumno, hermano, tutor, otroTutor });
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

const contar = async (s) => Number((await s.client.query('SELECT count(*) AS n FROM recarga')).rows[0].n);
const entrada = (s, extra = {}) => ({ tutorId: s.tutor, cooperativaId: s.coop, estudianteId: s.alumno, montoCentavos: 1, ...extra });

test('centavosAPesos es exacta en casos límite y rechaza lo que no es entero positivo', () => {
  for (const [c, p] of [[1, 0.01], [10, 0.1], [99, 0.99], [100, 1], [101, 1.01], [1050, 10.5], [1999, 19.99], [123456, 1234.56], [1_000_000, 10000]]) {
    assert.equal(centavosAPesos(c), p, String(c));
  }
  assert.equal(JSON.stringify({ amount: centavosAPesos(1) }), '{"amount":0.01}');
  assert.equal(JSON.stringify({ amount: centavosAPesos(29) }), '{"amount":0.29}');
  for (const malo of [0, -1, 1.5, NaN, 2 ** 53, 1_000_001]) assert.throws(() => centavosAPesos(malo), RangeError, String(malo));
});

test('caso feliz: recarga PENDIENTE con QR guardado; a pey va 0.01, bankAccountId y expiración 600 (recarga 630: margen sobre el QR)', () => isolated(async (s) => {
  const r = await s.svc.crearRecargaQr(entrada(s));
  assert.equal(r.ok, true);
  assert.equal(r.qrString, 'codi-payload');
  const fila = (await s.client.query(`SELECT status, metodo, monto_centavos, pey_codi_qr_id,
    extract(epoch from expira_en - created_at)::int AS vigencia FROM recarga WHERE id=$1`, [r.recargaId])).rows[0];
  assert.deepEqual({ ...fila, pey_codi_qr_id: fila.pey_codi_qr_id.startsWith('qr-') },
    { status: 'PENDIENTE', metodo: 'CODI_QR', monto_centavos: '1', pey_codi_qr_id: true, vigencia: 630 });
  // Al tutor se le informa el vencimiento del QR: 30 s antes del de la recarga.
  const db = (await s.client.query('SELECT expira_en FROM recarga WHERE id=$1', [r.recargaId])).rows[0].expira_en;
  assert.equal(db.getTime() - new Date(r.expiraEn).getTime(), 30_000);
  assert.equal(s.pey.llamadas.length, 1);
  const { url, init, cuerpo } = s.pey.llamadas[0];
  assert.equal(url, 'https://api.pey.mx/codi/qr');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer clave-de-prueba');
  assert.equal(JSON.parse(init.body).amount, 0.01);
  assert.match(init.body, /"amount":0\.01,/);
  assert.deepEqual(cuerpo, { amount: 0.01, concept: 'Recarga NutriPey', expiration: 600, bankAccountId: 'ba-A',
    metadata: { recarga_id: r.recargaId, estudiante_id: s.alumno } });
  assert.equal(Number((await s.client.query('SELECT count(*) AS n FROM transaccion')).rows[0].n), 0, 'generar QR no acredita');
}));

test('tutor sin vínculo, con vínculo revocado o con alumno inactivo: 403 sin recarga ni llamada a pey', () => isolated(async (s) => {
  await assert.rejects(s.svc.crearRecargaQr(entrada(s, { tutorId: s.otroTutor })), ErrorNoAutorizado);
  await assert.rejects(s.svc.crearRecargaQr(entrada(s, { tutorId: randomUUID() })), ErrorNoAutorizado);
  await assert.rejects(s.svc.crearRecargaQr(entrada(s, { cooperativaId: randomUUID() })), ErrorNoAutorizado);
  await s.client.query('UPDATE tutor_estudiante SET revocado_en=now() WHERE tutor_id=$1', [s.tutor]);
  await assert.rejects(s.svc.crearRecargaQr(entrada(s)), ErrorNoAutorizado);
  await s.client.query('INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2)', [s.tutor, s.alumno]);
  await s.client.query('UPDATE estudiante SET activo=false WHERE id=$1', [s.alumno]);
  await assert.rejects(s.svc.crearRecargaQr(entrada(s)), ErrorNoAutorizado);
  assert.equal(await contar(s), 0);
  assert.equal(s.pey.llamadas.length, 0);
}));

test('cooperativa no ACTIVE o inactiva se rechaza sin recarga ni llamada a pey', () => isolated(async (s) => {
  assert.deepEqual(await s.svc.crearRecargaQr(entrada(s, { cooperativaId: s.pendiente })), { ok: false, motivo: 'CODI_NO_DISPONIBLE' });
  await s.client.query('UPDATE cooperativa SET activa=false WHERE id=$1', [s.coop]);
  assert.deepEqual(await s.svc.crearRecargaQr(entrada(s)), { ok: false, motivo: 'CODI_NO_DISPONIBLE' });
  assert.equal(await contar(s), 0);
  assert.equal(s.pey.llamadas.length, 0);
}));

test('montos e ids inválidos dan ErrorEntrada (400) antes de tocar la BD o pey', () => isolated(async (s) => {
  for (const monto of [0, -1, 1.5, '100', 1_000_001, null, 2 ** 53]) {
    await assert.rejects(s.svc.crearRecargaQr(entrada(s, { montoCentavos: monto })), (e) => e instanceof ErrorEntrada && e.campo === 'montoCentavos');
  }
  await assert.rejects(s.svc.crearRecargaQr(entrada(s, { estudianteId: 'x' })), (e) => e instanceof ErrorEntrada && e.campo === 'estudianteId');
  assert.equal(await contar(s), 0);
  assert.equal(s.pey.llamadas.length, 0);
}));

test('pey 503: la recarga queda PENDIENTE sin QR y se devuelve ErrorReintentable; pey 400 es ErrorInterno', () => isolated(async (s) => {
  const avisos = [];
  const warn = console.warn;
  console.warn = (...a) => avisos.push(JSON.stringify(a));
  try {
    await assert.rejects(s.svc.crearRecargaQr(entrada(s)), (e) => e instanceof ErrorReintentable && e.cause instanceof ErrorPey && e.cause.requestId === 'req-1');
    await assert.rejects(s.svc.crearRecargaQr(entrada(s)), ErrorInterno);
  } finally { console.warn = warn; }
  const filas = (await s.client.query('SELECT status, pey_codi_qr_id FROM recarga')).rows;
  assert.deepEqual(filas, [{ status: 'PENDIENTE', pey_codi_qr_id: null }, { status: 'PENDIENTE', pey_codi_qr_id: null }]);
  assert.ok(avisos.some((a) => a.includes('req-1') && a.includes('SERVICE_UNAVAILABLE')));
  assert.ok(avisos.every((a) => !a.includes('clave-de-prueba') && !a.includes('mantenimiento')), 'sin key ni mensaje en logs');
}, [ERROR_503, [400, { error: { message: 'x', type: 'INVALID_REQUEST', requestId: 'req-2' } }]]));

test('consultarRecarga: estado para el tutor vinculado; otro alumno, inexistente o revocado dan 403', () => isolated(async (s) => {
  const r = await s.svc.crearRecargaQr(entrada(s));
  const c = await s.svc.consultarRecarga({ tutorId: s.tutor, recargaId: r.recargaId });
  assert.deepEqual(c, { recargaId: r.recargaId, estado: 'PENDIENTE', montoCentavos: 1, expiraEn: r.expiraEn, pagadaEn: null });
  await assert.rejects(s.svc.consultarRecarga({ tutorId: s.otroTutor, recargaId: r.recargaId }), ErrorNoAutorizado);
  await assert.rejects(s.svc.consultarRecarga({ tutorId: s.tutor, recargaId: randomUUID() }), ErrorNoAutorizado);
  await s.client.query('UPDATE tutor_estudiante SET revocado_en=now() WHERE tutor_id=$1', [s.tutor]);
  await assert.rejects(s.svc.consultarRecarga({ tutorId: s.tutor, recargaId: r.recargaId }), ErrorNoAutorizado);
}));

test('cliente: consultas GET con ruta y nextToken codificados; sin respuesta es reintentable; 429 (cupo del periodo) no', async () => {
  const { llamadas, cliente } = peyFalso([[200, { items: [], nextToken: null }]]);
  await cliente.pagosDeQr('qr/1', 'tok en');
  await cliente.transaccion('01TX');
  await cliente.pagosDeCuenta('ba-A');
  assert.deepEqual(llamadas.map((l) => [l.init.method, l.url, l.init.body]), [
    ['GET', 'https://api.pey.mx/transaction/codi/qr/qr%2F1?nextToken=tok%20en', undefined],
    ['GET', 'https://api.pey.mx/transaction/01TX', undefined],
    ['GET', 'https://api.pey.mx/transaction/bank-account/ba-A', undefined]]);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const limitado = peyFalso([[429, { error: { type: 'CALL_LIMIT_REACHED', requestId: 'r' } }]]).cliente;
    await assert.rejects(limitado.transaccion('x'), (e) => e instanceof ErrorPey && !e.reintentable && e.status === 429);
    const caido = crearClientePey({ apiKey: 'k', fetch: async () => { throw new TypeError('fetch failed'); } });
    await assert.rejects(caido.transaccion('x'), (e) => e instanceof ErrorPey && e.reintentable && e.status === null);
    const noEncontrado = peyFalso([[404, { error: { type: 'NOT_FOUND', requestId: 'r' } }]]).cliente;
    await assert.rejects(noEncontrado.transaccion('x'), (e) => e instanceof ErrorPey && !e.reintentable);
  } finally { console.warn = warn; }
});

test('cliente: un cuerpo cortado tras las cabeceras es reintentable', async () => {
  const fetch = async () => new Response(new globalThis.ReadableStream({
    start(c) { c.enqueue(new globalThis.TextEncoder().encode('{"id":"qr-')); c.error(new Error('timeout de lectura')); },
  }), { status: 201 });
  const cliente = crearClientePey({ apiKey: 'clave-de-prueba', fetch });
  await assert.rejects(cliente.crearQr({ montoCentavos: 1, concepto: 'x', bankAccountId: 'ba', metadata: {} }),
    (e) => e instanceof ErrorPey && e.reintentable && e.tipo === 'RESPUESTA_INCOMPLETA');
});
