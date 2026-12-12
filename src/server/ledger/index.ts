// Puerta única del ledger (docs/contratos/ledger.md, propuesta v1).
// Fuera del carril Pagos solo se importa desde aquí; nadie más escribe SQL sobre las tablas del ledger.
// Las funciones (`acreditarRecarga`, `saldo`, `cobrar`, ...) se agregan aquí con su issue (#7, #10, #29).

/** Entero seguro y mayor o igual a 0. Nunca float ni decimal. */
export type Centavos = number;

/** Tope por operación del contrato §1 ($10,000.00). */
export const MAX_MONTO_OPERACION_CENTAVOS: Centavos = 1_000_000;

// Excepciones del contrato §1. Los resultados de negocio se devuelven como `ok: false`, no se lanzan.

/** Validación previa; HTTP 400; no reintentar. */
export class ErrorEntrada extends Error {
  readonly campo: string;
  constructor(campo: string, mensaje = `Entrada inválida: ${campo}`) {
    super(mensaje);
    this.name = 'ErrorEntrada';
    this.campo = campo;
  }
}

/** Llave de idempotencia reutilizada con otra entrada; HTTP 409. */
export class ErrorIdempotencia extends Error {
  constructor(mensaje = 'Llave de idempotencia reutilizada con otra entrada') {
    super(mensaje);
    this.name = 'ErrorIdempotencia';
  }
}

/** Operador, tutor o ámbito inválido; HTTP 403. */
export class ErrorNoAutorizado extends Error {
  constructor(mensaje = 'No autorizado') {
    super(mensaje);
    this.name = 'ErrorNoAutorizado';
  }
}

/** Resultado NO confirmado: el efecto pudo o no existir. Reintentar con la misma llave; HTTP 503. */
export class ErrorReintentable extends Error {
  constructor(mensaje = 'Resultado no confirmado; reintentar con la misma llave', opciones?: { cause?: unknown }) {
    super(mensaje, opciones);
    this.name = 'ErrorReintentable';
  }
}

/** Invariante rota; HTTP 500 y alerta. El mensaje nunca lleva datos personales. */
export class ErrorInterno extends Error {
  constructor(mensaje = 'Error interno del ledger', opciones?: { cause?: unknown }) {
    super(mensaje, opciones);
    this.name = 'ErrorInterno';
  }
}

/**
 * Valida un monto que manda quien llama. Rechaza floats, negativos, no seguros, strings
 * ("100", "1.5", "1e3") y lo que exceda el tope por operación.
 */
export function validarMontoOperacion(valor: unknown, campo = 'montoCentavos'): Centavos {
  if (typeof valor !== 'number' || !Number.isSafeInteger(valor) || valor <= 0 || valor > MAX_MONTO_OPERACION_CENTAVOS) {
    throw new ErrorEntrada(campo);
  }
  return valor;
}

function enteroSeguroDeBd(valor: unknown): number {
  let entero: bigint;
  try {
    if (typeof valor === 'bigint') entero = valor;
    else if (typeof valor === 'string' && /^-?[0-9]+$/.test(valor)) entero = BigInt(valor);
    else if (typeof valor === 'number' && Number.isSafeInteger(valor)) entero = BigInt(valor);
    else throw new TypeError('formato');
  } catch (causa) {
    throw new ErrorInterno('Monto de la base con formato inesperado', { cause: causa });
  }
  if (entero > BigInt(Number.MAX_SAFE_INTEGER) || entero < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new ErrorInterno('Monto de la base fuera del rango seguro');
  }
  return Number(entero) + 0; // normaliza -0
}

/**
 * Convierte un `bigint` de PostgreSQL (el driver `pg` lo entrega como string) a `Centavos`
 * sin perder precisión. Negativo, fuera de rango o con otro formato es una invariante rota
 * (`ErrorInterno`): nunca redondea. Para saldos de anticipo y montos de operación.
 */
export function centavosDeBd(valor: unknown): Centavos {
  const n = enteroSeguroDeBd(valor);
  if (n < 0) throw new ErrorInterno('Monto de la base negativo');
  return n;
}

/**
 * Igual que `centavosDeBd`, pero admite signo: solo para saldos de cuentas generales
 * (BANCO, CAJA_EFECTIVO, INGRESO_VENTAS), que pueden ser negativos (docs/02_modelo_de_datos.md).
 */
export function saldoContableDeBd(valor: unknown): number {
  return enteroSeguroDeBd(valor);
}

/** Respuesta HTTP de una excepción del ledger (contrato §5). Sin detalles ni datos personales. */
export function respuestaDeError(error: unknown): { status: number; body: Record<string, string>; headers?: Record<string, string> } {
  if (error instanceof ErrorEntrada) return { status: 400, body: { error: 'ENTRADA_INVALIDA', campo: error.campo } };
  if (error instanceof ErrorNoAutorizado) return { status: 403, body: { error: 'NO_AUTORIZADO' } };
  if (error instanceof ErrorIdempotencia) return { status: 409, body: { error: 'LLAVE_REUTILIZADA' } };
  if (error instanceof ErrorReintentable) return { status: 503, body: { error: 'REINTENTAR' }, headers: { 'Retry-After': '1' } };
  return { status: 500, body: { error: 'INTERNO' } };
}

// Funciones del contrato. Se agregan conforme se fusiona cada issue (#7, #10, #29).
export { acreditarRecarga } from './recargas.ts';
export type { EvidenciaCodi, MotivoRechazoRecarga, ResultadoAcreditacion } from './recargas.ts';
export { saldo } from './saldo.ts';
export type { ActorLectura, Saldo } from './saldo.ts';
export { anular } from './anular.ts';
export type { EntradaAnulacion, ResultadoAnulacion } from './anular.ts';
