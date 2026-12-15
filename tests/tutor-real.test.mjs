/* global Response */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { MONTO_REAL_CENTAVOS, crearFuenteReal, crearLimiteRecargas, configRealDeEntorno, MAX_RECARGAS_HORA, MIN_ENTRE_RECARGAS_MS } from '../app/(tutor)/_datos/fuente-real.ts';
import { VIGENCIA_ACCESO_REAL_MS, accesoVigente, credencialCorrecta, crearLimitadorFallos, evaluarIntento, firmarAcceso } from '../app/(tutor)/tutor/acceso-real.ts';
import { rutaDelQr } from '../app/(tutor)/tutor/qr-ruta.ts';
import { ErrorEntrada, ErrorNoAutorizado, ErrorReintentable } from '../src/server/ledger/index.ts';
import { crearRecargas } from '../src/server/ledger/recargas.ts';
import { crearSaldoAnticipo } from '../src/server/ledger/saldo-anticipo.ts';
import { crearClientePey } from '../src/server/pey/cliente.ts';
import { crearRecargasQr } from '../src/server/pey/recargas.ts';

// #164: modo real del tutor. Nunca se llama a la API real de pey: fetch simulado.
const SECRETO = 'secreto-de-sesion-de-prueba-0123456789';
const TOKEN = 'credencial-de-prueba-0123456789-abcdef';
const T0 = Date.parse('2026-12-15T15:00:00Z');

test('MONTO_REAL_CENTAVOS es $0.01', () => assert.equal(MONTO_REAL_CENTAVOS, 1));

test('credencial: solo la exacta; sin configurar o demasiado corta nunca pasa', () => {
  assert.equal(credencialCorrecta(TOKEN, TOKEN), true);
  assert.equal(credencialCorrecta(TOKEN, TOKEN + 'x'), false);
  assert.equal(credencialCorrecta(TOKEN, TOKEN.slice(0, -1)), false);
  assert.equal(credencialCorrecta(TOKEN, ''), false);
  assert.equal(credencialCorrecta(TOKEN, undefined), false);
  assert.equal(credencialCorrecta(TOKEN, { toString: () => TOKEN }), false);
  assert.equal(credencialCorrecta(TOKEN, 'x'.repeat(5000)), false);
  assert.equal(credencialCorrecta(undefined, 'cualquiera-de-16-o-mas'), false);
  assert.equal(credencialCorrecta('corta', 'corta'), false, 'una credencial corta se trata como no configurada');
  const de31 = 'x'.repeat(31), de32 = 'x'.repeat(32);
  assert.equal(credencialCorrecta(de31, de31), false, 'menos de 32 caracteres: el modo real no existe');
  assert.equal(credencialCorrecta(de32, de32), true, '32 caracteres es el mínimo');
});

test('cookie de acceso: vigente, expira, y no se puede falsificar ni reutilizar con otro secreto', () => {
  const valor = firmarAcceso(SECRETO, T0);
  assert.equal(accesoVigente(SECRETO, valor, T0 + 1), true);
  assert.equal(accesoVigente(SECRETO, valor, T0 + VIGENCIA_ACCESO_REAL_MS - 1), true);
  assert.equal(accesoVigente(SECRETO, valor, T0 + VIGENCIA_ACCESO_REAL_MS), false, 'vence');
  assert.equal(accesoVigente(SECRETO + 'x', valor, T0 + 1), false, 'otro secreto');
  const [exp, firma] = valor.split('.');
  assert.equal(accesoVigente(SECRETO, `${Number(exp) + 1_000_000}.${firma}`, T0 + 1), false, 'extender la fecha invalida la firma');
  assert.equal(accesoVigente(SECRETO, `${exp}.${'0'.repeat(64)}`, T0 + 1), false);
  for (const malo of [undefined, '', 'x', `${exp}`, `.${firma}`, `${exp}.${firma}.extra`, `-1.${firma}`]) assert.equal(accesoVigente(SECRETO, malo, T0 + 1), false, String(malo));
  assert.equal(accesoVigente(undefined, valor, T0 + 1), false);
  assert.equal(accesoVigente('corto', valor, T0 + 1), false);
  assert.throws(() => firmarAcceso('corto', T0));
});

