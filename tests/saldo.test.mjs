import { insertarDetalleCompra } from './fixtures/detalle-compra.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as esperar } from 'node:timers/promises';
import { test } from 'node:test';
import pg from 'pg';
import { ErrorEntrada, ErrorNoAutorizado } from '../src/server/ledger/index.ts';
import { crearRecargas } from '../src/server/ledger/recargas.ts';
import { crearSaldo, sqlGastadoHoy } from '../src/server/ledger/saldo.ts';

// #7: saldo autorizado contra PostgreSQL real. Datos ficticios; sin llamadas a pey.
async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'saldo_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 6, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const [escuela, otraEscuela, coop, hermana, ajena, alumno, alumnoAjeno] = Array.from({ length: 7 }, () => randomUUID());
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_S1','Escuela 1'), ($2,'FICTICIA_S2','Escuela 2')",
      [escuela, otraEscuela]);
    // hermana: otra cooperativa de la misma escuela; ajena: cooperativa de otra escuela.
    await client.query(`INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular,clabe,pey_bank_account_id,codi_status) VALUES
      ($1,$4,'A','PERSON','000000000000000001','ba-A','ACTIVE'), ($2,$4,'B','PERSON',NULL,NULL,'PENDING'),
      ($3,$5,'C','PERSON',NULL,NULL,'PENDING')`, [coop, hermana, ajena, escuela, otraEscuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'S1','Alumno Ficticio'), ($3,$4,'S2','Alumno Ficticio 2')",
      [alumno, escuela, alumnoAjeno, otraEscuela]);
    const uno = async (sql, params) => (await client.query(sql, params)).rows[0];
    const tutor = (await uno("INSERT INTO tutor(nombre_completo) VALUES ('Tutor Ficticio') RETURNING id")).id;
    const vinculo = (await uno('INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2) RETURNING id', [tutor, alumno])).id;
    const operador = async (cooperativa, rol = 'CAJERO', activo = true) =>
      (await uno('INSERT INTO operador(cooperativa_id,nombre,rol,activo) VALUES ($1,$2,$3,$4) RETURNING id', [cooperativa, 'Op', rol, activo])).id;
    await fn({ client, pool, uno, ledger: crearSaldo(pool), recargas: crearRecargas(pool), escuela, otraEscuela, coop, hermana, ajena,
      alumno, alumnoAjeno, tutor, vinculo, operador, url, schema });
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

const comoTutor = (s, extra = {}) => s.ledger.saldo({ actor: { tipo: 'TUTOR', tutorId: s.tutor }, cooperativaId: s.coop, estudianteId: s.alumno, ...extra });
const comoOperador = (s, operadorId, extra = {}) => s.ledger.saldo({ actor: { tipo: 'OPERADOR', operadorId }, cooperativaId: s.coop, estudianteId: s.alumno, ...extra });

async function acreditar(s, monto) {
  const r = await s.uno(`INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,pey_codi_qr_id,expira_en)
    VALUES ($1,$2,$3,'CODI_QR',$4,$5, date_trunc('second', now()) + interval '10 minutes')
    RETURNING id, pey_codi_qr_id AS qr, extract(epoch from expira_en)::bigint::int AS expira`, [s.escuela, s.coop, s.alumno, monto, 'qr-' + randomUUID()]);
  const res = await s.recargas.acreditarRecarga({ origen: 'CODI', recargaId: r.id, evidencia: { fuente: 'CONCILIADOR',
    peyTransactionId: 'tx-' + randomUUID(), bankAccountId: 'ba-A', montoCentavos: monto, pagadoEn: r.expira - 60, codiQrId: r.qr, webhookId: null } });
  assert.equal(res.ok, true);
}

