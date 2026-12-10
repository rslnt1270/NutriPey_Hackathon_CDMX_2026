// Webhook de pey (#9). Orden de la skill pey-codi: cuerpo crudo, firma, registro del webhook-id,
// correlación y acreditación. Payload documentado en docs.pey.mx/docs/webhooks/codi/{qr,pn}
// (el objeto `webhooks` del OpenAPI 2026-10-20 viene vacío). Nunca registra el payload, la CLABE
// de metadata ni el secreto.
import type pg from 'pg';
import { Webhook } from 'standardwebhooks';
import { ErrorEntrada, ErrorInterno, type EvidenciaCodi, type ResultadoAcreditacion } from '../ledger/index.ts';

const PAGO_QR = 'codi.qr.payment_received';
const PAGO_PN = 'codi.pn.payment_received';
/** gen_random_uuid nunca produce el UUID nulo: con él acreditarRecarga deja RECARGA_NO_ENCONTRADA. */
export const SIN_RECARGA = '00000000-0000-0000-0000-000000000000';

export type ResultadoWebhook = 'ACREDITADO' | 'DUPLICADO' | 'SIN_RECARGA' | 'INCIDENCIA' | 'IGNORADO';

export type DependenciasWebhook = {
  secreto: string | undefined;
  db: () => pg.Pool;
  acreditarRecarga: (input: { origen: 'CODI'; recargaId: string; evidencia: EvidenciaCodi }) => Promise<ResultadoAcreditacion>;
};

/**
 * `amount` de pey (pesos, número JSON) a centavos con aritmética entera sobre su texto.
 * `fuente` es el literal tal como vino en el cuerpo crudo: JSON.parse redondea
 * `1.00000000000000001` a `1`, y ese pago debe ir a revisión, no acreditarse como $1.00.
 * Más de 2 decimales, notación científica, negativos o no finitos dan ErrorEntrada.
 */
export function pesosACentavos(amount: unknown, fuente?: string): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new ErrorEntrada('amount');
  const partes = /^(0|[1-9][0-9]{0,12})(?:\.([0-9]{1,2}))?$/.exec(typeof fuente === 'string' ? fuente : String(amount));
  if (!partes) throw new ErrorEntrada('amount');
  return Number(partes[1]) * 100 + Number((partes[2] ?? '').padEnd(2, '0'));
}

function textoDe(p: Record<string, unknown>, campo: string): string {
  const valor = p[campo];
  if (typeof valor !== 'string') throw new ErrorEntrada(campo);
  return valor;
}

/** JSON.parse que conserva el literal de cada `amount` (context.source, Node 22+). */
function parsear(crudo: string): { payload: unknown; fuenteAmount: (holder: object) => string | undefined } {
  const fuentes = new WeakMap<object, string>();
  const reviver = function (this: object, clave: string, valor: unknown, ctx?: { source?: string }) {
    if (clave === 'amount' && typeof valor === 'number' && ctx?.source) fuentes.set(this, ctx.source);
    return valor;
  };
  const payload: unknown = JSON.parse(crudo, reviver as (this: unknown, k: string, v: unknown) => unknown);
  return { payload, fuenteAmount: (holder) => fuentes.get(holder) };
}

function evidenciaDe(p: Record<string, unknown>, webhookId: string, qr: boolean, fuenteAmount?: string): EvidenciaCodi {
  return {
    fuente: 'WEBHOOK',
    webhookId,
    peyTransactionId: textoDe(p, 'transactionId'),
    bankAccountId: textoDe(p, 'bankAccountId'),
    montoCentavos: pesosACentavos(p.amount, fuenteAmount),
    // Fecha ausente o con otro tipo: el ledger la trata como inválida y manda el pago a revisión.
    pagadoEn: typeof p.datePaid === 'number' ? p.datePaid : Number.NaN,
    // QR sin codiQrId no correlaciona: queda como incidencia RECARGA_NO_ENCONTRADA, no se ignora.
    codiQrId: qr && typeof p.codiQrId === 'string' ? p.codiQrId : null,
  };
}

/** QR por pey_codi_qr_id; push por pey_transaction_id. Solo lectura. La usa también el conciliador (#16). */
export async function buscarRecarga(db: pg.Pool, e: EvidenciaCodi, qr: boolean): Promise<string> {
  if (qr && e.codiQrId === null) return SIN_RECARGA;
  const [columna, valor] = qr ? ['pey_codi_qr_id', e.codiQrId] : ['pey_transaction_id', e.peyTransactionId];
  const fila = (await db.query<{ id: string }>(`SELECT id FROM recarga WHERE ${columna} = $1`, [valor])).rows[0];
  return fila?.id ?? SIN_RECARGA;
}

function clasificar(r: ResultadoAcreditacion): ResultadoWebhook {
  if (r.ok) return r.yaAcreditada ? 'DUPLICADO' : 'ACREDITADO';
  return r.motivo === 'RECARGA_NO_ENCONTRADA' ? 'SIN_RECARGA' : 'INCIDENCIA';
}

/**
 * Lo que se guarda en webhook_evento.payload, ya verificada la firma.
 * - Toda clave que contenga "clabe", en cualquier nivel, se reduce a sus últimos 4 caracteres:
 *   es un dato financiero del tutor.
 * - `\u0000` se cambia por U+FFFD: PostgreSQL lo rechaza en jsonb, el evento nunca se guardaría
 *   y cada reenvío idéntico de pey recibiría 503 para siempre.
 */