test('intentos fallidos: tras el máximo se bloquea hasta que pasa la ventana', () => {
  let t = T0;
  const l = crearLimitadorFallos(3, 60_000, () => t);
  for (let i = 0; i < 3; i++) { assert.equal(l.permitido(), true); l.registrarFallo(); }
  assert.equal(l.permitido(), false);
  t += 59_999; assert.equal(l.permitido(), false);
  t += 2; assert.equal(l.permitido(), true);
});

test('entrada: la credencial correcta pasa aunque el límite esté lleno, y los fallos de otros no bloquean al jurado', () => {
  let t = T0;
  const l = crearLimitadorFallos(3, 60_000, () => t);
  assert.equal(evaluarIntento(l, TOKEN, 'equivocada-0123456789'), 'NO_AUTORIZADO');
  assert.equal(evaluarIntento(l, TOKEN, 'equivocada-0123456789'), 'NO_AUTORIZADO');
  assert.equal(evaluarIntento(l, TOKEN, 'equivocada-0123456789'), 'NO_AUTORIZADO');
  assert.equal(evaluarIntento(l, TOKEN, 'equivocada-0123456789'), 'REINTENTAR', 'el límite frena a quien falla');
  assert.equal(evaluarIntento(l, TOKEN, TOKEN), 'OK', 'un atacante no puede bloquear a quien conoce la credencial');
  assert.equal(evaluarIntento(l, undefined, TOKEN), 'REINTENTAR', 'sin configurar nunca pasa');
  t += 60_001;
  assert.equal(evaluarIntento(l, TOKEN, 'otra-equivocada-0123'), 'NO_AUTORIZADO', 'la ventana libera');
});

const UUIDS = { NUTRIPEY_REAL_TUTOR_ID: randomUUID(), NUTRIPEY_REAL_COOPERATIVA_ID: randomUUID(), NUTRIPEY_REAL_ESTUDIANTE_ID: randomUUID() };

test('configuración real: exige los tres UUID', () => {
  assert.deepEqual(configRealDeEntorno(UUIDS), { tutorId: UUIDS.NUTRIPEY_REAL_TUTOR_ID, cooperativaId: UUIDS.NUTRIPEY_REAL_COOPERATIVA_ID, estudianteId: UUIDS.NUTRIPEY_REAL_ESTUDIANTE_ID });
  assert.equal(configRealDeEntorno({}), null);
  assert.equal(configRealDeEntorno({ ...UUIDS, NUTRIPEY_REAL_TUTOR_ID: 'no-uuid' }), null);
  assert.equal(configRealDeEntorno({ ...UUIDS, NUTRIPEY_REAL_ESTUDIANTE_ID: undefined }), null);
});

test('límite de recargas: una cada 20 s y un máximo por hora', () => {
  let t = T0;
  const l = crearLimiteRecargas(() => t);
  assert.equal(l.intentar(), true);
  t += MIN_ENTRE_RECARGAS_MS - 1; assert.equal(l.intentar(), false);
  t += 1; assert.equal(l.intentar(), true);
  for (let i = 2; i < MAX_RECARGAS_HORA; i++) { t += MIN_ENTRE_RECARGAS_MS; assert.equal(l.intentar(), true, `recarga ${i + 1}`); }
  t += MIN_ENTRE_RECARGAS_MS; assert.equal(l.intentar(), false, 'tope por hora');
  t += 60 * 60_000; assert.equal(l.intentar(), true, 'la ventana de una hora libera');
});

