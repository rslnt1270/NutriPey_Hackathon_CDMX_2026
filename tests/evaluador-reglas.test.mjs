/* global Buffer, console */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { ErrorCifradoAlergenos, cifrarAlergenos, claveDeEntorno, descifrarAlergenos } from '../src/server/reglas/cifrado.ts';
import { ErrorDatosReglas, MAX_PRODUCTOS, crearEvaluador, evaluarReglas } from '../src/server/reglas/evaluador.ts';
import { evaluadorFijo } from '../src/server/reglas/fixtures.ts';

// #84 (parte de #17): docs/contratos/reglas.md §5 y §7 (Campus). Códigos de alérgeno ficticios (A1, A2...).
const CLAVE = new Uint8Array(randomBytes(32));
const prod = (productoId, extra = {}) => ({ productoId, precioCentavos: 1500, publicable: true, disponible: true, categoria: 'COMIDA_CALIENTE', alergenos: [], ...extra });
const regla = (extra = {}) => ({ alergenosProhibidosCifrado: null, categoriasBloqueadas: [], topeDiarioCentavos: null, ...extra });
const datos = (productos, r = null, consentimientoSaludVigente = true) => ({ productos, regla: r, consentimientoSaludVigente });
const items = (...ids) => ({ items: ids.map((productoId) => ({ productoId, cantidad: 1 })) });
const evaluar = crearEvaluador((c) => descifrarAlergenos(c, CLAVE));
const cifrado = (...codigos) => cifrarAlergenos(codigos, CLAVE);

test('sin regla_tutor: sin bloqueos, precios del servidor y tope nulo', () => {
  const r = evaluar(datos([prod('p1', { precioCentavos: 1200 }), prod('p2', { alergenos: ['A1'] })]), { items: [{ productoId: 'p1', cantidad: 3 }, { productoId: 'p2', cantidad: 1 }] });
  assert.deepEqual(r, { ok: true, topeDiarioCentavos: null, lineas: [
    { productoId: 'p1', cantidad: 3, precioUnitarioCentavos: 1200 }, { productoId: 'p2', cantidad: 1, precioUnitarioCentavos: 1500 }] });
  assert.equal(evaluar(datos([prod('p1')], regla({ topeDiarioCentavos: 5000 })), items('p1')).topeDiarioCentavos, 5000);
  assert.equal(evaluar(datos([prod('p1')], regla({ topeDiarioCentavos: 0 })), items('p1')).topeDiarioCentavos, 0);
});

test('no disponible (inexistente, no publicable o agotado) se revisa antes que las reglas', () => {
  const d = datos([prod('p1', { publicable: false, categoria: 'SNACK' }), prod('p2', { disponible: false }), prod('p3')], regla({ categoriasBloqueadas: ['SNACK'] }));
  assert.deepEqual(evaluar(d, items('p1', 'p2', 'p3', 'otra-coop')), { ok: false, motivo: 'PRODUCTO_NO_DISPONIBLE', productos: ['p1', 'p2', 'otra-coop'] });
});

test('alérgeno prohibido bloquea solo con consentimiento DATOS_SALUD vigente', () => {
  const productos = [prod('p1', { alergenos: ['A1', 'A3'] }), prod('p2', { alergenos: ['A2'] })];
  const r = regla({ alergenosProhibidosCifrado: cifrado('A1') });
  assert.deepEqual(evaluar(datos(productos, r, true), items('p1', 'p2')),
    { ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: ['p1'], reglas: ['ALERGENO'], alergenosParaConteo: ['A1'] });
  let descifrados = 0;
  const contando = crearEvaluador((c) => { descifrados++; return descifrarAlergenos(c, CLAVE); });
  assert.equal(contando(datos(productos, r, false), items('p1', 'p2')).ok, true, 'sin consentimiento no se aplican alérgenos');
  assert.equal(descifrados, 0, 'sin consentimiento ni siquiera se descifran');
});

