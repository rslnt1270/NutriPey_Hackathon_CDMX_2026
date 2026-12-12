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
type Conteo = 'cuentas' | 'cuentasConContinuacion' | 'cuentasIncompletas' | 'cuentasNoVisibles' | 'pagos' | 'acreditados' | 'duplicados' | 'sinRecarga' | 'incidencias' | 'sinMonto' | 'errores';
export type ResumenConciliacion = { estado: 'COMPLETO' | 'PARCIAL' } & Record<Conteo, number>;

function vacio(): ResumenConciliacion {
  return { estado: 'COMPLETO', cuentas: 0, cuentasConContinuacion: 0, cuentasIncompletas: 0, cuentasNoVisibles: 0, pagos: 0, acreditados: 0, duplicados: 0,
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

type Cursor = { cooperativa: string; bank: string; token: string | null; version: string | null };

// Una ejecución que perdió la carrera conserva el avance ya confirmado por la otra.
async function guardarCursor(db: pg.Pool, cursor: Cursor, siguiente: string | null) {
  const params = [cursor.cooperativa, cursor.bank, siguiente];
  if (cursor.version === null) {
    await db.query(`INSERT INTO cursor_conciliacion(cooperativa_id,bank_account_id,next_token)
      SELECT id,pey_bank_account_id,$3 FROM cooperativa WHERE id=$1 AND pey_bank_account_id=$2
      ON CONFLICT (cooperativa_id) DO NOTHING`, params);
  } else {
    await db.query(`UPDATE cursor_conciliacion c SET bank_account_id=$2,next_token=$3,version=c.version+1
      FROM cooperativa co WHERE co.id=$1 AND co.pey_bank_account_id=$2 AND c.cooperativa_id=co.id AND c.version=$4`,
    [...params, cursor.version]);
  }
}

/** Concilia una cuenta receptora. Un recorrido incompleto deja la cuenta como incompleta. */
export async function conciliarCuenta(deps: DependenciasConciliador, bankAccountId: string, cursor?: Cursor): Promise<ResumenConciliacion> {
  const resumen = { ...vacio(), cuentas: 1 };
  let completa = true;
  try {
    const db = deps.db();
    async function procesarLote(opciones: NonNullable<Parameters<typeof recorrerPagosDeCuenta>[2]>, cliente = deps.cliente) {
      for await (const pago of recorrerPagosDeCuenta(cliente, bankAccountId, opciones)) {
        resumen.pagos++;
        const paso = await procesar(deps, db, pago, bankAccountId);
        if (paso === 'DETENER') {
          resumen.errores++;
          completa = false;
          return;
        }
        resumen[paso]++;
      }
    }
    // Al reanudar un lote histórico, atender también los pagos de la página más reciente.
    if (cursor?.token) await procesarLote({ maxPaginas: 1, alCompletarLote: () => {} });
    let siguiente: string | null | undefined;
    if (completa) {
      const cliente = deps.cliente;
      let primerToken = cursor?.token;
      // Solo el rechazo del token persistido reinicia el historial. Un error en otra
      // página mantiene la posición anterior para reproducir toda la parte incompleta.
      const clienteConCursor = {
        async pagosDeCuenta(id: string, token?: string) {
          const esReanudacion = !!primerToken && token === primerToken;
          primerToken = null;
          try {
            return await cliente.pagosDeCuenta(id, token);
          } catch (error) {
            if (cursor && esReanudacion && error instanceof ErrorPey && (error.status === 400 || error.status === 404)) {
              await guardarCursor(db, cursor, null);
              throw new Error('Cursor rechazado por pey', { cause: error });
            }
            throw error;
          }
        },
      };
      await procesarLote({
        maxPaginas: deps.maxPaginas, tokenInicial: cursor?.token ?? undefined,
        alCompletarLote: cursor ? (token) => { siguiente = token; } : undefined,
      }, clienteConCursor);
    }
    if (cursor && siguiente !== undefined && completa && !resumen.errores && !resumen.sinMonto) {
      await guardarCursor(db, cursor, siguiente);
      if (siguiente !== null) resumen.cuentasConContinuacion = 1;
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
  const cuentas = (await deps.db().query<Cursor>(
    `SELECT co.id AS cooperativa,co.pey_bank_account_id AS bank,c.version,
       CASE WHEN c.bank_account_id=co.pey_bank_account_id THEN c.next_token END AS token
     FROM cooperativa co LEFT JOIN cursor_conciliacion c ON c.cooperativa_id=co.id
     WHERE co.pey_bank_account_id IS NOT NULL ORDER BY co.id`)).rows;
  const total = vacio();
  for (const cursor of cuentas) {
    const r = await conciliarCuenta(deps, cursor.bank, cursor);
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
