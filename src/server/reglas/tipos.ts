// Tipos de docs/contratos/reglas.md §2, copiados tal cual. El contrato los ubica en
// src/server/ledger/reglas.ts (carril Pagos), que aún no existe; cuando Pagos lo cree en #10,
// este archivo pasa a reexportarlos desde ahí con `export type` y se borra la copia.
import type { Centavos } from '../ledger/index.ts';

/** Partida de una venta (ledger.md §2). */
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

export type ReglaBloqueo = 'ALERGENO' | 'CATEGORIA';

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
      reglas: ReglaBloqueo[];
      alergenosParaConteo: string[];
    };

export type EvaluadorReglas = (datos: DatosReglas, entrada: EntradaReglas) => ResultadoReglas;
