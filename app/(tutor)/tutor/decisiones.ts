// Decisiones del panel del tutor (#14), puras para probarlas sin navegador.

/** Montos de RF-01 en centavos: $20, $50, $100 y $200 MXN. El monto personalizado queda pendiente. */
export const MONTOS_CENTAVOS = [2_000, 5_000, 10_000, 20_000] as const;
export const MONTO_INICIAL = 10_000;

const DEFINITIVOS = new Set(['NO_AUTORIZADO', 'ENTRADA_INVALIDA', 'SIN_SESION']);

/**
 * Error al consultar el estado. Los definitivos detienen el seguimiento de esa recarga; los demás
 * (red, REINTENTAR, INTERNO) se muestran con «Reintentar». Ninguno se presenta como pago fallido.
 */
export const errorDefinitivo = (codigo: string) => DEFINITIVOS.has(codigo);

export type Vigencia = { alumno: string | null; recarga: string | null };

/** Una respuesta, de éxito o de error, solo se muestra si siguen vigentes el alumno y la recarga que la pidieron. */
export const sigueVigente = (pedido: Vigencia, actual: Vigencia) =>
  pedido.alumno === actual.alumno && pedido.recarga === actual.recarga;
