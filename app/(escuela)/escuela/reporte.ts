// Agregación pura del reporte de la escuela (#152). Todo en centavos enteros; el formato a pesos
// solo ocurre al mostrar.
import type { Movimiento } from '../_datos/fuente.ts';

export type Fila = { categoria: string; ventas: number; centavos: number };
export type Reporte = {
  ventasCentavos: number; ventas: number;
  rechazadosCentavos: 0; rechazos: number;
  recargasCentavos: number; recargas: number;
  categorias: Fila[];
};

function entero(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('centavos debe ser un entero >= 0');
  return n;
}

/** Suma con la misma garantía que cada importe: un acumulado fuera de rango falla aquí, no al formatear. */
const sumar = (a: number, b: number): number => entero(a + b);

/** Suma por tipo. Un rechazo nunca suma dinero. Categorías: mayor monto primero, empate por nombre. */
export function agregar(movimientos: readonly Movimiento[], categorias: readonly string[]): Reporte {
  const por = new Map<string, Fila>(categorias.map((c) => [c, { categoria: c, ventas: 0, centavos: 0 }]));
  const r: Reporte = { ventasCentavos: 0, ventas: 0, rechazadosCentavos: 0, rechazos: 0, recargasCentavos: 0, recargas: 0, categorias: [] };
  for (const m of movimientos) {
    if (m.tipo === 'rechazo') { r.rechazos += 1; continue; }
    const c = entero(m.centavos);
    if (m.tipo === 'recarga') { r.recargasCentavos = sumar(r.recargasCentavos, c); r.recargas += 1; continue; }
    r.ventasCentavos = sumar(r.ventasCentavos, c); r.ventas += 1;
    const f = por.get(m.categoria) ?? { categoria: m.categoria, ventas: 0, centavos: 0 };
    f.ventas += 1; f.centavos = sumar(f.centavos, c); por.set(m.categoria, f);
  }
  r.categorias = [...por.values()].sort((a, b) => b.centavos - a.centavos || a.categoria.localeCompare(b.categoria, 'es'));
  return r;
}

/** Centavos enteros a «$1,234.50». Solo para mostrar. */
export function pesos(centavos: number): string {
  const c = entero(centavos);
  return `$${Math.floor(c / 100).toLocaleString('en-US')}.${String(c % 100).padStart(2, '0')}`;
}

/** Ancho de barra en % entero (0 a 100) respecto al mayor monto. */
export function porcentaje(centavos: number, maximo: number): number {
  return maximo > 0 ? Math.round((centavos * 100) / maximo) : 0;
}
