// Cliente HTTP mínimo de pey. Contrato: https://docs.pey.mx/openapi.json (versión 2026-10-20) y
// .claude/skills/pey-codi/SKILL.md. Lo usan la recarga CoDi QR (#8) y el conciliador (#16).
// Nunca registra la API key ni el cuerpo de las respuestas: solo status, type y requestId.

import { MAX_MONTO_OPERACION_CENTAVOS } from '../ledger/index.ts';

const BASE = 'https://api.pey.mx';
const TIMEOUT_MS = 10_000;
/** Vigencia fija de un QR de recarga, en segundos (mínimo de pey: 360). */
export const EXPIRACION_QR_S = 600;

type Fetch = typeof fetch;

// Literal JSON de cada `amount` de una respuesta, por objeto que lo contiene. JSON.parse redondea
// `1.0000000000000001` a `1`; el conciliador (#16) valida el literal, como el webhook (#9).
const literalesAmount = new WeakMap<object, string>();
const conservarAmount = function (this: object, clave: string, valor: unknown, ctx?: { source?: string }) {
  if (clave === 'amount' && typeof valor === 'number' && ctx?.source) literalesAmount.set(this, ctx.source);
  return valor;
};

/** Texto de `amount` tal como llegó en la respuesta de pey, si `holder` salió de este cliente. */
export function literalDeAmount(holder: object): string | undefined {
  return literalesAmount.get(holder);
}

/** Fallo de pey o de la red. `reintentable` indica si repetir la llamada tiene sentido. */
export class ErrorPey extends Error {
  readonly status: number | null;
  readonly tipo: string | null;
  readonly requestId: string | null;
  readonly reintentable: boolean;
  constructor(status: number | null, tipo: string | null, requestId: string | null, opciones?: { cause?: unknown }) {
    super(`pey respondió ${status ?? 'sin respuesta'}${tipo ? ` (${tipo})` : ''}`, opciones);
    this.name = 'ErrorPey';
    this.status = status;
    this.tipo = tipo;
    this.requestId = requestId;
    // 5xx (503 es mantenimiento) o sin respuesta: reintentable. 429 (CALL_LIMIT_REACHED) es el cupo
    // del periodo según el OpenAPI: reintentar pronto no sirve, así que no se marca reintentable.
    this.reintentable = status === null || status >= 500;
  }
}

/** Centavos enteros a pesos para `amount`, sin aritmética de punto flotante: 1 → 0.01, 1050 → 10.5. */
export function centavosAPesos(centavos: number): number {
  // El tope de operación del ledger también evita la pérdida de precisión de Number en pesos grandes.
  if (!Number.isSafeInteger(centavos) || centavos <= 0 || centavos > MAX_MONTO_OPERACION_CENTAVOS) {
    throw new RangeError('centavos inválidos');
  }
  return Number(`${Math.trunc(centavos / 100)}.${String(centavos % 100).padStart(2, '0')}`);
}

// Campos documentados en el OpenAPI. El conciliador (#16) valida lo que use antes de confiar en ello.
export type TransaccionPey = {
  id: string;
  status: 'PENDING' | 'PAID';
  amount: number;
  amountBreakdown?: { base?: number; tip?: number; fee?: number };
  currency?: string;
  paymentMethod?: string;
  payableType?: 'PAYMENT_LINK' | 'API_CODI_QR' | 'API_CODI_PN';
  payableId?: string;
  description?: string;
  applicationFee?: number;
  dateCreated?: number;
  datePaid?: number; // segundos Unix; solo cuando está pagada
  metadata?: Record<string, unknown>;
};
export type PaginaPey = { items: TransaccionPey[]; nextToken?: string | null };
export type QrCreado = { id: string; qrString: string };

export type OpcionesCliente = { apiKey?: string; fetch?: Fetch; timeoutMs?: number; baseUrl?: string };

