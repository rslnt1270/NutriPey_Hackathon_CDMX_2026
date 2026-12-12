// Conciliador de pagos de cuenta (#16, segunda entrega). Recorre GET /transaction/bank-account/{id}
// de cada cooperativa y pasa cada pago por acreditarRecarga con fuente CONCILIADOR: la misma puerta
// que el webhook, idempotente por pey_transaction_id. No escribe SQL: solo lee `cooperativa` y
// `recarga` para correlacionar; las incidencias las registra el ledger.
// Nunca lee ni registra `metadata` (puede traer la CLABE del pagador).
import { createHash, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { ErrorEntrada, ErrorInterno, type EvidenciaCodi, type ResultadoAcreditacion } from '../ledger/index.ts';
import { ErrorPey, type ClientePey } from './cliente.ts';
import { ErrorPaginacion, recorrerPagosDeCuenta, type PagoPey } from './conciliacion.ts';
import { SIN_RECARGA, buscarRecarga } from './webhook.ts';

export type DependenciasConciliador = {
  db: () => pg.Pool;
  cliente: Pick<ClientePey, 'pagosDeCuenta'>;
  acreditarRecarga: (input: { origen: 'CODI'; recargaId: string; evidencia: EvidenciaCodi }) => Promise<ResultadoAcreditacion>;
  maxPaginas?: number;
};

/**
 * Solo conteos: sin ids, montos ni datos del pagador. `sinMonto`: monto no convertible, $0 o sobre
 * el tope; no se acredita y el ledger no deja incidencia.
 */
type Conteo = 'cuentas' | 'cuentasIncompletas' | 'cuentasNoVisibles' | 'pagos' | 'acreditados' | 'duplicados' | 'sinRecarga' | 'incidencias' | 'sinMonto' | 'errores';
export type ResumenConciliacion = { estado: 'COMPLETO' | 'PARCIAL' } & Record<Conteo, number>;

function vacio(): ResumenConciliacion {
  return { estado: 'COMPLETO', cuentas: 0, cuentasIncompletas: 0, cuentasNoVisibles: 0, pagos: 0, acreditados: 0, duplicados: 0,
    sinRecarga: 0, incidencias: 0, sinMonto: 0, errores: 0 };
}

function evidenciaDe(pago: PagoPey, bankAccountId: string, montoCentavos: number): { evidencia: EvidenciaCodi; qr: boolean | null } {
  const t = pago.transaccion;
  // payableId del QR es el `id` que devolvió POST /codi/qr (recarga.pey_codi_qr_id). En push se
  // correlaciona por el id del pago, como el webhook. Sin tipo conocido no hay correlación.
  const qr = t.payableType === 'API_CODI_QR' ? true : t.payableType === 'API_CODI_PN' ? false : null;
  return {
    qr,
    evidencia: {
      fuente: 'CONCILIADOR',
      webhookId: null,
      peyTransactionId: t.id,
      // La cuenta consultada: pey solo devuelve pagos recibidos por ella.
      bankAccountId,
      montoCentavos,
      // Ausente o de otro tipo: el ledger la trata como inválida y manda el pago a revisión.
      pagadoEn: typeof t.datePaid === 'number' ? t.datePaid : Number.NaN,
      codiQrId: qr === true && typeof t.payableId === 'string' && t.payableId !== '' ? t.payableId : null,
    },
  };
}

type Paso = 'acreditados' | 'duplicados' | 'sinRecarga' | 'incidencias' | 'sinMonto' | 'errores' | 'DETENER';

async function procesar(deps: DependenciasConciliador, db: pg.Pool, pago: PagoPey, bankAccountId: string): Promise<Paso> {
  const peyTransactionId = pago.transaccion.id;
  if (pago.montoCentavos === null) {
    console.warn('conciliador: pago sin monto acreditable', { peyTransactionId });
    return 'sinMonto';
  }
  try {
    const { evidencia, qr } = evidenciaDe(pago, bankAccountId, pago.montoCentavos);
    const recargaId = qr === null ? SIN_RECARGA : await buscarRecarga(db, evidencia, qr);
    const r = await deps.acreditarRecarga({ origen: 'CODI', recargaId, evidencia });
    if (r.ok) return r.yaAcreditada ? 'duplicados' : 'acreditados';
    return r.motivo === 'RECARGA_NO_ENCONTRADA' ? 'sinRecarga' : 'incidencias';
  } catch (error) {
    // Monto sobre el tope o id fuera de forma: reintentar no cambia nada.
    if (error instanceof ErrorEntrada) {
      console.warn('conciliador: pago rechazado por el ledger', { peyTransactionId, campo: error.campo });
      return 'sinMonto';
    }
    console.error('conciliador: fallo al acreditar', { peyTransactionId, error: error instanceof Error ? error.name : 'desconocido' });
    // Invariante rota en un pago: se sigue con los demás. Lo transitorio (BD caída, 503 del
    // ledger) detiene la cuenta: la siguiente corrida la repite completa.
    const codigo = (error as { code?: unknown } | null)?.code;
    const errorSqlPermanente = typeof codigo === 'string' && /^(22|23|28|42)[A-Z0-9]{3}$/.test(codigo);
    return error instanceof ErrorInterno || errorSqlPermanente ? 'errores' : 'DETENER';
  }
}

/** Concilia una cuenta receptora. Un recorrido incompleto deja la cuenta como incompleta. */
export async function conciliarCuenta(deps: DependenciasConciliador, bankAccountId: string): Promise<ResumenConciliacion> {
  const resumen = { ...vacio(), cuentas: 1 };
  let completa = true;
  try {
    const db = deps.db();
    for await (const pago of recorrerPagosDeCuenta(deps.cliente, bankAccountId, { maxPaginas: deps.maxPaginas })) {
      resumen.pagos++;
      const paso = await procesar(deps, db, pago, bankAccountId);
      if (paso === 'DETENER') {
        resumen.errores++;
        completa = false;
        break;
      }
      resumen[paso]++;
    }
  } catch (error) {
    if (error instanceof ErrorPey && error.status === 404 && resumen.pagos === 0) {
      resumen.cuentasNoVisibles = 1;
      console.warn('conciliador: cuenta no visible', { requestId: error.requestId });
    } else {
      completa = false;
      if (error instanceof ErrorPey) {
        console.warn('conciliador: recorrido incompleto', { status: error.status, tipo: error.tipo, requestId: error.requestId });
      } else if (error instanceof ErrorPaginacion) {
        console.warn('conciliador: recorrido incompleto', { paginas: error.paginas });
      } else {
        resumen.errores++;
        console.error('conciliador: fallo de cuenta', { error: error instanceof Error ? error.name : 'desconocido' });
      }
    }
  }
  if (!completa) resumen.cuentasIncompletas = 1;
  resumen.estado = completa && resumen.errores === 0 && resumen.sinMonto === 0 ? 'COMPLETO' : 'PARCIAL';
  return resumen;
}

/** Concilia todas las cooperativas con cuenta registrada en pey, aunque estén inactivas. */
export async function conciliarCooperativas(deps: DependenciasConciliador): Promise<ResumenConciliacion> {
  const cuentas = (await deps.db().query<{ bank: string }>(
    'SELECT pey_bank_account_id AS bank FROM cooperativa WHERE pey_bank_account_id IS NOT NULL ORDER BY id')).rows;
  const total = vacio();
  for (const { bank } of cuentas) {
    const r = await conciliarCuenta(deps, bank);
    for (const k of Object.keys(total) as (keyof ResumenConciliacion)[]) if (k !== 'estado') total[k] += r[k];
    if (r.estado === 'PARCIAL') total.estado = 'PARCIAL';
  }
  return total;
}

const respuesta = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const sha = (v: string) => createHash('sha256').update(v).digest();

/** Largo mínimo de CRON_SECRET: uno más corto se trata como no configurado. */
export const MIN_CRON_SECRET = 32;

/**
 * Manejador de POST /api/cron/conciliar. Exige `Authorization: Bearer <CRON_SECRET>`, comparado en
 * tiempo constante. Sin secreto (o uno corto) falla cerrado con 500 sin consultar nada.
 * 200 si la conciliación terminó completa; 503 si quedó parcial; ambos con el resumen numérico.
 */
export function crearCronConciliacion(p: { secreto: string | undefined; conciliar: () => Promise<ResumenConciliacion> }) {
  return async function manejar(req: Request): Promise<Response> {
    if (!p.secreto || p.secreto.length < MIN_CRON_SECRET) {
      console.error('cron conciliar: CRON_SECRET ausente o de menos de 32 caracteres');
      return respuesta(500, { error: 'INTERNO' });
    }
    const recibido = req.headers.get('authorization') ?? '';
    // Hash de ambos: timingSafeEqual exige el mismo largo y así no se filtra el del secreto.
    if (!timingSafeEqual(sha(recibido), sha(`Bearer ${p.secreto}`))) {
      return respuesta(401, { error: 'NO_AUTORIZADO' });
    }
    try {
      const resumen = await p.conciliar();
      return respuesta(resumen.estado === 'COMPLETO' ? 200 : 503, resumen);
    } catch (error) {
      console.error('cron conciliar: falló', error instanceof Error ? error.name : 'desconocido');
      return respuesta(500, { error: 'INTERNO' });
    }
  };
}
