import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_MONTO_OPERACION_CENTAVOS, ErrorEntrada, ErrorIdempotencia, ErrorInterno, ErrorNoAutorizado, ErrorReintentable,
  centavosDeBd, respuestaDeError, saldoContableDeBd, validarMontoOperacion,
} from '../src/server/ledger/index.ts';

// Contrato del ledger §1 y §6: montos 1.5, -1, 2^53 y "100" dan 400.
test('validarMontoOperacion acepta enteros 1..tope y rechaza el resto con ErrorEntrada', () => {
  assert.equal(validarMontoOperacion(1), 1);
  assert.equal(validarMontoOperacion(MAX_MONTO_OPERACION_CENTAVOS), 1_000_000);
  for (const malo of [0, -1, 1.5, 2 ** 53, MAX_MONTO_OPERACION_CENTAVOS + 1, '100', '1e3', null, undefined, NaN, Infinity, 10n]) {
    assert.throws(() => validarMontoOperacion(malo), (e) => e instanceof ErrorEntrada && e.campo === 'montoCentavos', String(malo));
  }
  assert.throws(() => validarMontoOperacion(-5, 'total'), (e) => e.campo === 'total');
});

test('centavosDeBd convierte bigint de pg sin redondear y falla fuera de rango', () => {
  assert.equal(centavosDeBd('0'), 0);
  assert.equal(centavosDeBd('1250'), 1250);
  assert.equal(centavosDeBd('9007199254740991'), Number.MAX_SAFE_INTEGER);
  assert.equal(centavosDeBd(42), 42);
  assert.equal(centavosDeBd(7n), 7);
  for (const malo of ['-1', '-300', -5, '9007199254740992', '-9007199254740992', '1.5', '1e3', '', ' 1', 1.5, null, undefined]) {
    assert.throws(() => centavosDeBd(malo), ErrorInterno, String(malo));
  }
  assert.ok(Object.is(centavosDeBd('-0'), 0));
});

test('saldoContableDeBd admite signo solo para cuentas generales y conserva los límites', () => {
  assert.equal(saldoContableDeBd('-300'), -300);
  assert.equal(saldoContableDeBd('-9007199254740991'), Number.MIN_SAFE_INTEGER);
  assert.ok(Object.is(saldoContableDeBd('-0'), 0));
  for (const malo of ['-9007199254740992', '9007199254740992', '1.5', '-1e3', 1.5, null]) {
    assert.throws(() => saldoContableDeBd(malo), ErrorInterno, String(malo));
  }
});

test('respuestaDeError sigue la tabla HTTP del contrato §5 sin filtrar mensajes', () => {
  assert.deepEqual(respuestaDeError(new ErrorEntrada('items')), { status: 400, body: { error: 'ENTRADA_INVALIDA', campo: 'items' } });
  assert.deepEqual(respuestaDeError(new ErrorNoAutorizado()), { status: 403, body: { error: 'NO_AUTORIZADO' } });
  assert.deepEqual(respuestaDeError(new ErrorIdempotencia()), { status: 409, body: { error: 'LLAVE_REUTILIZADA' } });
  const r = respuestaDeError(new ErrorReintentable());
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { error: 'REINTENTAR' });
  assert.ok(r.headers['Retry-After']);
  assert.deepEqual(respuestaDeError(new ErrorInterno('detalle sensible')), { status: 500, body: { error: 'INTERNO' } });
  assert.deepEqual(respuestaDeError(new Error('Alumno Fulano')), { status: 500, body: { error: 'INTERNO' } });
});
