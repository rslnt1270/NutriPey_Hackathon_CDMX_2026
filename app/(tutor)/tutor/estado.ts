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

/** Estados que todavía pueden cambiar sin acción del tutor. */
export const sigueAbierta = (estado: EstadoRecarga) => estado === 'PENDIENTE' || estado === 'REVISION';

/** Centavos enteros a "$1,234.50" sin aritmética de punto flotante. */
export function mxn(centavos: number): string {
  const resto = centavos % 100;
  return `$${((centavos - resto) / 100).toLocaleString('es-MX')}.${String(resto).padStart(2, '0')}`;
}