test('categoría bloqueada bloquea siempre, también sin consentimiento de salud', () => {
  const d = datos([prod('p1', { categoria: 'SNACK' }), prod('p2', { categoria: 'FRUTA' })], regla({ categoriasBloqueadas: ['SNACK'] }), false);
  assert.deepEqual(evaluar(d, items('p1', 'p2')), { ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: ['p1'], reglas: ['CATEGORIA'], alergenosParaConteo: [] });
});

test('varios bloqueos en una sola respuesta; un alérgeno repetido cuenta una vez', () => {
  const d = datos([
    prod('p1', { alergenos: ['A2', 'A1'] }), prod('p2', { alergenos: ['A1'], categoria: 'SNACK' }), prod('p3', { categoria: 'SNACK' }), prod('p4'),
  ], regla({ alergenosProhibidosCifrado: cifrado('A1', 'A2'), categoriasBloqueadas: ['SNACK'] }));
  assert.deepEqual(evaluar(d, items('p4', 'p3', 'p2', 'p1')),
    { ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: ['p3', 'p2', 'p1'], reglas: ['ALERGENO', 'CATEGORIA'], alergenosParaConteo: ['A1', 'A2'] });
});

test('datos corruptos o fuera de tamaño lanzan (Pagos hace rollback), sin códigos en el mensaje', () => {
  const ok = datos([prod('p1')], regla());
  const casos = [
    [datos([prod('p1', { precioCentavos: 0 })]), items('p1')], [datos([prod('p1', { precioCentavos: 1.5 })]), items('p1')],
    [datos([prod('p1', { precioCentavos: '1500' })]), items('p1')], [datos([prod('p1'), prod('p1')]), items('p1')],
    [datos([prod('p1', { alergenos: 'A1' })]), items('p1')], [{ ...ok, consentimientoSaludVigente: 'sí' }, items('p1')],
    [datos([prod('p1')], regla({ topeDiarioCentavos: -1 })), items('p1')], [datos([prod('p1')], regla({ alergenosProhibidosCifrado: 'A1' })), items('p1')],
    [datos(Array.from({ length: MAX_PRODUCTOS + 1 }, (_, i) => prod(`p${i}`))), items('p1')],
    [ok, { items: [] }], [ok, items(...Array.from({ length: 21 }, (_, i) => `p${i}`))], [ok, items('p1', 'p1')],
    [ok, { items: [{ productoId: 'p1', cantidad: 51 }] }], [ok, { items: [{ productoId: 'p1', cantidad: 0 }] }],
  ];
  for (const [d, e] of casos) assert.throws(() => evaluar(d, e), ErrorDatosReglas);
  const roto = datos([prod('p1', { alergenos: ['A1'] })], regla({ alergenosProhibidosCifrado: new Uint8Array([1, 2, 3]) }));
  assert.throws(() => evaluar(roto, items('p1')), (e) => e instanceof ErrorCifradoAlergenos && !/A1/.test(e.message));
});

test('cifrado de alérgenos: ida y vuelta, clave equivocada y dato alterado', () => {
  const c = cifrado('A2', 'A1', 'A1');
  assert.deepEqual(descifrarAlergenos(c, CLAVE), ['A2', 'A1']);
  assert.notDeepEqual(cifrado('A1'), cifrado('A1'), 'IV aleatorio');
  assert.equal(Buffer.from(c).includes('A1'), false, 'el código no viaja en claro');
  assert.throws(() => descifrarAlergenos(c, new Uint8Array(randomBytes(32))), ErrorCifradoAlergenos);
  const alterado = new Uint8Array(c); alterado[alterado.length - 1] ^= 1;
  assert.throws(() => descifrarAlergenos(alterado, CLAVE), ErrorCifradoAlergenos);
  assert.throws(() => cifrarAlergenos(['a1; DROP'], CLAVE), ErrorCifradoAlergenos);
  assert.throws(() => descifrarAlergenos(c, new Uint8Array(16)), ErrorCifradoAlergenos);
});

