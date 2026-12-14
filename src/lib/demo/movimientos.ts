// Movimientos SIMULADOS de la demo (#155): Caja los registra y Escuela los lee. Vive en el navegador
// (localStorage); no toca el ledger ni mueve dinero. Dinero en centavos enteros. Sin datos de alumnos.
import type { Movimiento } from '../../../app/(escuela)/_datos/fuente.ts';

export const CLAVE = 'nutripey-demo-movimientos-v1';
export type Almacen = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
/** Topes de la demo: con ellos ninguna suma puede salirse del entero seguro ni llenar la cuota. */
export const MAX_CENTAVOS = 10_000_000; // $100,000.00
export const MAX_MOVIMIENTOS = 500;
const MAX_TEXTO = 40;

/** localStorage del navegador, o un almacén que no guarda nada si está bloqueado o lleno (la caja nunca se cae por esto). */
export function almacenLocal(): Almacen {
  const seguro = <T,>(f: () => T, vacio: T): T => { try { return f(); } catch { return vacio; } };
  return {
    getItem: (k) => seguro(() => window.localStorage.getItem(k), null),
    setItem: (k, v) => seguro(() => window.localStorage.setItem(k, v), undefined),
    removeItem: (k) => seguro(() => window.localStorage.removeItem(k), undefined),
  };
}

function valido(m: unknown): m is Movimiento {
  if (typeof m !== 'object' || m === null) return false;
  const x = m as Record<string, unknown>;
  const cent = Number.isSafeInteger(x.centavos) && (x.centavos as number) >= 0 && (x.centavos as number) <= MAX_CENTAVOS;
  const texto = (t: unknown) => typeof t === 'string' && t.length > 0 && t.length <= MAX_TEXTO;
  if (x.tipo === 'venta') return cent && texto(x.categoria);
  if (x.tipo === 'rechazo') return x.centavos === 0 && texto(x.motivo);
  return x.tipo === 'recarga' && cent;
}

/** Lista guardada; cualquier dato corrupto se ignora y devuelve []. */
export function leer(a: Almacen): readonly Movimiento[] {
  try {
    const v: unknown = JSON.parse(a.getItem(CLAVE) ?? '[]');
    return Array.isArray(v) && v.length <= MAX_MOVIMIENTOS && v.every(valido) ? v : [];
  } catch { return []; }
}

export function registrar(a: Almacen, nuevos: readonly Movimiento[]): void {
  if (!nuevos.every(valido)) throw new RangeError('movimiento inválido');
  const todos = [...leer(a), ...nuevos];
  if (todos.length > MAX_MOVIMIENTOS) throw new RangeError('demasiados movimientos: reinicia la demo');
  a.setItem(CLAVE, JSON.stringify(todos));
}

export const reiniciar = (a: Almacen): void => a.removeItem(CLAVE);