function fuenteConFalsos(extra = {}) {
  const llamadas = [];
  const deps = {
    crearRecargaQr: async (i) => { llamadas.push(['crear', i]); return { ok: true, recargaId: randomUUID(), qrString: 'codi', expiraEn: new Date(T0).toISOString() }; },
    consultarRecarga: async (i) => { llamadas.push(['consultar', i]); return { recargaId: i.recargaId, estado: 'PENDIENTE', montoCentavos: 1, expiraEn: new Date(T0).toISOString(), pagadaEn: null }; },
    saldoAnticipo: async (i) => { llamadas.push(['saldo', i]); return 7; },
  };
  const cfg = configRealDeEntorno(UUIDS);
  return { llamadas, cfg, ref: { cooperativaId: cfg.cooperativaId, estudianteId: cfg.estudianteId }, fuente: crearFuenteReal(cfg, deps, extra.limite ?? { intentar: () => true }) };
}

test('fuente real: no es simulada, un solo alumno con iniciales y sin datos personales', async () => {
  const { fuente } = fuenteConFalsos();
  assert.equal(fuente.simulada, false);
  assert.equal(fuente.simularPago, undefined, 'el pago simulado no existe en modo real');
  const alumnos = await fuente.alumnos();
  assert.equal(alumnos.length, 1);
  assert.match(alumnos[0].iniciales, /^[A-Z]\.[A-Z]\.$/);
});

