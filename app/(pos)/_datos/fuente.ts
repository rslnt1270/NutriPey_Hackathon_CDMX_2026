// Fuente SIMULADA de la caja (#151). No toca el ledger: `cobrar` aún no está exportado.
// Datos ficticios; el alumno solo aparece con iniciales. Dinero en centavos enteros.
export type Producto = { id: string; nombre: string; precioCentavos: number; azucarada: boolean };
export type AlumnoCaja = { iniciales: string; gradoGrupo: string; saldoCentavos: number };

export const PRODUCTOS: readonly Producto[] = [
  { id: 'manzana', nombre: 'Manzana', precioCentavos: 700, azucarada: false },
  { id: 'platano', nombre: 'Plátano', precioCentavos: 800, azucarada: false },
  { id: 'agua', nombre: 'Agua natural', precioCentavos: 1_000, azucarada: false },
  { id: 'jugo', nombre: 'Jugo de caja', precioCentavos: 1_200, azucarada: true },
];

/** Saldo 6500 = recarga simulada de 2000 más 4500 previos. */
export const ALUMNO_DEMO: AlumnoCaja = { iniciales: 'L. R.', gradoGrupo: '3°B', saldoCentavos: 6_500 };
