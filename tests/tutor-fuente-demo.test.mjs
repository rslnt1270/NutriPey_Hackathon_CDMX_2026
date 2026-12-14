import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ErrorEntrada, ErrorNoAutorizado } from '../src/server/ledger/index.ts';
import {
  INACTIVIDAD_DEMO_MS, MAX_RECARGAS_DEMO, MAX_VISITANTES_DEMO, VIGENCIA_QR_DEMO_MS, crearFuenteDemo, crearRegistroDemo, fuenteTutor,
} from '../app/(tutor)/_datos/fuente.ts';
import { CONSULTA_TRAS_VENCER_MS, aplicarConsulta, mxn, sigueAbierta } from '../app/(tutor)/tutor/estado.ts';
import { conFuente } from '../app/(tutor)/tutor/resultado.ts';

// #14: fuente simulada y reglas del panel del tutor. No toca PostgreSQL ni pey.
const reloj = () => { let t = Date.parse('2026-12-09T15:00:00Z'); return { ahora: () => t, avanzar: (ms) => { t += ms; } }; };

test('sin NUTRIPEY_MODO_DEMO=1 o sin sesión demo no hay fuente (no hay fixtures en producción)', () => {
  const previo = process.env.NUTRIPEY_MODO_DEMO;
  try {
    delete process.env.NUTRIPEY_MODO_DEMO;
    assert.equal(fuenteTutor(randomUUID()), null);
    process.env.NUTRIPEY_MODO_DEMO = 'true';
    assert.equal(fuenteTutor(randomUUID()), null, 'solo el valor exacto 1 activa la demo');
    process.env.NUTRIPEY_MODO_DEMO = '1';
    assert.equal(fuenteTutor(null), null);
    assert.equal(fuenteTutor(randomUUID())?.simulada, true);
  } finally {
    if (previo === undefined) delete process.env.NUTRIPEY_MODO_DEMO; else process.env.NUTRIPEY_MODO_DEMO = previo;
  }
});

test('alumnos ficticios: solo iniciales y grupo', async () => {
  const alumnos = await crearFuenteDemo().alumnos();
  assert.ok(alumnos.length >= 2);
  for (const a of alumnos) assert.deepEqual(Object.keys(a).sort(), ['cooperativaId', 'estudianteId', 'gradoGrupo', 'iniciales']);
});

test('recarga: QR pendiente, pago simulado acredita una sola vez', async () => {
  const r = reloj();
  const f = crearFuenteDemo(r.ahora);
  const [a] = await f.alumnos();
  const antes = (await f.saldo(a)).saldoCentavos;
  const qr = await f.crearRecargaQr({ ...a, montoCentavos: 10_000 });
  assert.equal(qr.ok, true);
  assert.equal(qr.expiraEn, new Date(r.ahora() + VIGENCIA_QR_DEMO_MS).toISOString());
  const pendiente = await f.consultarRecarga({ recargaId: qr.recargaId });
  assert.equal(pendiente.estado, 'PENDIENTE');
  assert.equal(pendiente.expiraEn, qr.expiraEn, 'la vigencia devuelta es la aplicada');
  assert.equal((await f.saldo(a)).saldoCentavos, antes, 'generar el QR no acredita');
  assert.equal((await f.simularPago({ recargaId: qr.recargaId })).estado, 'PAGADA');
  assert.equal((await f.saldo(a)).saldoCentavos, antes + 10_000);
  await assert.rejects(f.simularPago({ recargaId: qr.recargaId }), ErrorEntrada);
  assert.equal((await f.saldo(a)).saldoCentavos, antes + 10_000, 'un segundo pago no vuelve a acreditar');
});

test('recarga vencida no se puede pagar', async () => {
  const r = reloj();
  const f = crearFuenteDemo(r.ahora);
  const [a] = await f.alumnos();
  const qr = await f.crearRecargaQr({ ...a, montoCentavos: 5_000 });
  let t = 0; // reloj que avanza 1 ms por lectura; pago en el instante exacto del vencimiento (contrato §3: pagadoEn <= expira_en)
  const borde = crearFuenteDemo(() => t++), q = await borde.crearRecargaQr({ ...a, montoCentavos: 5_000 }); t = Date.parse(q.expiraEn);
  assert.equal((await borde.simularPago({ recargaId: q.recargaId })).pagadaEn, q.expiraEn, 'se acepta y se registra en ese mismo instante');
  r.avanzar(VIGENCIA_QR_DEMO_MS + 1); // 1 ms después del vencimiento ya no
  assert.equal((await f.consultarRecarga({ recargaId: qr.recargaId })).estado, 'EXPIRADA');
  await assert.rejects(f.simularPago({ recargaId: qr.recargaId }), ErrorEntrada);
});

test('montos inválidos y alumno ajeno se rechazan como en el contrato', async () => {
  const f = crearFuenteDemo();
  const [a] = await f.alumnos();
  for (const monto of [0, -1, 1.5, '100', 1_000_001, 2 ** 53]) {
    await assert.rejects(f.crearRecargaQr({ ...a, montoCentavos: monto }), ErrorEntrada, `monto ${monto}`);
  }
  const ajeno = { ...a, estudianteId: '00000000-0000-4000-8000-0000000000ff' };
  await assert.rejects(f.saldo(ajeno), ErrorNoAutorizado);
  await assert.rejects(f.crearRecargaQr({ ...ajeno, montoCentavos: 100 }), ErrorNoAutorizado);
  await assert.rejects(f.saldo({ ...a, cooperativaId: '00000000-0000-4000-8000-0000000000c2' }), ErrorNoAutorizado);
  await assert.rejects(f.consultarRecarga({ recargaId: randomUUID() }), ErrorNoAutorizado, 'UUID válido inexistente');
  for (const recargaId of ['no-existe', '', 7, null]) {
    await assert.rejects(f.consultarRecarga({ recargaId }), (e) => e instanceof ErrorEntrada && e.campo === 'recargaId');
    await assert.rejects(f.simularPago({ recargaId }), (e) => e instanceof ErrorEntrada && e.campo === 'recargaId');
  }
});