export function payloadParaGuardar(crudo: string, payload: unknown): string {
  let cambio = false;
  const ocultar = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(ocultar);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => {
      if (/clabe/i.test(k) && x !== null && typeof x !== 'object') {
        cambio = true;
        return [k, '…' + String(x).slice(-4)];
      }
      return [k, ocultar(x)];
    }));
  };
  const oculto = ocultar(payload);
  const texto = cambio ? JSON.stringify(oculto) : crudo;
  // Solo escapes \u0000 reales: un número par de barras antes no es escape.
  return texto.replace(/(?<!\\)((?:\\\\)*)\\u0000/g, '$1\\ufffd');
}

const respuesta = (status: number, body: Record<string, string>, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export function crearWebhookPey(deps: DependenciasWebhook) {
  return async function recibir(req: Request): Promise<Response> {
    const crudo = await req.text();
    // Falla de configuración nuestra, no del remitente: 5xx para que pey reintente cuando se corrija.
    if (!deps.secreto) {
      console.error('webhook pey: PEY_WEBHOOK_SECRET no configurado');
      return respuesta(500, { error: 'INTERNO' });
    }
    const webhookId = req.headers.get('webhook-id') ?? '';
    try {
      new Webhook(deps.secreto).verify(crudo, {
        'webhook-id': webhookId,
        'webhook-timestamp': req.headers.get('webhook-timestamp') ?? '',
        'webhook-signature': req.headers.get('webhook-signature') ?? '',
      }, { jsonParse: false });
    } catch {
      return respuesta(401, { error: 'FIRMA_INVALIDA' });
    }

    // Firmado por pey pero imposible de leer o de guardar: puede ser un pago real, así que 5xx
    // (pey reenvía y queda en logs) en vez de 4xx, que lo perdería sin rastro.
    let payload: unknown;
    let fuenteAmount: (holder: object) => string | undefined;
    try {
      ({ payload, fuenteAmount } = parsear(crudo));
    } catch {
      console.error('webhook pey: cuerpo firmado que no es JSON');
      return respuesta(500, { error: 'INTERNO' });
    }
    if (webhookId.length > 200) {
      console.error('webhook pey: webhook-id de más de 200 caracteres');
      return respuesta(500, { error: 'INTERNO' });
    }
    const p = (payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
    const tipo = typeof p.type === 'string' && p.type.length >= 1 && p.type.length <= 100 ? p.type : 'DESCONOCIDO';

    let db: pg.Pool | undefined;
    // Condicional: entre entregas simultáneas del mismo evento solo la primera cierra la fila.
    const cerrar = async (resultado: ResultadoWebhook) => {
      await db!.query(`UPDATE webhook_evento SET estado = 'PROCESADO', resultado = $2, procesado_en = now(), intentos = intentos + 1
        WHERE webhook_id = $1 AND estado = 'PENDIENTE'`, [webhookId, resultado]);
      return respuesta(200, { resultado });
    };
    try {
      db = deps.db();
      await db.query(`INSERT INTO webhook_evento(webhook_id, tipo, payload) VALUES ($1, $2, $3::jsonb)
        ON CONFLICT (webhook_id) DO NOTHING`, [webhookId, tipo, payloadParaGuardar(crudo, payload)]);
      const previo = (await db.query<{ estado: string; resultado: string | null }>(
        'SELECT estado, resultado FROM webhook_evento WHERE webhook_id = $1', [webhookId])).rows[0];
      if (previo?.estado === 'PROCESADO') return respuesta(200, { resultado: previo.resultado ?? 'IGNORADO' });
      if (tipo !== PAGO_QR && tipo !== PAGO_PN) return await cerrar('IGNORADO');

      const qr = tipo === PAGO_QR;
      const evidencia = evidenciaDe(p, webhookId, qr, fuenteAmount(p));
      const recargaId = await buscarRecarga(db, evidencia, qr);
      return await cerrar(clasificar(await deps.acreditarRecarga({ origen: 'CODI', recargaId, evidencia })));
    } catch (error) {
      // Payload firmado pero malformado: reenviarlo nunca cambiaría el resultado. Queda guardado
      // y se responde 200 para cortar los reenvíos. Si es un pago, es dinero real que no se pudo
      // acreditar: queda como INCIDENCIA (no IGNORADO) para que el conciliador (#16) y la
      // cooperativa lo encuentren.
      if (error instanceof ErrorEntrada && db) {
        try {
          return await cerrar(tipo === PAGO_QR || tipo === PAGO_PN ? 'INCIDENCIA' : 'IGNORADO');
        } catch { /* sigue como reintentable */ }
      }
      await db?.query(`UPDATE webhook_evento SET intentos = intentos + 1 WHERE webhook_id = $1 AND estado = 'PENDIENTE'`,
        [webhookId]).catch(() => undefined);
      console.error('webhook pey: evento queda PENDIENTE', error instanceof Error ? error.name : 'desconocido');
      // 5xx en ambos casos: pey reenvía el mismo evento y la acreditación es idempotente.
      if (error instanceof ErrorInterno) return respuesta(500, { error: 'INTERNO' });
      return respuesta(503, { error: 'REINTENTAR' }, { 'Retry-After': '1' });
    }
  };
}
