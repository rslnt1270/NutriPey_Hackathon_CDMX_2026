import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actualizarLecturaSaldo, lecturaInicial } from '../app/(tutor)/tutor/lectura-saldo.ts';
import { MONTOS_CENTAVOS, MONTO_INICIAL, consultarPaso, enExclusiva, errorDefinitivo, mostrarRecuadroQr, sigueVigente } from '../app/(tutor)/tutor/decisiones.ts';
import { CONSULTA_TRAS_VENCER_MS } from '../app/(tutor)/tutor/estado.ts';

// #14: decisiones del panel del tutor (revisión de Codex de #95).
test('montos de RF-01: $20, $50, $100 y $200 en centavos enteros', () => {
  assert.deepEqual([...MONTOS_CENTAVOS], [2_000, 5_000, 10_000, 20_000]);
  assert.ok(MONTOS_CENTAVOS.includes(MONTO_INICIAL));
  assert.ok(MONTOS_CENTAVOS.every(Number.isSafeInteger));
});

test('error de consulta: definitivos detienen; transitorios permiten reintentar', () => {
  for (const c of ['NO_AUTORIZADO', 'ENTRADA_INVALIDA', 'SIN_SESION']) assert.equal(errorDefinitivo(c), true, c);
  for (const c of ['RED', 'REINTENTAR', 'INTERNO', 'DESCONOCIDO']) assert.equal(errorDefinitivo(c), false, c);
});

test('respuesta tardía: solo se muestra si sigue vigente la selección, el alumno y la recarga', () => {
  const a = { seleccion: 1, alumno: 'A', recarga: 'r1' };
  assert.equal(sigueVigente(a, { ...a }), true);
  assert.equal(sigueVigente(a, { seleccion: 2, alumno: 'B', recarga: null }), false, 'error de A no aparece bajo B');
  assert.equal(sigueVigente(a, { ...a, recarga: 'r2' }), false, 'ni bajo un QR nuevo del mismo alumno');
  assert.equal(sigueVigente(a, { ...a, recarga: null }), false);
  assert.equal(sigueVigente(a, { ...a, seleccion: 3 }), false, 'A → B → A: la primera A ya no es vigente');
});

// Flujo del seguimiento con respuestas controladas: la vigencia cambia MIENTRAS la consulta está en curso.
const T0 = Date.parse('2026-12-12T15:00:00Z');
const consulta = (estado, extra = {}) => ({ recargaId: 'r1', estado, montoCentavos: 10_000, expiraEn: new Date(T0 + 600_000).toISOString(), pagadaEn: null, ...extra });
const controlada = () => { let fin; return { pedir: () => new Promise((r) => { fin = r; }), responder: (v) => fin(v) }; };

test('seguimiento: un error transitorio detiene y el reintento recupera', async () => {
  const v = { seleccion: 1, alumno: 'A', recarga: 'r1' };
  const falla = await consultarPaso(async () => ({ ok: false, error: 'RED' }), v, () => v, () => T0);
  assert.deepEqual(falla, { tipo: 'falla', codigo: 'RED' });
  assert.equal(errorDefinitivo(falla.codigo), false, 'se ofrece «Reintentar consulta»');
  const ok = await consultarPaso(async () => ({ ok: true, valor: consulta('PENDIENTE') }), v, () => v, () => T0);
  assert.deepEqual(ok, { tipo: 'aplicar', consulta: consulta('PENDIENTE'), seguir: true, releerSaldo: false });
});

test('seguimiento: un error o un éxito tardío de un QR descartado no toca el flujo nuevo', async () => {
  for (const [cambio, respuesta] of [
    [{ seleccion: 2, alumno: 'B', recarga: null }, { ok: false, error: 'INTERNO' }],
    [{ seleccion: 1, alumno: 'A', recarga: null }, { ok: false, error: 'NO_AUTORIZADO' }], // «Generar QR» de nuevo
    [{ seleccion: 3, alumno: 'A', recarga: 'r1' }, { ok: true, valor: consulta('PAGADA') }], // A → B → A
  ]) {
    let vigente = { seleccion: 1, alumno: 'A', recarga: 'r1' };
    const c = controlada();
    const paso = consultarPaso(c.pedir, vigente, () => vigente, () => T0);
    vigente = cambio; // el tutor cambia de alumno o de QR antes de que llegue la respuesta
    c.responder(respuesta);
    assert.deepEqual(await paso, { tipo: 'descartar' }, JSON.stringify(cambio));
  }
});

