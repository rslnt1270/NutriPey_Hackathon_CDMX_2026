/* global console, Response */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorPey, crearClientePey } from '../src/server/pey/cliente.ts';
import { ErrorPaginacion, recorrerPagosDeCuenta, recorrerPagosDeQr } from '../src/server/pey/conciliacion.ts';

// #16: recorrido paginado de pagos. fetch simulado: nunca se llama a la API real de pey.
function peyFalso(respuestas) {
  const urls = [];
  const fetch = async (url, init) => {
    assert.equal(init.method, 'GET');
    urls.push(url);
    const [status, cuerpo] = respuestas.shift() ?? [500, { error: { type: 'SIN_RESPUESTA_SIMULADA' } }];
    return new Response(JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { urls, cliente: crearClientePey({ apiKey: 'clave-de-prueba', fetch }) };
}
const pago = (id, amount = 0.01, status = 'PAID') => ({ id, status, amount, currency: 'MXN', payableType: 'API_CODI_QR', payableId: 'qr-' + id });
const pagina = (items, nextToken = null) => [200, { items, nextToken }];

async function recolectar(iterable) {
  const pagos = [];
  for await (const p of iterable) pagos.push(p);
  return pagos;
}
async function sinAvisos(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try { return await fn(); } finally { console.warn = warn; }
}

test('cuenta: recorre varias páginas siguiendo nextToken y convierte amount a centavos', async () => {
  const { urls, cliente } = peyFalso([
    pagina([pago('01A', 10.5), pago('01B', 0.01)], 'tok/1'),
    pagina([pago('01C', 1000)], 'tok 2'),
    pagina([pago('01D', 7.25)]),
  ]);
  const pagos = await recolectar(recorrerPagosDeCuenta(cliente, 'ba-1'));
  assert.deepEqual(pagos.map((p) => [p.transaccion.id, p.montoCentavos]), [['01A', 1050], ['01B', 1], ['01C', 100000], ['01D', 725]]);
  assert.equal(pagos[0].transaccion.payableType, 'API_CODI_QR');
  assert.deepEqual(urls, [
    'https://api.pey.mx/transaction/bank-account/ba-1',
    'https://api.pey.mx/transaction/bank-account/ba-1?nextToken=tok%2F1',
    'https://api.pey.mx/transaction/bank-account/ba-1?nextToken=tok%202',
  ]);
});

test('QR: página vacía sin nextToken termina sin pagos; nextToken ausente equivale a null', async () => {
  const vacia = peyFalso([pagina([])]);
  assert.deepEqual(await recolectar(recorrerPagosDeQr(vacia.cliente, 'qr-1')), []);
  assert.deepEqual(vacia.urls, ['https://api.pey.mx/transaction/codi/qr/qr-1']);
  const sinToken = peyFalso([[200, { items: [pago('01P', 5, 'PENDING')] }]]);
  const pagos = await recolectar(recorrerPagosDeQr(sinToken.cliente, 'qr-1'));
  assert.deepEqual(pagos.map((p) => [p.transaccion.status, p.montoCentavos]), [['PENDING', 500]]);
});

test('QR: una página vacía con nextToken sigue a la siguiente', async () => {
  const { urls, cliente } = peyFalso([pagina([], 'tok-a'), pagina([pago('01Q')])]);
  const pagos = await recolectar(recorrerPagosDeQr(cliente, 'qr-2'));
  assert.deepEqual(pagos.map((p) => p.transaccion.id), ['01Q']);
  assert.equal(urls.length, 2);
});

test('tope de páginas: si queda nextToken tras maxPaginas lanza ErrorPaginacion y no pide más', async () => {
  const { urls, cliente } = peyFalso([pagina([pago('01A')], 't1'), pagina([pago('01B')], 't2'), pagina([pago('01C')])]);
  const vistos = [];
  await assert.rejects(async () => {
    for await (const p of recorrerPagosDeCuenta(cliente, 'ba-1', { maxPaginas: 2 })) vistos.push(p.transaccion.id);
  }, (e) => e instanceof ErrorPaginacion && e.paginas === 2 && /más de 2 páginas/.test(e.message));
  assert.deepEqual(vistos, ['01A', '01B']);
  assert.equal(urls.length, 2);
  // Con exactamente maxPaginas páginas el recorrido termina bien.
  const justo = peyFalso([pagina([pago('01A')], 't1'), pagina([pago('01B')])]);
  assert.equal((await recolectar(recorrerPagosDeCuenta(justo.cliente, 'ba-1', { maxPaginas: 2 }))).length, 2);
  await assert.rejects(recorrerPagosDeCuenta(cliente, 'ba-1', { maxPaginas: 0 }).next(), RangeError);
});

test('un nextToken repetido detiene el recorrido en vez de ciclar', async () => {
  const { urls, cliente } = peyFalso([pagina([pago('01A')], 'mismo'), pagina([pago('01B')], 'mismo'), pagina([])]);
  await assert.rejects(recolectar(recorrerPagosDeCuenta(cliente, 'ba-1')), (e) => e instanceof ErrorPaginacion && /repitió/.test(e.message));
  assert.equal(urls.length, 2);
});

test('error HTTP a media paginación: se propaga el ErrorPey con requestId después de lo ya entregado', () => sinAvisos(async () => {
  const { urls, cliente } = peyFalso([
    pagina([pago('01A')], 't1'),
    [503, { error: { message: 'mantenimiento', type: 'SERVICE_UNAVAILABLE', requestId: 'req-9' } }],
  ]);
  const vistos = [];
  await assert.rejects(async () => {
    for await (const p of recorrerPagosDeQr(cliente, 'qr-1')) vistos.push(p.transaccion.id);
  }, (e) => e instanceof ErrorPey && e.status === 503 && e.reintentable && e.requestId === 'req-9');
  assert.deepEqual(vistos, ['01A']);
  assert.equal(urls.length, 2);
}));

test('respuesta mal formada es RESPUESTA_INVALIDA; amount no convertible da montoCentavos null', async () => {
  for (const cuerpo of [{ nextToken: null }, { items: [], nextToken: '' }, { items: [], nextToken: 5 }, { items: [{ status: 'PAID', amount: 1 }] }, { items: [{ id: 'x', status: 'OTRO', amount: 1 }] }]) {
    const { cliente } = peyFalso([[200, cuerpo]]);
    await assert.rejects(recolectar(recorrerPagosDeCuenta(cliente, 'ba-1')), (e) => e instanceof ErrorPey && e.tipo === 'RESPUESTA_INVALIDA');
  }
  const { cliente } = peyFalso([pagina([pago('01A', 0.001), pago('01B', -1), pago('01C', '1.00'), pago('01D', 0.1)])]);
  const pagos = await recolectar(recorrerPagosDeCuenta(cliente, 'ba-1'));
  assert.deepEqual(pagos.map((p) => p.montoCentavos), [null, null, null, 10]);
});

test('ids vacíos se rechazan antes de llamar a pey', () => {
  const { urls, cliente } = peyFalso([]);
  assert.throws(() => recorrerPagosDeCuenta(cliente, ''), /bankAccountId obligatorio/);
  assert.throws(() => recorrerPagosDeQr(cliente, ''), /qrId obligatorio/);
  assert.equal(urls.length, 0);
});
