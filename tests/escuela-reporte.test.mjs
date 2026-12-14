import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agregar, pesos, porcentaje } from '../app/(escuela)/escuela/reporte.ts';
import { CATEGORIAS, MOVIMIENTOS_DEMO } from '../app/(escuela)/_datos/fuente.ts';

// #152: reporte simulado de la escuela.
test('datos de la demo: ventas $15.00, rechazados $0.00, recargas $20.00', () => {
  const r = agregar(MOVIMIENTOS_DEMO, CATEGORIAS);
  assert.equal(r.ventasCentavos, 1_500);
  assert.equal(r.rechazadosCentavos, 0);
  assert.equal(r.rechazos, 1, 'el rechazo cuenta como intento, no como dinero');
  assert.equal(r.recargasCentavos, 2_000);
  assert.deepEqual(r.categorias[0], { categoria: 'Fruta', ventas: 1, centavos: 1_500 });
  assert.equal(r.categorias.reduce((s, c) => s + c.centavos, 0), r.ventasCentavos);
  assert.deepEqual([pesos(r.ventasCentavos), pesos(r.rechazadosCentavos), pesos(r.recargasCentavos)], ['$15.00', '$0.00', '$20.00']);
});

test('orden por monto descendente y empate por nombre; categoría desconocida se incluye', () => {
  const r = agregar([
    { tipo: 'venta', categoria: 'Agua', centavos: 500 },
    { tipo: 'venta', categoria: 'Snack', centavos: 900 },
  ], ['Fruta', 'Agua', 'Bebidas']);
  assert.deepEqual(r.categorias.map((c) => c.categoria), ['Snack', 'Agua', 'Bebidas', 'Fruta']);
});

test('formato de pesos y porcentaje; centavos inválidos se rechazan', () => {
  assert.equal(pesos(5), '$0.05');
  assert.equal(pesos(123_456), '$1,234.56');
  assert.equal(porcentaje(1_500, 1_500), 100);
  assert.equal(porcentaje(0, 0), 0);
  for (const malo of [1.5, -1, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => pesos(malo), RangeError);
    assert.throws(() => agregar([{ tipo: 'recarga', centavos: malo }], []), RangeError);
  }
});

test('dos importes válidos cuyo acumulado excede el entero seguro fallan al agregar, no al formatear', () => {
  const mitad = Number.MAX_SAFE_INTEGER - 1;
  for (const mov of [{ tipo: 'recarga', centavos: mitad }, { tipo: 'venta', categoria: 'Fruta', centavos: mitad }]) {
    assert.throws(() => agregar([mov, mov], ['Fruta']), RangeError);
  }
});