test('visitantes aislados: nadie consulta ni paga la recarga existente de otro', async () => {
  const registro = crearRegistroDemo();
  const uno = registro.fuente(randomUUID());
  const otro = registro.fuente(randomUUID());
  const [a] = await uno.alumnos();
  const qr = await uno.crearRecargaQr({ ...a, montoCentavos: 10_000 });
  await assert.rejects(otro.consultarRecarga({ recargaId: qr.recargaId }), ErrorNoAutorizado);
  await assert.rejects(otro.simularPago({ recargaId: qr.recargaId }), ErrorNoAutorizado);
  const saldoOtro = (await otro.saldo(a)).saldoCentavos;
  await uno.simularPago({ recargaId: qr.recargaId });
  assert.equal((await otro.saldo(a)).saldoCentavos, saldoOtro, 'el pago de un visitante no cambia el saldo de otro');
});

test('memoria acotada: visitantes inactivos y recargas antiguas se descartan', async () => {
  const r = reloj();
  const registro = crearRegistroDemo(r.ahora);
  const id = randomUUID();
  const f = registro.fuente(id);
  assert.equal(registro.fuente(id), f, 'la misma sesión conserva su estado');
  for (let i = 0; i < MAX_VISITANTES_DEMO + 5; i++) registro.fuente(randomUUID());
  assert.equal(registro.tamano, MAX_VISITANTES_DEMO);
  r.avanzar(INACTIVIDAD_DEMO_MS);
  registro.fuente(id);
  assert.equal(registro.tamano, 1, 'los inactivos se descartan');

  const [a] = await f.alumnos();
  const primera = await f.crearRecargaQr({ ...a, montoCentavos: 100 });
  for (let i = 0; i < MAX_RECARGAS_DEMO; i++) await f.crearRecargaQr({ ...a, montoCentavos: 100 });
  await assert.rejects(f.consultarRecarga({ recargaId: primera.recargaId }), ErrorNoAutorizado);
});

test('panel: respuestas de otra recarga o atrasadas no cambian lo mostrado', () => {
  const base = { recargaId: 'r1', montoCentavos: 100, expiraEn: '2026-12-09T15:10:00.000Z', pagadaEn: null };
  const pendiente = { ...base, estado: 'PENDIENTE' };
  const pagada = { ...base, estado: 'PAGADA', pagadaEn: '2026-12-09T15:01:00.000Z' };
  assert.equal(aplicarConsulta(pendiente, pagada), pagada);
  assert.equal(aplicarConsulta(pagada, pendiente), pagada, 'una consulta tardía no "despaga"');
  assert.equal(aplicarConsulta(pendiente, { ...pagada, recargaId: 'r2' }), pendiente, 'otra recarga se ignora');
  assert.equal(aplicarConsulta(null, pagada), null, 'tras cambiar de alumno no reaparece');
  const revision = { ...base, estado: 'REVISION' };
  assert.equal(aplicarConsulta({ ...base, estado: 'EXPIRADA' }, revision), revision, 'pago tardío pasa a revisión');
  assert.equal(aplicarConsulta(revision, pagada), pagada);
  assert.equal(aplicarConsulta({ ...base, estado: 'EXPIRADA' }, pagada), pagada, 'pago a tiempo acreditado tras vencer');
  assert.deepEqual(['PENDIENTE', 'REVISION', 'EXPIRADA', 'PAGADA'].map((e) => sigueAbierta(e, 0)), [true, true, true, false]);
  assert.equal(sigueAbierta('EXPIRADA', 3 * 60 * 60_000), false, 'horas después de vencer ya no se consulta');
  assert.equal(sigueAbierta('EXPIRADA', CONSULTA_TRAS_VENCER_MS - 1), true, 'EXPIRADA se sigue consultando un rato');
  assert.equal(sigueAbierta('EXPIRADA', CONSULTA_TRAS_VENCER_MS), false, 'y luego se deja de consultar');
});

test('panel: montos en pesos sin punto flotante', () => assert.deepEqual([0, 1, 1050, 20_000, 123_456_789].map(mxn), ['$0.00', '$0.01', '$10.50', '$200.00', '$1,234,567.89']));

test('acciones: el error público lleva código y, en ENTRADA_INVALIDA, el campo', async () => {
  const f = crearFuenteDemo();
  const [a] = await f.alumnos();
  // Mismo camino que generarRecarga(ref, 1.5), sin la cookie de Next.
  assert.deepEqual(await conFuente(f, (x) => x.crearRecargaQr({ ...a, montoCentavos: 1.5 })), { ok: false, error: 'ENTRADA_INVALIDA', campo: 'montoCentavos' });
  assert.deepEqual(await conFuente(f, (x) => x.consultarRecarga({ recargaId: 'no-existe' })), { ok: false, error: 'ENTRADA_INVALIDA', campo: 'recargaId' });
  assert.deepEqual(await conFuente(f, (x) => x.saldo({ ...a, estudianteId: randomUUID() })), { ok: false, error: 'NO_AUTORIZADO' });
  assert.deepEqual(await conFuente(f, () => { throw new Error('Alumno Fulano'); }), { ok: false, error: 'INTERNO' }, 'sin detalles');
  assert.deepEqual(await conFuente(null, (x) => x.alumnos()), { ok: false, error: 'SIN_SESION' });
});
