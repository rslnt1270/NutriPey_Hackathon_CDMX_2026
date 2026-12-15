import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLAVE, MAX_CENTAVOS, MAX_MOVIMIENTOS, almacenLocal, leer, registrar, reiniciar } from '../src/lib/demo/movimientos.ts';
import { estadoInicial, movimientosDe, reducir } from '../app/(pos)/caja/logica.ts';
import { agregar } from '../app/(escuela)/escuela/reporte.ts';
import { BASE_VIVA, CATEGORIAS } from '../app/(escuela)/_datos/fuente.ts';

const almacen = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const aplicar = (e, ...as) => as.reduce((s, a) => reducir(s, typeof a === 'string' ? { tipo: a } : a), e);
const add = (id) => ({ tipo: 'agregar', id });

test('#155: datos corruptos o inválidos se ignoran; registrar rechaza importes no enteros', () => {
  const a = almacen();
  assert.deepEqual(leer(a), []);
  a.setItem(CLAVE, '{no es json');
  assert.deepEqual(leer(a), []);
  a.setItem(CLAVE, JSON.stringify([{ tipo: 'venta', categoria: 'Fruta', centavos: 1.5 }]));
  assert.deepEqual(leer(a), []);
  assert.throws(() => registrar(a, [{ tipo: 'recarga', centavos: -1 }]), RangeError);
});

test('#155: funciones puras: una venta aprobada y un rechazo de Caja se agregan en el reporte al reporte de Escuela; reiniciar vuelve a la base', () => {
  const a = almacen();
  const venta = aplicar(estadoInicial(6_500), add('mandarina'), add('mandarina'), 'cobrar', 'pulsera', 'resolver');
  assert.deepEqual(movimientosDe(venta), [{ tipo: 'venta', categoria: 'Fruta', centavos: 1_400 }]);
  registrar(a, movimientosDe(venta));
  const jugo = aplicar(estadoInicial(6_500), add('jugo'), 'cobrar', 'pulsera', 'resolver');
  assert.deepEqual(movimientosDe(jugo), [{ tipo: 'rechazo', motivo: 'Sin bebidas azucaradas', centavos: 0 }]);
  registrar(a, movimientosDe(jugo));
  const r = agregar([...BASE_VIVA, ...leer(a)], CATEGORIAS);
  assert.equal(r.ventasCentavos, 1_400);
  assert.equal(r.rechazos, 1);
  assert.equal(r.rechazadosCentavos, 0);
  assert.equal(r.recargasCentavos, 2_000);
  reiniciar(a);
  assert.equal(agregar([...BASE_VIVA, ...leer(a)], CATEGORIAS).ventasCentavos, 0);
});

test('#155: sin cobro cerrado no hay movimientos', () => {
  assert.deepEqual(movimientosDe(estadoInicial(6_500)), []);
});

test('#155: importes y listas fuera de tope se descartan, así que agregar nunca desborda', () => {
  const a = almacen();
  const enorme = { tipo: 'venta', categoria: 'Fruta', centavos: Number.MAX_SAFE_INTEGER - 1 };
  a.setItem(CLAVE, JSON.stringify([enorme, enorme]));
  assert.deepEqual(leer(a), []);
  const tope = { tipo: 'venta', categoria: 'Fruta', centavos: MAX_CENTAVOS };
  a.setItem(CLAVE, JSON.stringify(Array(MAX_MOVIMIENTOS).fill(tope)));
  assert.equal(agregar([...BASE_VIVA, ...leer(a)], CATEGORIAS).ventas, MAX_MOVIMIENTOS);
  assert.throws(() => registrar(a, [tope]), RangeError);
  a.setItem(CLAVE, JSON.stringify([{ tipo: 'venta', categoria: 'x'.repeat(41), centavos: 1 }]));
  assert.deepEqual(leer(a), []);
});

test('#155: con localStorage bloqueado, almacenLocal no lanza', () => {
  const bloqueado = { get localStorage() { throw new Error('SecurityError'); } };
  globalThis.window = bloqueado;
  try {
    const a = almacenLocal();
    assert.equal(a.getItem(CLAVE), null);
    assert.doesNotThrow(() => { a.setItem(CLAVE, '[]'); a.removeItem(CLAVE); });
  } finally { delete globalThis.window; }
});
