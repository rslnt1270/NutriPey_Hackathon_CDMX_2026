// Datos SIMULADOS del reporte de la escuela (#152). Sin alumnos: solo movimientos agregables.
// No toca el ledger. Dinero en centavos enteros.
export type Movimiento =
  | { tipo: 'venta'; categoria: string; centavos: number }
  | { tipo: 'rechazo'; motivo: string; centavos: 0 }
  | { tipo: 'recarga'; centavos: number };

export const PERIODO = { etiqueta: '14 dic 2026 · recreo 10:30 a 11:00', iso: '2026-12-14' } as const;
export const CATEGORIAS = ['Fruta', 'Agua', 'Bebidas'] as const;

export const MOVIMIENTOS_DEMO: readonly Movimiento[] = [
  { tipo: 'venta', categoria: 'Fruta', centavos: 1_500 },
  { tipo: 'rechazo', motivo: 'Sin bebidas azucaradas', centavos: 0 },
  { tipo: 'recarga', centavos: 2_000 },
];

/** Punto de partida de la demo en vivo: solo la recarga simulada; las ventas llegan desde Caja. */
export const BASE_VIVA: readonly Movimiento[] = [{ tipo: 'recarga', centavos: 2_000 }];