test('seguimiento: PAGADA relee el saldo y una EXPIRADA se deja de consultar al cerrar la ventana', async () => {
  const v = { seleccion: 1, alumno: 'A', recarga: 'r1' };
  const pagada = await consultarPaso(async () => ({ ok: true, valor: consulta('PAGADA') }), v, () => v, () => T0);
  assert.deepEqual([pagada.releerSaldo, pagada.seguir], [true, false]);
  const vence = T0 + 600_000;
  const dentro = await consultarPaso(async () => ({ ok: true, valor: consulta('EXPIRADA') }), v, () => v, () => vence + CONSULTA_TRAS_VENCER_MS - 1);
  const fuera = await consultarPaso(async () => ({ ok: true, valor: consulta('EXPIRADA') }), v, () => v, () => vence + CONSULTA_TRAS_VENCER_MS);
  assert.deepEqual([dentro.seguir, fuera.seguir], [true, false]);
});

test('sesión demo: dos pestañas sin cookie comparten la primera sesión si la carga va en exclusiva', async () => {
  // Navegador simulado: la respuesta fija la cookie; el servidor solo crea sesión si la petición no trae cookie.
  const escenario = async (locks) => {
    let cookie = null; let n = 0;
    const cargar = async () => { const enviada = cookie; await new Promise((r) => setTimeout(r, 5)); return (cookie = enviada ?? `S${++n}`); };
    return Promise.all([enExclusiva('x', cargar, locks), enExclusiva('x', cargar, locks)]);
  };
  let cola = Promise.resolve();
  const locks = { request: (_n, fn) => (cola = cola.then(fn)) };
  assert.deepEqual(await escenario(locks), ['S1', 'S1'], 'el QR de la primera pestaña sigue consultable');
  assert.deepEqual(await escenario(null), ['S1', 'S2'], 'sin exclusión cada pestaña crea su sesión: la carrera que se evita');
});

test('saldo tras la acreditación: el error reemplaza el importe y el reintento recupera el saldo', () => {
  const saldoOriginal = { saldoCentavos: 4500, gastadoHoyCentavos: 1500, topeDiarioCentavos: 5000 };
  const inicio = actualizarLecturaSaldo(lecturaInicial, { tipo: 'inicio', id: 1 });
  const original = actualizarLecturaSaldo(inicio, { tipo: 'fin', id: 1, resultado: { ok: true, valor: saldoOriginal } });
  const refresco = actualizarLecturaSaldo(original, { tipo: 'inicio', id: 2 });
  assert.deepEqual(refresco, { estado: 'cargando', id: 2 });

  const fallo = actualizarLecturaSaldo(refresco, { tipo: 'fin', id: 2, resultado: { ok: false, error: 'RED' } });
  assert.deepEqual(fallo, { estado: 'error', id: 2, codigo: 'RED' });
  const reintento = actualizarLecturaSaldo(fallo, { tipo: 'inicio', id: 3 });
  const saldoActual = { ...saldoOriginal, saldoCentavos: 6500 };
  const confirmado = actualizarLecturaSaldo(reintento, { tipo: 'fin', id: 3, resultado: { ok: true, valor: saldoActual } });
  assert.deepEqual(confirmado, { estado: 'disponible', id: 3, saldo: saldoActual });
  assert.equal(actualizarLecturaSaldo(confirmado, { tipo: 'fin', id: 1, resultado: { ok: true, valor: saldoOriginal } }), confirmado);
  assert.equal(actualizarLecturaSaldo(confirmado, { tipo: 'fin', id: 2, resultado: { ok: false, error: 'RED' } }), confirmado);
});

// #160: tras pagar, vencer o pasar a revisión no queda un recuadro vacío.
test('recuadro del QR: solo con recarga PENDIENTE y código', () => {
  assert.equal(mostrarRecuadroQr('PENDIENTE', 'DEMO-NUTRIPEY-1'), true);
  for (const e of ['PAGADA', 'EXPIRADA', 'REVISION', undefined]) assert.equal(mostrarRecuadroQr(e, 'DEMO-NUTRIPEY-1'), false, String(e));
  assert.equal(mostrarRecuadroQr('PENDIENTE', null), false, 'sin código no hay recuadro');
  assert.equal(mostrarRecuadroQr('PENDIENTE', ''), false);
});