test('evaluarReglas usa NUTRIPEY_CLAVE_ALERGENOS y sin clave nunca omite la regla', () => {
  const previo = process.env.NUTRIPEY_CLAVE_ALERGENOS;
  const d = datos([prod('p1', { alergenos: ['A1'] })], regla({ alergenosProhibidosCifrado: cifrado('A1') }));
  try {
    delete process.env.NUTRIPEY_CLAVE_ALERGENOS;
    assert.throws(() => claveDeEntorno(), ErrorCifradoAlergenos);
    assert.throws(() => evaluarReglas(d, items('p1')), ErrorCifradoAlergenos, 'sin clave: rollback, no se vende');
    assert.equal(evaluarReglas({ ...d, consentimientoSaludVigente: false }, items('p1')).ok, true, 'sin consentimiento no hace falta la clave');
    process.env.NUTRIPEY_CLAVE_ALERGENOS = Buffer.from(CLAVE).toString('base64');
    assert.equal(evaluarReglas(d, items('p1')).motivo, 'PRODUCTO_BLOQUEADO');
  } finally {
    if (previo === undefined) delete process.env.NUTRIPEY_CLAVE_ALERGENOS; else process.env.NUTRIPEY_CLAVE_ALERGENOS = previo;
  }
});

test('evaluadorFijo: respuestas en orden, registra llamadas y falla si se agotan', () => {
  const ev = evaluadorFijo([{ ok: false, motivo: 'PRODUCTO_NO_DISPONIBLE', productos: ['p1'] }, (d) => ({ ok: true, lineas: [], topeDiarioCentavos: d.regla?.topeDiarioCentavos ?? null })]);
  assert.equal(ev(datos([]), items('p1')).motivo, 'PRODUCTO_NO_DISPONIBLE');
  assert.equal(ev(datos([], regla({ topeDiarioCentavos: 7 })), items('p1')).topeDiarioCentavos, 7);
  assert.equal(ev.llamadas.length, 2);
  assert.throws(() => ev(datos([]), items('p1')), /sin respuestas/);
});

test('arquitectura: reglas sin pg, pool ni valores del ledger; sin async; fixtures solo en pruebas', async () => {
  const dir = 'src/server/reglas';
  for (const f of await readdir(dir)) {
    const src = await readFile(join(dir, f), 'utf8');
    assert.doesNotMatch(src, /from ['"]pg['"]|server\/db|ledger\/db/, `${f} no toca la BD`);
    for (const m of src.matchAll(/^import (?!type )[^;]*from ['"]([^'"]+)['"]/gm)) assert.doesNotMatch(m[1], /ledger/, `${f} solo importa tipos del ledger`);
  }
  assert.doesNotMatch(await readFile(join(dir, 'evaluador.ts'), 'utf8'), /async|await|Promise/);
  for (const raiz of ['src', 'app']) {
    for (const f of await readdir(raiz, { recursive: true })) {
      if (!/\.(ts|tsx)$/.test(f) || f.endsWith('fixtures.ts')) continue;
      assert.doesNotMatch(await readFile(join(raiz, f), 'utf8'), /reglas\/fixtures/, `${raiz}/${f} no importa fixtures`);
    }
  }
});

test('rendimiento: 5 ms p95 con catálogo de 500 productos y 20 partidas (reglas.md §4)', () => {
  const productos = Array.from({ length: MAX_PRODUCTOS }, (_, i) => prod(`p${i}`, { alergenos: [`A${i % 7}`, `A${i % 11}`], categoria: i % 2 ? 'BEBIDA' : 'FRUTA' }));
  const d = datos(productos, regla({ alergenosProhibidosCifrado: cifrado('A90', 'A91'), categoriasBloqueadas: ['SNACK'], topeDiarioCentavos: 5000 }));
  const e = items(...Array.from({ length: 20 }, (_, i) => `p${i * 25}`));
  assert.equal(evaluar(d, e).ok, true);
  const tiempos = [];
  for (let i = 0; i < 1000; i++) { const t = performance.now(); evaluar(d, e); tiempos.push(performance.now() - t); }
  tiempos.sort((a, b) => a - b);
  const p95 = tiempos[Math.floor(tiempos.length * 0.95)];
  console.log(`evaluador p95 = ${p95.toFixed(3)} ms (1000 ejecuciones)`);
  assert.ok(p95 < 5, `p95 ${p95} ms`);
});