export function crearClientePey(opciones: OpcionesCliente = {}) {
  const hacerFetch = opciones.fetch ?? fetch;
  const timeoutMs = opciones.timeoutMs ?? TIMEOUT_MS;
  const base = opciones.baseUrl ?? BASE;

  async function llamar<T>(metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown): Promise<T> {
    const apiKey = opciones.apiKey ?? process.env.PEY_API_KEY;
    if (!apiKey) throw new Error('PEY_API_KEY no configurada');
    let res: Response;
    try {
      res = await hacerFetch(base + ruta, {
        method: metodo,
        headers: { Authorization: `Bearer ${apiKey}`, ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (causa) {
      console.warn('pey sin respuesta', { ruta: ruta.split('/')[1] });
      throw new ErrorPey(null, null, null, { cause: causa });
    }
    // Cuerpo cortado tras las cabeceras (timeout o red): el efecto en pey no se conoce, igual que
    // sin respuesta, así que es reintentable. Un cuerpo completo que no es JSON queda como null.
    let texto: string;
    try {
      texto = await res.text();
    } catch (causa) {
      console.warn('pey respuesta incompleta', { ruta: ruta.split('/')[1], status: res.status });
      throw new ErrorPey(null, 'RESPUESTA_INCOMPLETA', null, { cause: causa });
    }
    let datos: unknown = null;
    try { datos = JSON.parse(texto, conservarAmount as (this: unknown, k: string, v: unknown) => unknown); } catch { /* no JSON */ }
    if (!res.ok) {
      const error = (datos as { error?: { type?: unknown; requestId?: unknown } } | null)?.error;
      const tipo = typeof error?.type === 'string' ? error.type : null;
      const requestId = typeof error?.requestId === 'string' ? error.requestId : null;
      console.warn('pey error', { status: res.status, type: tipo, requestId });
      throw new ErrorPey(res.status, tipo, requestId);
    }
    if (datos === null || typeof datos !== 'object') throw new ErrorPey(res.status, 'RESPUESTA_INVALIDA', null);
    return datos as T;
  }

  const id = (valor: string) => encodeURIComponent(valor);
  const pagina = (nextToken?: string) => (nextToken ? `?nextToken=${encodeURIComponent(nextToken)}` : '');

  return {
    /** POST /codi/qr. `bankAccountId` es obligatorio: NutriPey no custodia dinero. */
    async crearQr(p: { montoCentavos: number; concepto: string; bankAccountId: string; metadata: Record<string, string> }): Promise<QrCreado> {
      if (!p.bankAccountId) throw new Error('bankAccountId obligatorio');
      const r = await llamar<Partial<QrCreado>>('POST', '/codi/qr', {
        amount: centavosAPesos(p.montoCentavos),
        concept: p.concepto.slice(0, 40),
        expiration: EXPIRACION_QR_S,
        bankAccountId: p.bankAccountId,
        metadata: p.metadata,
      });
      const valido = (v: unknown) => typeof v === 'string' && v.length >= 1 && v.length <= 200;
      if (!valido(r.id) || typeof r.qrString !== 'string' || r.qrString.length < 1) {
        throw new ErrorPey(201, 'RESPUESTA_INVALIDA', null);
      }
      return { id: r.id as string, qrString: r.qrString };
    },
    /** GET /transaction/codi/qr/{id}: pagos de un QR, 20 por página. Un QR puede pagarse más de una vez. */
    pagosDeQr: (qrId: string, nextToken?: string) => llamar<PaginaPey>('GET', `/transaction/codi/qr/${id(qrId)}${pagina(nextToken)}`),
    /** GET /transaction/{id}: estado de un pago (PENDING o PAID). */
    transaccion: (transaccionId: string) => llamar<TransaccionPey>('GET', `/transaction/${id(transaccionId)}`),
    /** GET /transaction/bank-account/{id}: pagos recibidos por la cuenta, 80 por página. */
    pagosDeCuenta: (bankAccountId: string, nextToken?: string) =>
      llamar<PaginaPey>('GET', `/transaction/bank-account/${id(bankAccountId)}${pagina(nextToken)}`),
  };
}

export type ClientePey = ReturnType<typeof crearClientePey>;
