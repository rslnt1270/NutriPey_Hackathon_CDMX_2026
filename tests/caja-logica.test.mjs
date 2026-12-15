import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cobrarSimulado, comprobanteActual, estadoInicial, evaluarRegla, mxn, reducir, totalCentavos } from '../app/(pos)/caja/logica.ts';
import { ALUMNO_DEMO, PRODUCTOS } from '../app/(pos)/_datos/fuente.ts';

const aplicar = (e, ...acciones) => acciones.reduce((s, a) => reducir(s, typeof a === 'string' ? { tipo: a } : a), e);
const add = (id) => ({ tipo: 'agregar', id });
const inicio = () => estadoInicial(ALUMNO_DEMO.saldoCentavos);

test('datos en centavos enteros y alumno solo con iniciales', () => {
  assert.ok(PRODUCTOS.every((p) => Number.isInteger(p.precioCentavos)));
  assert.equal(ALUMNO_DEMO.saldoCentavos, 6_500);
  assert.match(ALUMNO_DEMO.iniciales, /^[A-ZÁÉÍÓÚÑ]\. [A-ZÁÉÍÓÚÑ]\.$/u);
});

test('mandarina + plátano = 1500, aprobado, saldo 5000 y un comprobante', () => {
  const e = aplicar(inicio(), add('mandarina'), add('platano'), 'cobrar', 'pulsera', 'resolver');
  assert.equal(totalCentavos(e.pedido), 1_500);
  assert.equal(e.fase, 'aprobado');
  assert.equal(e.saldoCentavos, 5_000);
  assert.equal(e.comprobantes.length, 1);
});

test('doble toque no cobra dos veces; misma llave tampoco', () => {
  const e = aplicar(inicio(), add('mandarina'), 'cobrar', 'cobrar', 'pulsera', 'pulsera', 'resolver', 'resolver');
  assert.equal(e.saldoCentavos, 5_800);
  assert.equal(e.comprobantes.length, 1);
  const otra = cobrarSimulado(e, e.comprobantes[0].llave);
  assert.equal(otra.saldoCentavos, 5_800);
  assert.equal(otra.comprobantes.length, 1);
});

test('jugo: rechazado por regla, sin cargo, pedido conservado, se puede retirar y reintentar', () => {
  let e = aplicar(inicio(), add('mandarina'), add('jugo'), 'cobrar', 'pulsera', 'resolver');
  assert.equal(e.fase, 'rechazado');
  assert.deepEqual(e.rechazo, { regla: 'sin_bebidas_azucaradas', productoId: 'jugo' });
  assert.equal(e.saldoCentavos, 6_500);
  assert.equal(e.comprobantes.length, 0);
  assert.deepEqual(e.pedido, { mandarina: 1, jugo: 1 });
  e = aplicar(e, { tipo: 'quitar', id: 'jugo' }, 'cobrar', 'pulsera', 'resolver');
  assert.equal(e.fase, 'aprobado');
  assert.equal(e.saldoCentavos, 5_800);
});

test('regla, saldo insuficiente y pedido vacío', () => {
  assert.equal(evaluarRegla({ mandarina: 2 }), null);
  assert.equal(aplicar(estadoInicial(500), add('mandarina'), 'cobrar', 'pulsera', 'resolver').fase, 'rechazado');
  assert.equal(aplicar(inicio(), 'cobrar').fase, 'lista');
});

test('no se edita el pedido mientras se cobra; formato a pesos solo al mostrar', () => {
  const e = aplicar(inicio(), add('mandarina'), 'cobrar', add('agua'));
  assert.deepEqual(e.pedido, { mandarina: 1 });
  assert.equal(mxn(1_500), '$15.00');
  assert.equal(mxn(5), '$0.05');
});

test('repetir la llave de la primera venta muestra su comprobante, no el de la segunda', () => {
  let e = aplicar(inicio(), add('mandarina'), 'cobrar', 'pulsera', 'resolver', 'nuevo', add('agua'), 'cobrar', 'pulsera', 'resolver');
  assert.equal(e.comprobantes.length, 2);
  const [primera, segunda] = e.comprobantes;
  assert.equal(comprobanteActual(e).llave, segunda.llave);
  const repetida = cobrarSimulado({ ...e, llave: primera.llave }, primera.llave);
  assert.equal(repetida.saldoCentavos, e.saldoCentavos);
  assert.equal(repetida.comprobantes.length, 2);
  assert.deepEqual(comprobanteActual(repetida), primera);
});

test('rechazo por saldo: no hay cobro posible hasta editar el pedido, y editar vuelve a «lista»', () => {
  let e = aplicar(estadoInicial(500), add('mandarina'), 'cobrar', 'pulsera', 'resolver');
  assert.equal(e.fase, 'rechazado');
  assert.equal(e.rechazo, null);
  assert.equal(reducir(e, { tipo: 'cobrar' }), e); // pulsar «cobrar» en rechazado no hace nada: la interfaz no lo ofrece
  e = aplicar(e, { tipo: 'quitar', id: 'mandarina' });
  assert.equal(e.fase, 'lista');
});
