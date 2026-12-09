// Cifrado de los alérgenos prohibidos de `regla_tutor.alergenos_prohibidos_cifrado` (RNF-04).
// Propuesta de formato v1 (el contrato solo exige descifrar en memoria con node:crypto):
//   0x01 | iv (12 bytes) | etiqueta GCM (16 bytes) | texto cifrado de JSON ["código", ...]
// AES-256-GCM con la clave de NUTRIPEY_CLAVE_ALERGENOS (32 bytes en base64). Síncrono y sin I/O.
// Los mensajes de error nunca incluyen códigos de alérgeno.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 0x01;
const IV = 12;
const ETIQUETA = 16;
const CABECERA = 1 + IV + ETIQUETA;
/** Tope de alérgenos por alumno y de tamaño del dato cifrado: acota el costo del evaluador. */
export const MAX_ALERGENOS = 64;
export const MAX_CIFRADO_BYTES = 4096;
const CODIGO = /^[A-Z0-9_-]{1,32}$/;

export class ErrorCifradoAlergenos extends Error {
  constructor(mensaje = 'Alérgenos cifrados inválidos') {
    super(mensaje);
    this.name = 'ErrorCifradoAlergenos';
  }
}

function validarClave(clave: Uint8Array): Uint8Array {
  if (!(clave instanceof Uint8Array) || clave.length !== 32) throw new ErrorCifradoAlergenos('Clave de alérgenos inválida');
  return clave;
}

function validarCodigos(codigos: unknown): string[] {
  if (!Array.isArray(codigos) || codigos.length > MAX_ALERGENOS) throw new ErrorCifradoAlergenos();
  for (const c of codigos) if (typeof c !== 'string' || !CODIGO.test(c)) throw new ErrorCifradoAlergenos();
  return [...new Set(codigos as string[])];
}

export function cifrarAlergenos(codigos: string[], clave: Uint8Array): Uint8Array {
  const limpios = validarCodigos(codigos);
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', validarClave(clave), iv);
  const cuerpo = Buffer.concat([c.update(JSON.stringify(limpios), 'utf8'), c.final()]);
  return new Uint8Array(Buffer.concat([Buffer.of(VERSION), iv, c.getAuthTag(), cuerpo]));
}

export function descifrarAlergenos(cifrado: Uint8Array, clave: Uint8Array): string[] {
  if (!(cifrado instanceof Uint8Array) || cifrado.length <= CABECERA || cifrado.length > MAX_CIFRADO_BYTES || cifrado[0] !== VERSION) {
    throw new ErrorCifradoAlergenos();
  }
  const datos = Buffer.from(cifrado.buffer, cifrado.byteOffset, cifrado.byteLength);
  let texto: string;
  try {
    const d = createDecipheriv('aes-256-gcm', validarClave(clave), datos.subarray(1, 1 + IV));
    d.setAuthTag(datos.subarray(1 + IV, CABECERA));
    texto = Buffer.concat([d.update(datos.subarray(CABECERA)), d.final()]).toString('utf8');
  } catch {
    throw new ErrorCifradoAlergenos(); // sin la causa: no filtrar detalles del dato
  }
  try {
    return validarCodigos(JSON.parse(texto));
  } catch {
    throw new ErrorCifradoAlergenos();
  }
}

let cache: { texto: string; clave: Uint8Array } | null = null;

/** Clave de NUTRIPEY_CLAVE_ALERGENOS. Sin clave válida lanza: el cobro hace rollback, nunca omite la regla. */
export function claveDeEntorno(): Uint8Array {
  const texto = process.env.NUTRIPEY_CLAVE_ALERGENOS ?? '';
  if (cache?.texto === texto) return cache.clave;
  const clave = validarClave(new Uint8Array(Buffer.from(texto, 'base64')));
  cache = { texto, clave };
  return clave;
}
