// Decisiones del panel del tutor (#14), separadas de React para probarlas sin navegador.
import type { ConsultaRecarga } from '../../../src/server/pey/recargas.ts';
import { sigueAbierta } from './estado.ts';
import type { Resultado } from './resultado.ts';

/** Resultado visto desde el navegador: además de los del servidor, la falla de red. */
export type ResultadoCliente<T> = Resultado<T> | { ok: false; error: 'RED' };

/** Montos de RF-01 en centavos: $20, $50, $100 y $200 MXN. El monto personalizado queda pendiente. */
export const MONTOS_CENTAVOS = [2_000, 5_000, 10_000, 20_000] as const;
export const MONTO_INICIAL = 10_000;

const DEFINITIVOS = new Set(['NO_AUTORIZADO', 'ENTRADA_INVALIDA', 'SIN_SESION']);

/**
 * Error al consultar el estado. Los definitivos detienen el seguimiento de esa recarga; los demás
 * (red, REINTENTAR, INTERNO) se muestran con «Reintentar». Ninguno se presenta como pago fallido.
 */
export const errorDefinitivo = (codigo: string) => DEFINITIVOS.has(codigo);

/** `seleccion` cambia en cada elección de alumno: A → B → A no revive respuestas de la primera A. */
export type Vigencia = { seleccion: number; alumno: string | null; recarga: string | null };

/** Una respuesta, de éxito o de error, solo se muestra si sigue vigente la selección que la pidió. */
export const sigueVigente = (pedido: Vigencia, actual: Vigencia) =>
  pedido.seleccion === actual.seleccion && pedido.alumno === actual.alumno && pedido.recarga === actual.recarga;

export type Paso = { tipo: 'descartar' } | { tipo: 'falla'; codigo: string } | { tipo: 'aplicar'; consulta: ConsultaRecarga; seguir: boolean; releerSaldo: boolean };

/** Un ciclo del seguimiento. La vigencia se comprueba al llegar la respuesta: un éxito o error de un QR descartado no toca el flujo nuevo. */
export async function consultarPaso(pedir: () => Promise<ResultadoCliente<ConsultaRecarga>>, pedido: Vigencia, actual: () => Vigencia, ahora: () => number): Promise<Paso> {
  const r = await pedir();
  if (!sigueVigente(pedido, actual())) return { tipo: 'descartar' };
  if (!r.ok) return { tipo: 'falla', codigo: r.error };
  const { estado, expiraEn } = r.valor;
  return { tipo: 'aplicar', consulta: r.valor, seguir: sigueAbierta(estado, ahora() - Date.parse(expiraEn)), releerSaldo: estado === 'PAGADA' };
}

/** Serializa `fn` entre pestañas (Web Locks): la segunda carga del panel envía la cookie demo de la primera y la reutiliza. */
export async function enExclusiva<T>(nombre: string, fn: () => Promise<T>, locks: LockManager | null = globalThis.navigator?.locks ?? null): Promise<T> {
  return locks ? await locks.request(nombre, fn) : fn();
}

/** El recuadro del QR solo existe con una recarga PENDIENTE y su código: pagada, vencida o en revisión no dibuja un recuadro vacío (#160). */
export const mostrarRecuadroQr = (estado: string | undefined, qr: string | null): boolean => estado === 'PENDIENTE' && Boolean(qr);

/** Único monto del modo real: $0.01 MXN. pey no tiene sandbox y el dinero de prueba no se devuelve. */
export const MONTO_REAL_CENTAVOS = 1;
