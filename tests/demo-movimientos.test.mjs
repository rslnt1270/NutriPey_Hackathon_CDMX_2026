import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLAVE, leer, registrar, reiniciar } from '../src/lib/demo/movimientos.ts';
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

test('#155: una venta aprobada y un rechazo en Caja llegan al reporte de Escuela; reiniciar vuelve a la base', () => {
  const a = almacen();
  const venta = aplicar(estadoInicial(6_500), add('manzana'), add('manzana'), 'cobrar', 'pulsera', 'resolver');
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
