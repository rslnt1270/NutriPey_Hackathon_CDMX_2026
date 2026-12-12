// Frontera entre `cobrar` (Pagos) y el evaluador de reglas (Campus): docs/contratos/reglas.md §2.
// Solo tipos. El evaluador es puro y síncrono: no recibe conexión ni SQL.
import type { Centavos } from './index.ts';

/** Partida pedida por la caja (ledger.md §2). Los precios los pone el servidor. */
export type ItemVenta = { productoId: string; cantidad: number };

/** Fotografía leída por Pagos en UNA sentencia, con la cuenta bloqueada (reglas.md §3). */
export type DatosReglas = {
  productos: {
    productoId: string;
    precioCentavos: Centavos;
    publicable: boolean;
    disponible: boolean;
    categoria: string;
    alergenos: string[];
  }[];
  regla: {
    alergenosProhibidosCifrado: Uint8Array | null;
    categoriasBloqueadas: string[];
    topeDiarioCentavos: Centavos | null;
  } | null;
  consentimientoSaludVigente: boolean;
};

export type EntradaReglas = { items: ItemVenta[] };

export type ResultadoReglas =
  | {
      ok: true;
      lineas: { productoId: string; cantidad: number; precioUnitarioCentavos: Centavos }[];
      topeDiarioCentavos: Centavos | null;
    }
  | { ok: false; motivo: 'PRODUCTO_NO_DISPONIBLE'; productos: string[] }
  | {
      ok: false;
      motivo: 'PRODUCTO_BLOQUEADO';
      productos: string[];
      reglas: ('ALERGENO' | 'CATEGORIA')[];
      alergenosParaConteo: string[];
    };

export type EvaluadorReglas = (datos: DatosReglas, entrada: EntradaReglas) => ResultadoReglas;