// Hasta que exista cobrar (#10), las compras y reversos de prueba se insertan con SQL directo.
async function compra(s, monto, { creadaEn = null, reversoEn = undefined } = {}) {
  await s.client.query(`INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,tipo) VALUES ($1,$2,'INGRESO_VENTAS') ON CONFLICT DO NOTHING`, [s.escuela, s.coop]);
  const cuentas = await s.uno(`SELECT (SELECT id FROM cuenta_ledger WHERE estudiante_id=$1) AS anticipo,
    (SELECT id FROM cuenta_ledger WHERE cooperativa_id=$2 AND tipo='INGRESO_VENTAS') AS ingreso`, [s.alumno, s.coop]);
  const mover = async (tipo, origen, debito, credito, creada) => {
    await s.client.query('BEGIN');
    const t = await s.uno(`INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,transaccion_origen_id,idempotency_key,monto_centavos,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,coalesce($8::timestamptz, now())) RETURNING id`, [s.escuela, s.coop, s.alumno, tipo, origen, randomUUID(), monto, creada]);
    await s.client.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
      VALUES ($1,$2,$3,'DEBITO',$5), ($1,$2,$4,'CREDITO',$5)`, [t.id, s.coop, debito, credito, monto]);
    if (tipo === 'COMPRA') await insertarDetalleCompra(s.client, t.id, s.coop, monto);
    await s.client.query('COMMIT');
    return t.id;
  };
  const id = await mover('COMPRA', null, cuentas.anticipo, cuentas.ingreso, creadaEn);
  if (reversoEn !== undefined) await mover('REVERSO', id, cuentas.ingreso, cuentas.anticipo, reversoEn);
}

const sumaAsientos = async (s) => Number((await s.uno(`SELECT coalesce(sum(CASE WHEN a.tipo_asiento='CREDITO' THEN a.monto_centavos ELSE -a.monto_centavos END),0) AS n
  FROM asiento_contable a JOIN cuenta_ledger c ON c.id=a.cuenta_ledger_id WHERE c.estudiante_id=$1`, [s.alumno])).n);
const rechazo = (promesa) => promesa.then(() => 'ok', (e) => e.constructor.name);

// Pool que ejecuta `trasAutorizar` justo después de la sentencia de autorización (BEGIN es la 1.ª,
// la autorización la 2.ª), con la transacción de saldo() abierta y sus bloqueos FOR SHARE tomados.
function conPausa(pool, trasAutorizar) {
  return {
    connect: async () => {
      const c = await pool.connect();
      let n = 0;
      return {
        query: async (...args) => { const r = await c.query(...args); if (++n === 2) await trasAutorizar(); return r; },
        release: (error) => c.release(error),
      };
    },
  };
}

test('tutor vinculado, cajero y admin activos leen el mismo saldo, igual a la suma de asientos', () => isolated(async (s) => {
  const vacio = { saldoCentavos: 0, gastadoHoyCentavos: 0, topeDiarioCentavos: null };
  assert.deepEqual(await comoTutor(s), vacio, 'sin cuenta todavía: saldo cero');
  await acreditar(s, 100);
  await acreditar(s, 250);
  const esperado = { saldoCentavos: 350, gastadoHoyCentavos: 0, topeDiarioCentavos: null };
  assert.equal(await sumaAsientos(s), 350);
  assert.deepEqual(await comoTutor(s), esperado);
  assert.deepEqual(await comoOperador(s, await s.operador(s.coop, 'CAJERO')), esperado);
  assert.deepEqual(await comoOperador(s, await s.operador(s.coop, 'ADMIN')), esperado);
  assert.deepEqual(Object.keys(await comoTutor(s)).sort(), ['gastadoHoyCentavos', 'saldoCentavos', 'topeDiarioCentavos'], 'solo los campos del contrato');
}));

test('gastado hoy CDMX: compras de hoy menos sus reversos; ayer no cuenta ni su reverso de hoy', () => isolated(async (s) => {
  await acreditar(s, 1000);
  const antes = "(date_trunc('day', now() AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City') - interval '1 minute'";
  const antesDeHoy = (await s.uno(`SELECT ${antes} AS t`)).t;
  await compra(s, 40);
  await compra(s, 30, { reversoEn: null });
  await compra(s, 20, { creadaEn: antesDeHoy });
  await compra(s, 15, { creadaEn: antesDeHoy, reversoEn: null });
  const r = await comoTutor(s);
  assert.deepEqual(r, { saldoCentavos: 1000 - 40 - 20, gastadoHoyCentavos: 40, topeDiarioCentavos: null });
  assert.equal(r.saldoCentavos, await sumaAsientos(s), 'saldo materializado = asientos');
}));

test('tope diario: nulo sin regla o con tope nulo; con valor, el entero guardado (incluido 0)', () => isolated(async (s) => {
  await s.client.query('INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ($1,NULL)', [s.alumno]);
  assert.equal((await comoTutor(s)).topeDiarioCentavos, null);
  for (const tope of [5000, 0, Number.MAX_SAFE_INTEGER]) {
    await s.client.query('UPDATE regla_tutor SET tope_diario_centavos=$2 WHERE estudiante_id=$1', [s.alumno, tope]);
    assert.strictEqual((await comoTutor(s)).topeDiarioCentavos, tope);
  }
}));

test('403: tutor sin vínculo, revocado, de otra cooperativa; operador ajeno o inactivo; alumno ajeno', () => isolated(async (s) => {
  await acreditar(s, 100);
  const otroTutor = (await s.uno("INSERT INTO tutor(nombre_completo) VALUES ('Otro') RETURNING id")).id;
  const cajero = await s.operador(s.coop);
  const casos = {
    'tutor sin vínculo': () => s.ledger.saldo({ actor: { tipo: 'TUTOR', tutorId: otroTutor }, cooperativaId: s.coop, estudianteId: s.alumno }),
    'tutor con cooperativa de otra escuela': () => comoTutor(s, { cooperativaId: s.ajena }),
    'tutor con cooperativa hermana que no tiene la cuenta': () => comoTutor(s, { cooperativaId: s.hermana }),
    'tutor con alumno no vinculado de otra escuela': () => comoTutor(s, { estudianteId: s.alumnoAjeno }),
    'alumno inexistente': () => comoTutor(s, { estudianteId: randomUUID() }),
    'id de operador presentado como tutor': () => s.ledger.saldo({ actor: { tipo: 'TUTOR', tutorId: cajero }, cooperativaId: s.coop, estudianteId: s.alumno }),
    'tutor presentado como operador': () => comoOperador(s, s.tutor),
    'cajero con alumno de otra cooperativa': () => comoOperador(s, cajero, { estudianteId: s.alumnoAjeno }),
    'cajero pidiendo otra cooperativa': () => comoOperador(s, cajero, { cooperativaId: s.hermana }),
  };
  const deHermana = await s.operador(s.hermana, 'ADMIN');
  casos['admin de la cooperativa hermana'] = () => comoOperador(s, deHermana);
  casos['admin de la hermana con su propia cooperativa'] = () => comoOperador(s, deHermana, { cooperativaId: s.hermana });
  casos['admin de otra escuela'] = async () => comoOperador(s, await s.operador(s.ajena, 'ADMIN'), { cooperativaId: s.ajena });
  casos['operador inactivo'] = async () => comoOperador(s, await s.operador(s.coop, 'ADMIN', false));
  for (const [caso, llamar] of Object.entries(casos)) assert.equal(await rechazo(llamar()), 'ErrorNoAutorizado', caso);

  assert.equal((await comoTutor(s)).saldoCentavos, 100);
  await s.client.query('UPDATE tutor_estudiante SET revocado_en=now() WHERE id=$1', [s.vinculo]);
  assert.equal(await rechazo(comoTutor(s)), 'ErrorNoAutorizado', 'vínculo revocado');
  await s.client.query('UPDATE operador SET activo=false WHERE id=$1', [cajero]);
  assert.equal(await rechazo(comoOperador(s, cajero)), 'ErrorNoAutorizado', 'cajero dado de baja entre consultas');
}));

test('alumno trasladado entre la autorización y la lectura: 403 sin su nuevo tope', () => isolated(async (s) => {
  // Sin cuenta de anticipo el alumno puede cambiar de escuela; ahí recibe un tope nuevo.
  const trasladar = async () => {
    await s.client.query('UPDATE estudiante SET escuela_id=$2 WHERE id=$1', [s.alumno, s.otraEscuela]);
    await s.client.query('INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ($1,777)', [s.alumno]);
  };
  const tutor = crearSaldo(conPausa(s.pool, trasladar));
  assert.equal(await rechazo(tutor.saldo({ actor: { tipo: 'TUTOR', tutorId: s.tutor }, cooperativaId: s.coop, estudianteId: s.alumno })),
    'ErrorNoAutorizado', 'tutor');

  await s.client.query('DELETE FROM regla_tutor WHERE estudiante_id=$1', [s.alumno]);
  await s.client.query('UPDATE estudiante SET escuela_id=$2 WHERE id=$1', [s.alumno, s.escuela]);
  const cajero = await s.operador(s.coop);
  const operador = crearSaldo(conPausa(s.pool, trasladar));
  assert.equal(await rechazo(operador.saldo({ actor: { tipo: 'OPERADOR', operadorId: cajero }, cooperativaId: s.coop, estudianteId: s.alumno })),
    'ErrorNoAutorizado', 'cajero');
}));

test('UUID válidos en mayúsculas autorizan igual que en minúsculas', () => isolated(async (s) => {
  await acreditar(s, 100);
  const M = (id) => id.toUpperCase();
  const cajero = await s.operador(s.coop);
  const esperado = { saldoCentavos: 100, gastadoHoyCentavos: 0, topeDiarioCentavos: null };
  assert.deepEqual(await s.ledger.saldo({ actor: { tipo: 'TUTOR', tutorId: M(s.tutor) }, cooperativaId: M(s.coop), estudianteId: M(s.alumno) }), esperado);
  assert.deepEqual(await s.ledger.saldo({ actor: { tipo: 'OPERADOR', operadorId: M(cajero) }, cooperativaId: M(s.coop), estudianteId: M(s.alumno) }), esperado);
  assert.equal(await rechazo(comoTutor(s, { cooperativaId: M(s.hermana) })), 'ErrorNoAutorizado', 'mayúsculas no abren otra cooperativa');
}));

test('entrada inválida: 400 antes de tocar la base', () => isolated(async (s) => {
  for (const entrada of [null, { cooperativaId: s.coop, estudianteId: s.alumno }, { actor: { tipo: 'ADMIN', operadorId: s.tutor }, cooperativaId: s.coop, estudianteId: s.alumno },
    { actor: { tipo: 'TUTOR', tutorId: 'x' }, cooperativaId: s.coop, estudianteId: s.alumno },
    { actor: { tipo: 'TUTOR', tutorId: s.tutor }, cooperativaId: 7, estudianteId: s.alumno },
    { actor: { tipo: 'TUTOR', tutorId: s.tutor }, cooperativaId: s.coop, estudianteId: "' OR 1=1 --" }]) {
    await assert.rejects(s.ledger.saldo(entrada), ErrorEntrada, JSON.stringify(entrada));
  }
}));

test('concurrencia: una lectura que espera a una revocación en curso no devuelve saldo', () => isolated(async (s) => {
  await acreditar(s, 100);
  const revoca = new pg.Client({ connectionString: s.url.toString() });
  await revoca.connect();
  try {
    await revoca.query(`SET search_path TO ${s.schema}, pg_catalog`);
    // Revocación que se deshace: la lectura espera y luego sí lee.
    await revoca.query('BEGIN');
    await revoca.query('UPDATE tutor_estudiante SET revocado_en=now() WHERE id=$1', [s.vinculo]);
    let lectura = comoTutor(s);
    let estado = 'pendiente';
    lectura.then(() => { estado = 'listo'; }, () => { estado = 'listo'; });
    await esperar(300);
    assert.equal(estado, 'pendiente', 'la lectura espera el bloqueo del vínculo (FOR SHARE)');
    await revoca.query('ROLLBACK');
    assert.equal((await lectura).saldoCentavos, 100);

    // Revocación que se confirma mientras la lectura espera: 403 sin datos.
    await revoca.query('BEGIN');
    await revoca.query('UPDATE tutor_estudiante SET revocado_en=now() WHERE id=$1', [s.vinculo]);
    lectura = comoTutor(s);
    estado = 'pendiente';
    lectura.then(() => { estado = 'listo'; }, () => { estado = 'listo'; });
    await esperar(300);
    assert.equal(estado, 'pendiente');
    await revoca.query('COMMIT');
    await assert.rejects(lectura, ErrorNoAutorizado);

    // Y al revés: una lectura que ya tomó el vínculo con FOR SHARE hace esperar a la revocación.
    const v2 = (await s.uno('INSERT INTO tutor_estudiante(tutor_id,estudiante_id) VALUES ($1,$2) RETURNING id', [s.tutor, s.alumno])).id;
    let soltar;
    const autorizada = new Promise((listo) => {
      lectura = crearSaldo(conPausa(s.pool, () => { listo(); return new Promise((r) => { soltar = r; }); }))
        .saldo({ actor: { tipo: 'TUTOR', tutorId: s.tutor }, cooperativaId: s.coop, estudianteId: s.alumno });
    });
    await autorizada; // la lectura ya pasó la autorización y retiene el bloqueo
    const revocacion = revoca.query('UPDATE tutor_estudiante SET revocado_en=now() WHERE id=$1', [v2]);
    let revocada = false;
    revocacion.then(() => { revocada = true; }, () => { revocada = true; });
    await esperar(300);
    assert.equal(revocada, false, 'la revocación espera a la lectura en curso');
    soltar();
    assert.equal((await lectura).saldoCentavos, 100, 'la lectura autorizada termina con su saldo');
    await revocacion;
    assert.equal(await rechazo(comoTutor(s)), 'ErrorNoAutorizado', 'después de revocar, nunca más saldo');
  } finally {
    await revoca.query('ROLLBACK').catch(() => {});
    await revoca.end();
  }
}));

test('reloj de cobro: un reverso libera el día original y la espera incluye una compra de la siguiente fecha CDMX', () => isolated(async (s) => {
  await acreditar(s, 2000);
  const { ayer, hoy, manana } = await s.uno(`WITH dia AS (
    SELECT date_trunc('day', now() AT TIME ZONE 'America/Mexico_City') AS inicio)
    SELECT (inicio - interval '1 minute') AT TIME ZONE 'America/Mexico_City' AS ayer,
           inicio AT TIME ZONE 'America/Mexico_City' AS hoy,
           (inicio + interval '1 day') AT TIME ZONE 'America/Mexico_City' AS manana FROM dia`);
  await compra(s, 300, { creadaEn: ayer, reversoEn: hoy });
  await compra(s, 500, { creadaEn: hoy });
  const lector = await s.pool.connect();
  try {
    await lector.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const gasto = async () => Number((await lector.query(sqlGastadoHoy('now()'), [s.alumno, s.coop])).rows[0].coalesce);
    assert.equal(await gasto(), 500);
    // El reloj del lector sigue en el día original mientras otra conexión confirma la venta.
    await compra(s, 100, { creadaEn: manana });
    assert.equal(await gasto(), 600);
  } finally {
    await lector.query('ROLLBACK');
    lector.release();
  }
}));
