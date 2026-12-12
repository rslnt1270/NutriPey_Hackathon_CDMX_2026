import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { crearImagenQr } from '../app/(tutor)/tutor/imagen-qr.ts';

test('genera una imagen GIF local con margen de cuatro módulos', () => {
  const imagen = crearImagenQr('demo');
  assert.match(imagen, /^data:image\/gif;base64,/);
  const gif = Buffer.from(imagen.split(',')[1], 'base64');
  assert.equal(gif.toString('ascii', 0, 3), 'GIF');
  // QR versión 1 de 21 módulos más 4 a cada lado, a 6 píxeles por módulo.
  assert.equal(gif.readUInt16LE(6), 174);
  assert.equal(gif.readUInt16LE(8), 174);
});

test('conserva diferencias UTF-8 y admite el máximo de bytes', () => {
  assert.notEqual(crearImagenQr('ā'), crearImagenQr('\u0001'));
  assert.ok(crearImagenQr('a'.repeat(2331)));
  assert.equal(crearImagenQr(''), null);
  assert.equal(crearImagenQr('a'.repeat(2332)), null);
  assert.equal(crearImagenQr('é'.repeat(1166)), null);
});