test('fuente real: el monto lo fija el servidor; cualquier otro es ENTRADA_INVALIDA y no llama a pey', async () => {
  const { fuente, llamadas, ref, cfg } = fuenteConFalsos();
  for (const monto of [2_000, 100, 0, -1, 1.5, '1', null, undefined]) {
    await assert.rejects(fuente.crearRecargaQr({ ...ref, montoCentavos: monto }), (e) => e instanceof ErrorEntrada && e.campo === 'montoCentavos', String(monto));
  }
  assert.equal(llamadas.length, 0);
  const r = await fuente.crearRecargaQr({ ...ref, montoCentavos: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(llamadas[0], ['crear', { tutorId: cfg.tutorId, cooperativaId: cfg.cooperativaId, estudianteId: cfg.estudianteId, montoCentavos: 1 }]);
});

test('fuente real: otro alumno u otra cooperativa son NO_AUTORIZADO y la identidad del tutor nunca viene del llamador', async () => {
  const { fuente, llamadas, ref } = fuenteConFalsos();
  await assert.rejects(fuente.saldo({ ...ref, estudianteId: randomUUID() }), ErrorNoAutorizado);
  await assert.rejects(fuente.saldo({ ...ref, cooperativaId: randomUUID() }), ErrorNoAutorizado);
  await assert.rejects(fuente.crearRecargaQr({ ...ref, estudianteId: randomUUID(), montoCentavos: 1 }), ErrorNoAutorizado);
  await assert.rejects(fuente.saldo(undefined), ErrorNoAutorizado);
  assert.equal(llamadas.length, 0);
  assert.deepEqual(await fuente.saldo(ref), { saldoCentavos: 7, gastadoHoyCentavos: 0, topeDiarioCentavos: null });
  await fuente.consultarRecarga({ recargaId: randomUUID(), tutorId: randomUUID() });
  assert.equal(llamadas.at(-1)[1].tutorId, configRealDeEntorno(UUIDS).tutorId, 'el tutorId viene de la configuración, no del argumento');
});

test('fuente real: el límite de recargas responde REINTENTAR sin llamar a pey', async () => {
  const { fuente, llamadas, ref } = fuenteConFalsos({ limite: { intentar: () => false } });
  await assert.rejects(fuente.crearRecargaQr({ ...ref, montoCentavos: 1 }), ErrorReintentable);
  assert.equal(llamadas.length, 0);
});

test('QR: el contenido se dibuja en el dispositivo y un texto demasiado largo no rompe la pantalla', () => {
  const a = rutaDelQr('00020101021226580012mx.banxico0108CODI-DEMO');
  assert.ok(a && a.ruta.startsWith('M') && a.lado > 8);
  assert.deepEqual(rutaDelQr('00020101021226580012mx.banxico0108CODI-DEMO'), a, 'determinista');
  assert.equal(rutaDelQr('x'.repeat(10_000)), null);
});

// Extremo a extremo con PostgreSQL local y pey simulado: QR → pago por webhook → saldo visible.
async function aislada(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'tutor_real_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const escuela = randomUUID(), coop = randomUUID(), alumno = randomUUID(), tutor = randomUUID();
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_164R','Escuela Demo')", [escuela]);
    await client.query("INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular,clabe,pey_bank_account_id,codi_status) VALUES ($1,$2,'Coop Demo','PERSON','000000000000000001','ba-real','ACTIVE')", [coop, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'DEMO-1','Alumno Demo')", [alumno, escuela]);
    await client.query("INSERT INTO tutor(id,nombre_completo) VALUES ($1,'Tutor Demo')", [tutor]);
    await client.query('INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2)', [tutor, alumno]);
    await fn({ client, pool, cfg: { tutorId: tutor, cooperativaId: coop, estudianteId: alumno } });
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

test('extremo a extremo: recarga real de $0.01 → webhook acredita → el tutor ve $0.01 y el ledger cuadra', () => aislada(async ({ client, pool, cfg }) => {
  const qrId = 'qr-' + randomUUID();
  const peticiones = [];
  const fetch = async (url, init) => {
    peticiones.push({ url, cuerpo: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: qrId, qrString: 'codi-payload' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  };
  const svcQr = crearRecargasQr(pool, crearClientePey({ apiKey: 'clave-de-prueba', fetch }));
  const fuente = crearFuenteReal(cfg, { crearRecargaQr: svcQr.crearRecargaQr, consultarRecarga: svcQr.consultarRecarga,
    saldoAnticipo: crearSaldoAnticipo(pool).saldoAnticipo }, crearLimiteRecargas());
  const ref = { cooperativaId: cfg.cooperativaId, estudianteId: cfg.estudianteId };

  assert.equal((await fuente.saldo(ref)).saldoCentavos, 0);
  const qr = await fuente.crearRecargaQr({ ...ref, montoCentavos: 1 });
  assert.equal(qr.ok, true);
  assert.equal(peticiones.length, 1);
  assert.equal(peticiones[0].cuerpo.amount, 0.01, 'pey recibe $0.01');
  assert.equal(peticiones[0].cuerpo.bankAccountId, 'ba-real', 'el cobro va a la cuenta de la cooperativa');
  assert.equal((await fuente.consultarRecarga({ recargaId: qr.recargaId })).estado, 'PENDIENTE');

  const evidencia = { fuente: 'WEBHOOK', peyTransactionId: 'tx-' + randomUUID(), bankAccountId: 'ba-real', montoCentavos: 1,
    pagadoEn: Math.floor(Date.now() / 1000), codiQrId: qrId, webhookId: 'wh-' + randomUUID() };
  const acreditar = () => crearRecargas(pool).acreditarRecarga({ origen: 'CODI', recargaId: qr.recargaId, evidencia });
  assert.equal((await acreditar()).ok, true);
  assert.equal((await acreditar()).yaAcreditada, true, 'el mismo evento no acredita dos veces');

  assert.equal((await fuente.consultarRecarga({ recargaId: qr.recargaId })).estado, 'PAGADA');
  assert.equal((await fuente.saldo(ref)).saldoCentavos, 1);
  const asientos = (await client.query(
    "SELECT tipo_asiento, sum(monto_centavos)::int AS m FROM asiento_contable GROUP BY tipo_asiento ORDER BY tipo_asiento")).rows;
  assert.deepEqual(asientos, [{ tipo_asiento: 'CREDITO', m: 1 }, { tipo_asiento: 'DEBITO', m: 1 }], 'doble partida cuadrada');
}));
