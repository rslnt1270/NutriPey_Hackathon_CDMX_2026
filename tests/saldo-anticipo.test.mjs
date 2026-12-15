/* global Response */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { ErrorEntrada, ErrorNoAutorizado } from '../src/server/ledger/index.ts';
import { crearRecargas } from '../src/server/ledger/recargas.ts';
import { crearSaldoAnticipo } from '../src/server/ledger/saldo-anticipo.ts';
import { crearClientePey } from '../src/server/pey/cliente.ts';
import { crearRecargasQr } from '../src/server/pey/recargas.ts';

// #164: saldo del anticipo para el tutor, contra PostgreSQL real. pey simulado: nunca se llama a la API real.
async function aislada(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'saldo_anticipo_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), otraEscuela = randomUUID(), coop = randomUUID(), coopAjena = randomUUID();
    const alumno = randomUUID(), tutor = randomUUID(), otroTutor = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_164A','Escuela A'), ($2,'FICTICIA_164B','Escuela B')", [escuela, otraEscuela]);
    await client.query(`INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular,clabe,pey_bank_account_id,codi_status) VALUES
      ($1,$3,'A','PERSON','000000000000000001','ba-164','ACTIVE'), ($2,$4,'B','PERSON','000000000000000002','ba-ajena','ACTIVE')`,
    [coop, coopAjena, escuela, otraEscuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'S164','Alumno Ficticio')", [alumno, escuela]);
    await client.query("INSERT INTO tutor(id,nombre_completo) VALUES ($1,'Tutor Ficticio'), ($2,'Otro Tutor Ficticio')", [tutor, otroTutor]);
    await client.query('INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2)', [tutor, alumno]);
    await fn({ client, pool, svc: crearSaldoAnticipo(pool), coop, coopAjena, alumno, tutor, otroTutor });
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

const entrada = (s, extra = {}) => ({ tutorId: s.tutor, cooperativaId: s.coop, estudianteId: s.alumno, ...extra });

test('sin recargas acreditadas el saldo del anticipo es cero', () => aislada(async (s) => {
  assert.equal(await s.svc.saldoAnticipo(entrada(s)), 0);
}));

test('tras acreditar una recarga de $0.01 el tutor ve 1 centavo, y una repetición no lo duplica', () => aislada(async (s) => {
  const qrId = 'qr-' + randomUUID();
  const fetch = async () => new Response(JSON.stringify({ id: qrId, qrString: 'codi-payload' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  const qr = await crearRecargasQr(s.pool, crearClientePey({ apiKey: 'clave-de-prueba', fetch })).crearRecargaQr(entrada(s, { montoCentavos: 1 }));
  assert.equal(qr.ok, true);
  const evidencia = { fuente: 'WEBHOOK', peyTransactionId: 'tx-' + randomUUID(), bankAccountId: 'ba-164', montoCentavos: 1,
    pagadoEn: Math.floor(Date.now() / 1000), codiQrId: qrId, webhookId: 'wh-' + randomUUID() };
  const acreditar = () => crearRecargas(s.pool).acreditarRecarga({ origen: 'CODI', recargaId: qr.recargaId, evidencia });
  assert.equal((await acreditar()).ok, true);
  assert.equal(await s.svc.saldoAnticipo(entrada(s)), 1);
  assert.equal((await acreditar()).yaAcreditada, true);
  assert.equal(await s.svc.saldoAnticipo(entrada(s)), 1, 'el reintento no suma otra vez');
}));

test('tutor ajeno, vínculo revocado, cooperativa de otra escuela y alumno inexistente: NO_AUTORIZADO', () => aislada(async (s) => {
  await assert.rejects(s.svc.saldoAnticipo(entrada(s, { tutorId: s.otroTutor })), ErrorNoAutorizado);
  await assert.rejects(s.svc.saldoAnticipo(entrada(s, { cooperativaId: s.coopAjena })), ErrorNoAutorizado);
  await assert.rejects(s.svc.saldoAnticipo(entrada(s, { estudianteId: randomUUID() })), ErrorNoAutorizado);
  await s.client.query('UPDATE tutor_estudiante SET revocado_en = now() WHERE tutor_id = $1', [s.tutor]);
  await assert.rejects(s.svc.saldoAnticipo(entrada(s)), ErrorNoAutorizado);
}));

test('identificadores mal formados: ENTRADA_INVALIDA sin consultar la base', () => aislada(async (s) => {
  for (const campo of ['tutorId', 'cooperativaId', 'estudianteId']) {
    await assert.rejects(s.svc.saldoAnticipo(entrada(s, { [campo]: 'no-es-uuid' })), (e) => e instanceof ErrorEntrada && e.campo === campo);
  }
  await assert.rejects(s.svc.saldoAnticipo(undefined), ErrorEntrada);
}));
