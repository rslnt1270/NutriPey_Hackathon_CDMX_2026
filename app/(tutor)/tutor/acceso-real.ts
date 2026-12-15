// Acceso de prueba al modo real del tutor (#164). Un jurado entra con una credencial de prueba que
// se publica en las instrucciones de entrega; la cookie firmada solo dice «esta persona la conoce».
// Sin base de datos de sesiones: la identidad del tutor del modo real es fija y viene de variables
// de entorno (ver fuente-real.ts), nunca de la cookie ni del cuerpo de la solicitud.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE_REAL = 'nutripey_real';
export const VIGENCIA_ACCESO_REAL_MS = 6 * 60 * 60_000;
/** Un secreto de sesión más corto que esto se trata como no configurado. */
export const MIN_LONGITUD_SECRETO = 16;
/**
 * La credencial de prueba debe ser aleatoria y larga (32 caracteres ≈ 190 bits con base64url): con
 * esa entropía adivinarla es inviable aunque se pruebe sin límite, y por eso se comprueba antes que
 * el contador de fallos. Una más corta se trata como no configurada y el modo real no existe.
 */
export const MIN_LONGITUD_CREDENCIAL = 32;

const iguales = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** La credencial recibida coincide con la esperada. Compara hashes: no filtra la longitud ni el prefijo. */
export function credencialCorrecta(esperada: string | undefined, recibida: unknown): boolean {
  if (!esperada || esperada.length < MIN_LONGITUD_CREDENCIAL) return false;
  return typeof recibida === 'string' && recibida.length <= 200 && iguales(esperada, recibida);
}

const firma = (secreto: string, expiraEn: number) => createHmac('sha256', secreto).update(`nutripey-real.${expiraEn}`).digest('hex');

/** Valor de la cookie: `<expiraEn>.<firma>`. */
export function firmarAcceso(secreto: string, ahora: number): string {
  if (secreto.length < MIN_LONGITUD_SECRETO) throw new Error('SESSION_SECRET demasiado corto');
  const expiraEn = ahora + VIGENCIA_ACCESO_REAL_MS;
  return `${expiraEn}.${firma(secreto, expiraEn)}`;
}

export function accesoVigente(secreto: string | undefined, valor: string | undefined, ahora: number): boolean {
  if (!secreto || secreto.length < MIN_LONGITUD_SECRETO || !valor) return false;
  const m = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(valor);
  if (!m) return false;
  const expiraEn = Number(m[1]);
  return Number.isSafeInteger(expiraEn) && ahora < expiraEn && iguales(m[2], firma(secreto, expiraEn));
}

/** Limita intentos fallidos de credencial por proceso: `max` fallos dentro de `ventanaMs` bloquean hasta que pase la ventana. */
export function crearLimitadorFallos(max: number, ventanaMs: number, ahora: () => number = Date.now) {
  let fallos: number[] = [];
  const vigentes = () => { const t = ahora(); fallos = fallos.filter((f) => t - f < ventanaMs); return fallos; };
  return {
    permitido: () => vigentes().length < max,
    registrarFallo: () => { vigentes(); fallos.push(ahora()); },
  };
}

export type ResultadoIntento = 'OK' | 'NO_AUTORIZADO' | 'REINTENTAR';

/**
 * Decide un intento de entrada. La credencial se comprueba PRIMERO y el límite solo frena los
 * fallos: así nadie puede bloquear a un jurado con la credencial correcta fallando a propósito
 * (denegación de servicio), y adivinar una credencial de alta entropía sigue siendo inviable.
 */
export function evaluarIntento(
  limite: { permitido(): boolean; registrarFallo(): void },
  esperada: string | undefined,
  recibida: unknown,
): ResultadoIntento {
  if (credencialCorrecta(esperada, recibida)) return 'OK';
  if (!limite.permitido()) return 'REINTENTAR';
  limite.registrarFallo();
  return 'NO_AUTORIZADO';
}
