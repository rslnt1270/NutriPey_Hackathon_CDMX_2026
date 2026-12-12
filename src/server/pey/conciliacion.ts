// Lectura paginada de pagos de pey para la conciliación (#16, primera entrega). Solo lee: no acredita,
// no registra discrepancias ni se dispara solo. Contrato verificado en el OpenAPI 2026-10-20:
// GET /transaction/bank-account/{id} (80 por página, solo PAID) y GET /transaction/codi/qr/{id}
// (20 por página, PENDING o PAID). Ambos reciben `nextToken` opcional en la query y responden
// `{ items, nextToken }`, con `nextToken: null` cuando no hay más páginas.
// No registra nada: `metadata` puede traer la CLABE del pagador.
import { ErrorEntrada } from '../ledger/index.ts';
import { ErrorPey, literalDeAmount, type ClientePey, type PaginaPey, type TransaccionPey } from './cliente.ts';
import { pesosACentavos } from './webhook.ts';

/** Tope por defecto: 50 páginas son 4,000 pagos de cuenta o 1,000 de un QR. */
export const MAX_PAGINAS = 50;

/** El recorrido no terminó dentro del tope. Los pagos ya entregados no cubren toda la lista. */
export class ErrorPaginacion extends Error {
  readonly paginas: number;
  constructor(paginas: number, motivo: 'TOPE' | 'TOKEN_REPETIDO') {
    super(motivo === 'TOPE'
      ? `pey tiene más de ${paginas} páginas de pagos; se detuvo el recorrido`
      : `pey repitió un nextToken en la página ${paginas}; se detuvo el recorrido`);
    this.name = 'ErrorPaginacion';
    this.paginas = paginas;
  }
}

/**
 * Un pago tal como lo devolvió pey, más su monto en centavos enteros. `montoCentavos` es null si
 * `amount` no se puede convertir sin redondeo (más de 2 decimales en el literal JSON, aunque
 * JSON.parse lo redondee; negativo; no numérico): ese pago
 * se tiene que revisar, no acreditar. Un monto de $0 también da null.
 */
export type PagoPey = { transaccion: TransaccionPey; montoCentavos: number | null };

type Opciones = {
  maxPaginas?: number;
  tokenInicial?: string;
  alCompletarLote?: (siguiente: string | null) => void;
};
type ObtenerPagina = (nextToken?: string) => Promise<PaginaPey>;
const SOLO_PAID: Estados = ['PAID'];
const PENDING_O_PAID: Estados = ['PENDING', 'PAID'];

function montoEnCentavos(t: TransaccionPey): number | null {
  try {
    // Con el literal de la respuesta: `1.0000000000000001` ya parseado vale 1 y daría 100 centavos.
    const literal = literalDeAmount(t);
    if (literal === undefined) return null;
    const centavos = pesosACentavos(t.amount, literal);
    // Un pago de $0 no es un pago válido: se revisa, no se acredita.
    return centavos > 0 ? centavos : null;
  } catch (e) {
    if (e instanceof ErrorEntrada) return null;
    throw e;
  }
}

type Estados = readonly TransaccionPey['status'][];

function validarPagina(datos: unknown, estados: Estados): { items: TransaccionPey[]; nextToken: string | null } {
  if (datos === null || typeof datos !== 'object') throw new ErrorPey(200, 'RESPUESTA_INVALIDA', null);
  const p = datos as { items?: unknown; nextToken?: unknown };
  const token = p.nextToken ?? null;
  // Un token vacío haría que el cliente pidiera otra vez la primera página.
  if (!Array.isArray(p.items) || (token !== null && (typeof token !== 'string' || token === ''))) {
    throw new ErrorPey(200, 'RESPUESTA_INVALIDA', null);
  }
  for (const t of p.items as Partial<TransaccionPey>[]) {
    if (t === null || typeof t !== 'object' || typeof t.id !== 'string' || t.id === ''
      || !estados.includes(t.status as TransaccionPey['status'])) {
      throw new ErrorPey(200, 'RESPUESTA_INVALIDA', null);
    }
  }
  return { items: p.items as TransaccionPey[], nextToken: token };
}

/**
 * Recorre páginas hasta que `nextToken` sea null. Un pago con estado fuera de `estados` es RESPUESTA_INVALIDA. Entrega cada pago en cuanto llega su página.
 * Un ErrorPey a media paginación se propaga tal cual: los pagos ya entregados son parciales.
 * Si después de `maxPaginas` todavía hay `nextToken`, o pey repite un token, lanza ErrorPaginacion.
 */
export async function* recorrerPaginas(obtener: ObtenerPagina, estados: Estados, opciones: Opciones = {}): AsyncGenerator<PagoPey> {
  const maxPaginas = opciones.maxPaginas ?? MAX_PAGINAS;
  if (!Number.isSafeInteger(maxPaginas) || maxPaginas < 1) throw new RangeError('maxPaginas inválido');
  const vistos = new Set<string>();
  let token = opciones.tokenInicial;
  if (token !== undefined) vistos.add(token);
  for (let paginas = 1; ; paginas++) {
    const { items, nextToken } = validarPagina(await obtener(token), estados);
    for (const transaccion of items) yield { transaccion, montoCentavos: montoEnCentavos(transaccion) };
    if (nextToken !== null && vistos.has(nextToken)) throw new ErrorPaginacion(paginas, 'TOKEN_REPETIDO');
    if (nextToken === null || paginas >= maxPaginas) {
      if (nextToken !== null && !opciones.alCompletarLote) throw new ErrorPaginacion(maxPaginas, 'TOPE');
      opciones.alCompletarLote?.(nextToken);
      return;
    }
    vistos.add(nextToken);
    token = nextToken;
  }
}

/**
 * Todos los pagos recibidos por la cuenta de la cooperativa, del más reciente al más antiguo.
 * El OpenAPI dice que solo devuelve PAID: cualquier otro estado es RESPUESTA_INVALIDA.
 */
export function recorrerPagosDeCuenta(cliente: Pick<ClientePey, 'pagosDeCuenta'>, bankAccountId: string, opciones?: Opciones) {
  if (!bankAccountId) throw new Error('bankAccountId obligatorio');
  return recorrerPaginas((t) => cliente.pagosDeCuenta(bankAccountId, t), SOLO_PAID, opciones);
}

/** Todos los pagos de un QR (PENDING o PAID). Un QR puede pagarse más de una vez. */
export function recorrerPagosDeQr(cliente: Pick<ClientePey, 'pagosDeQr'>, qrId: string, opciones?: Opciones) {
  if (!qrId) throw new Error('qrId obligatorio');
  return recorrerPaginas((t) => cliente.pagosDeQr(qrId, t), PENDING_O_PAID, opciones);
}
