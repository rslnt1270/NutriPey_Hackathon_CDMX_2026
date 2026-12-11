import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MONTOS_CENTAVOS, MONTO_INICIAL, errorDefinitivo, sigueVigente } from '../app/(tutor)/tutor/decisiones.ts';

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

test('respuesta tardía: solo se muestra si siguen vigentes el alumno y la recarga', () => {
  const a = { alumno: 'A', recarga: 'r1' };
  assert.equal(sigueVigente(a, { alumno: 'A', recarga: 'r1' }), true);
  assert.equal(sigueVigente(a, { alumno: 'B', recarga: null }), false, 'error de A no aparece bajo B');
  assert.equal(sigueVigente(a, { alumno: 'A', recarga: 'r2' }), false, 'ni bajo un QR nuevo del mismo alumno');
  assert.equal(sigueVigente(a, { alumno: 'A', recarga: null }), false);
});
