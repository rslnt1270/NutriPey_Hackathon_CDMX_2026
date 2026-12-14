// Lógica pura de la caja simulada (#151): total, regla de bebidas azucaradas y estados del cobro.
import { PRODUCTOS, type Producto } from '../_datos/fuente.ts';
import type { Movimiento } from '../../(escuela)/_datos/fuente.ts';

export type Pedido = Readonly<Record<string, number>>;
export type Fase = 'lista' | 'esperando' | 'procesando' | 'aprobado' | 'rechazado';
export type Rechazo = { regla: 'sin_bebidas_azucaradas'; productoId: string };
export type Comprobante = { llave: string; totalCentavos: number; saldoFinalCentavos: number };
export type EstadoCaja = {
  saldoCentavos: number; pedido: Pedido; fase: Fase; llave: string | null;
  rechazo: Rechazo | null; comprobantes: readonly Comprobante[]; siguiente: number;
};
export type Accion =
  | { tipo: 'agregar' | 'quitar'; id: string }
  | { tipo: 'cobrar' | 'pulsera' | 'resolver' | 'reintentar' | 'nuevo' };

const porId = (id: string): Producto | undefined => PRODUCTOS.find((p) => p.id === id);

export function totalCentavos(pedido: Pedido): number {
  return Object.entries(pedido).reduce((t, [id, n]) => t + (porId(id)?.precioCentavos ?? 0) * n, 0);
}

/** Primer producto que incumple la regla, o null si el pedido es válido. */
export function evaluarRegla(pedido: Pedido): Rechazo | null {
  const malo = Object.keys(pedido).find((id) => pedido[id] > 0 && porId(id)?.azucarada);
  return malo ? { regla: 'sin_bebidas_azucaradas', productoId: malo } : null;
}

/** Cobro idempotente por llave: repetir la llave devuelve el comprobante original, sin cargo nuevo. */
export function cobrarSimulado(e: EstadoCaja, llave: string): EstadoCaja {
  if (e.comprobantes.some((c) => c.llave === llave)) return { ...e, fase: 'aprobado' };
  const rechazo = evaluarRegla(e.pedido);
  if (rechazo) return { ...e, fase: 'rechazado', rechazo };
  const total = totalCentavos(e.pedido);
  if (total <= 0 || total > e.saldoCentavos) return { ...e, fase: 'rechazado', rechazo: null };
  const saldoFinalCentavos = e.saldoCentavos - total;
  return { ...e, fase: 'aprobado', rechazo: null, saldoCentavos: saldoFinalCentavos,
    comprobantes: [...e.comprobantes, { llave, totalCentavos: total, saldoFinalCentavos }] };
}

/** Comprobante de la llave en curso (no el último guardado): repetir una llave anterior muestra el suyo. */
export const comprobanteActual = (e: EstadoCaja): Comprobante | undefined =>
  e.comprobantes.find((c) => c.llave === e.llave);

export const estadoInicial = (saldoCentavos: number): EstadoCaja =>
  ({ saldoCentavos, pedido: {}, fase: 'lista', llave: null, rechazo: null, comprobantes: [], siguiente: 1 });

export function reducir(e: EstadoCaja, a: Accion): EstadoCaja {
  const edita = e.fase === 'lista' || e.fase === 'rechazado';
  switch (a.tipo) {
    case 'agregar': case 'quitar': {
      if (!edita || !porId(a.id)) return e;
      const n = Math.max(0, (e.pedido[a.id] ?? 0) + (a.tipo === 'agregar' ? 1 : -1));
      const pedido = { ...e.pedido, [a.id]: n };
      if (n === 0) delete pedido[a.id];
      return { ...e, fase: 'lista', rechazo: null, pedido };
    }
    case 'cobrar': // llave nueva por intento; un segundo toque ya no está en 'lista'
      return e.fase === 'lista' && totalCentavos(e.pedido) > 0 ? { ...e, fase: 'esperando', llave: `cobro-${e.siguiente}`, siguiente: e.siguiente + 1 } : e;
    case 'pulsera': return e.fase === 'esperando' ? { ...e, fase: 'procesando' } : e;
    case 'resolver': return e.fase === 'procesando' && e.llave ? cobrarSimulado(e, e.llave) : e;
    case 'reintentar': return e.fase === 'rechazado' ? { ...e, fase: 'lista', rechazo: null } : e;
    case 'nuevo': return e.fase === 'aprobado' ? { ...e, fase: 'lista', pedido: {}, llave: null } : e;
  }
}

/** Pesos solo para mostrar: 1500 → «$15.00». */
export const mxn = (centavos: number): string =>
  `$${Math.trunc(centavos / 100).toLocaleString('es-MX')}.${String(centavos % 100).padStart(2, '0')}`;

/** Lo que Escuela debe ver al cerrarse un cobro: una venta por categoría si se aprobó, o un rechazo sin importe. */
export function movimientosDe(e: EstadoCaja): Movimiento[] {
  if (e.fase === 'rechazado') return [{ tipo: 'rechazo', motivo: e.rechazo ? 'Sin bebidas azucaradas' : 'Saldo insuficiente', centavos: 0 }];
  if (e.fase !== 'aprobado') return [];
  const por = new Map<string, number>();
  for (const [id, n] of Object.entries(e.pedido)) {
    const p = porId(id);
    if (p) por.set(p.categoria, (por.get(p.categoria) ?? 0) + p.precioCentavos * n);
  }
  return [...por].map(([categoria, centavos]) => ({ tipo: 'venta' as const, categoria, centavos }));
}
