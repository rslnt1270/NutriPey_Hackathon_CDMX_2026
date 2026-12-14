// Reglas puras del panel del tutor (#14), separadas para probarlas sin navegador.
import type { ConsultaRecarga, EstadoRecarga } from '../../../src/server/pey/recargas.ts';

// Un pago tardío puede llevar una recarga EXPIRADA a REVISION, y REVISION puede terminar en PAGADA.
const AVANCE: Record<EstadoRecarga, number> = { PENDIENTE: 0, EXPIRADA: 1, REVISION: 2, PAGADA: 3 };

/**
 * Aplica una consulta al estado mostrado. Descarta respuestas de otra recarga (p. ej. tras cambiar
 * de alumno) y respuestas atrasadas que harían retroceder el estado (PAGADA → PENDIENTE).
 */
export function aplicarConsulta(actual: ConsultaRecarga | null, nueva: ConsultaRecarga): ConsultaRecarga | null {
  if (!actual || actual.recargaId !== nueva.recargaId) return actual;
  return AVANCE[nueva.estado] >= AVANCE[actual.estado] ? nueva : actual;
}

/** Tras vencer, se sigue consultando un rato: un pago hecho a tiempo puede acreditarse después (EXPIRADA → PAGADA). */
export const CONSULTA_TRAS_VENCER_MS = 15 * 60_000;

/**
 * Estados que todavía pueden cambiar sin acción del tutor. EXPIRADA, solo dentro de la ventana; por
 * eso el tiempo desde el vencimiento es obligatorio (sin él, una EXPIRADA se consultaría siempre).
 */
export function sigueAbierta(estado: EstadoRecarga, msDesdeVencimiento: number): boolean {
  if (estado === 'EXPIRADA') return msDesdeVencimiento < CONSULTA_TRAS_VENCER_MS;
  return estado === 'PENDIENTE' || estado === 'REVISION';
}

/** Centavos enteros a "$1,234.50" sin aritmética de punto flotante. */
export function mxn(centavos: number): string {
  const resto = centavos % 100;
  return `$${((centavos - resto) / 100).toLocaleString('es-MX')}.${String(resto).padStart(2, '0')}`;
}
