// Movimientos SIMULADOS de la demo (#155): Caja los registra y Escuela los lee. Vive en el navegador
// (localStorage); no toca el ledger ni mueve dinero. Dinero en centavos enteros. Sin datos de alumnos.
import type { Movimiento } from '../../../app/(escuela)/_datos/fuente.ts';

export const CLAVE = 'nutripey-demo-movimientos-v1';
export type Almacen = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function valido(m: unknown): m is Movimiento {
  if (typeof m !== 'object' || m === null) return false;
  const x = m as Record<string, unknown>;
  const cent = Number.isSafeInteger(x.centavos) && (x.centavos as number) >= 0;
  if (x.tipo === 'venta') return cent && typeof x.categoria === 'string' && x.categoria.length > 0;
  if (x.tipo === 'rechazo') return x.centavos === 0 && typeof x.motivo === 'string';
  return x.tipo === 'recarga' && cent;
}

/** Lista guardada; cualquier dato corrupto se ignora y devuelve []. */
export function leer(a: Almacen): readonly Movimiento[] {
  try {
    const v: unknown = JSON.parse(a.getItem(CLAVE) ?? '[]');
    return Array.isArray(v) && v.every(valido) ? v : [];
  } catch { return []; }
}

export function registrar(a: Almacen, nuevos: readonly Movimiento[]): void {
  if (!nuevos.every(valido)) throw new RangeError('movimiento inválido');
  a.setItem(CLAVE, JSON.stringify([...leer(a), ...nuevos]));
}

export const reiniciar = (a: Almacen): void => a.removeItem(CLAVE);
