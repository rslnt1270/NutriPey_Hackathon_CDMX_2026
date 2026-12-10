// acreditarRecarga, origen CODI (docs/contratos/ledger.md §3). El efectivo llega en la segunda
// entrega de #7. El ledger no llama a pey: confía en la evidencia que arma quien ya verificó el origen
// (webhook con firma o conciliador con la API key) y la compara contra lo guardado.
import type pg from 'pg';
import { enTransaccion, poolPorDefecto } from './db.ts';
import { ErrorEntrada, ErrorInterno, centavosDeBd, validarMontoOperacion, type Centavos } from './index.ts';

export type EvidenciaCodi = {
  fuente: 'WEBHOOK' | 'CONCILIADOR';
  peyTransactionId: string;
  bankAccountId: string;
  montoCentavos: Centavos;
  pagadoEn: number; // datePaid de pey en segundos Unix UTC
  codiQrId: string | null;
  webhookId: string | null;
};

export type MotivoRechazoRecarga = 'RECARGA_NO_ENCONTRADA' | 'MONTO_DISTINTO' | 'CUENTA_DISTINTA' | 'NO_CORRELACIONA'
  | 'PAGO_ADICIONAL' | 'REVISION_MANUAL' | 'LIMITE_EFECTIVO';

export type ResultadoAcreditacion =
  | { ok: true; transaccionId: string; saldoCentavos: Centavos; yaAcreditada: boolean }
  | { ok: false; motivo: MotivoRechazoRecarga };

const MAX_PAGADO_EN = 253_402_300_799; // 9999-12-31T23:59:59Z en segundos
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function texto(valor: unknown, campo: string, nulo = false): string | null {
  if (nulo && valor === null) return null;
  if (typeof valor !== 'string' || valor.length < 1 || valor.length > 200) throw new ErrorEntrada(campo);
  return valor;
}

/** Valida la forma de la evidencia. pagadoEn inválido no es error de entrada: va a revisión (C2). */
function validarEvidencia(e: EvidenciaCodi): { pagadoEn: number | null } {
  if (!e || typeof e !== 'object') throw new ErrorEntrada('evidencia');
  if (e.fuente !== 'WEBHOOK' && e.fuente !== 'CONCILIADOR') throw new ErrorEntrada('fuente');
  texto(e.peyTransactionId, 'peyTransactionId');
  texto(e.bankAccountId, 'bankAccountId');
  texto(e.codiQrId, 'codiQrId', true);
  texto(e.webhookId, 'webhookId', true);
  if ((e.fuente === 'WEBHOOK') !== (e.webhookId !== null)) throw new ErrorEntrada('webhookId');
  validarMontoOperacion(e.montoCentavos);
  // Acotado a 9999-12-31: fuera de ese rango to_timestamp desborda (22008) y el pago quedaría
  // atascado en reintentos sin incidencia. Lo que no cabe se trata como fecha inválida.
  const valido = typeof e.pagadoEn === 'number' && Number.isSafeInteger(e.pagadoEn) && e.pagadoEn >= 0
    && e.pagadoEn <= MAX_PAGADO_EN;
  return { pagadoEn: valido ? e.pagadoEn : null };
}

type Recarga = {
  id: string; escuela_id: string; cooperativa_id: string; estudiante_id: string; metodo: string;
  monto_centavos: string; pey_codi_qr_id: string | null; pey_transaction_id: string | null; status: string;
  bank_account_id: string | null; a_tiempo: boolean | null;
};

async function saldoAnticipo(c: pg.PoolClient, estudianteId: string): Promise<Centavos> {
  const r = await c.query("SELECT saldo_centavos FROM cuenta_ledger WHERE estudiante_id=$1 AND tipo='ANTICIPO_ALUMNO'", [estudianteId]);
  if (r.rowCount !== 1) throw new ErrorInterno('Anticipo inexistente tras acreditar');
  return centavosDeBd(r.rows[0].saldo_centavos);
}

export function crearRecargas(db: pg.Pool) {
  async function acreditarRecarga(input: { origen: 'CODI'; recargaId: string; evidencia: EvidenciaCodi }): Promise<ResultadoAcreditacion> {
    if (!input || input.origen !== 'CODI') throw new ErrorEntrada('origen');
    if (typeof input.recargaId !== 'string' || !UUID.test(input.recargaId)) throw new ErrorEntrada('recargaId');
    const e = input.evidencia;
    const { pagadoEn } = validarEvidencia(e);

    return enTransaccion(db, async (c) => {
      // Incidencia deduplicada por pago: repetir la evidencia no la borra ni la reabre.
      const incidencia = (motivo: MotivoRechazoRecarga, recargaId: string | null) => c.query(
        `INSERT INTO incidencia_pago(pey_transaction_id,recarga_id,fuente,motivo,bank_account_id,monto_centavos,pagado_en)
         VALUES ($1,$2,$3,$4,$5,$6, to_timestamp($7))
         ON CONFLICT (pey_transaction_id) WHERE webhook_id IS NULL DO NOTHING`,
        [e.peyTransactionId, recargaId, e.fuente, motivo, e.bankAccountId, e.montoCentavos, pagadoEn]);

      const r = (await c.query<Recarga>(
        `SELECT r.*, co.pey_bank_account_id AS bank_account_id, to_timestamp($2) <= r.expira_en AS a_tiempo
           FROM recarga r JOIN cooperativa co ON co.id = r.cooperativa_id
          WHERE r.id = $1 FOR UPDATE OF r`, [input.recargaId, pagadoEn])).rows[0];
      if (!r) {
        await incidencia('RECARGA_NO_ENCONTRADA', null);
        return { ok: false, motivo: 'RECARGA_NO_ENCONTRADA' };
      }

      // El vínculo inmutable decide antes que el estado mutable (A6).
      const vinculo = (await c.query<{ transaccion_id: string; pey_transaction_id: string | null }>(
        'SELECT transaccion_id, pey_transaction_id FROM acreditacion_recarga WHERE recarga_id=$1', [r.id])).rows[0];
      if (vinculo) {
        if (vinculo.pey_transaction_id === e.peyTransactionId) {
          return { ok: true, transaccionId: vinculo.transaccion_id, saldoCentavos: await saldoAnticipo(c, r.estudiante_id), yaAcreditada: true };
        }
        await incidencia('PAGO_ADICIONAL', r.id);
        return { ok: false, motivo: 'PAGO_ADICIONAL' };
      }

      const otraRecarga = (await c.query('SELECT 1 FROM acreditacion_recarga WHERE pey_transaction_id=$1', [e.peyTransactionId])).rowCount;
      const motivo: MotivoRechazoRecarga | null =
        r.bank_account_id === null || r.bank_account_id !== e.bankAccountId ? 'CUENTA_DISTINTA'
        : otraRecarga || !(r.metodo === 'CODI_QR' ? e.codiQrId !== null && e.codiQrId === r.pey_codi_qr_id
          : r.metodo === 'CODI_PN' && e.peyTransactionId === r.pey_transaction_id) ? 'NO_CORRELACIONA'
        : centavosDeBd(r.monto_centavos) !== e.montoCentavos ? 'MONTO_DISTINTO'
        : pagadoEn === null || r.a_tiempo !== true || !['PENDIENTE', 'EXPIRADA'].includes(r.status) ? 'REVISION_MANUAL'
        : null;
      if (motivo) {
        await incidencia(motivo, r.id);
        if (r.status !== 'REVISION') await c.query("UPDATE recarga SET status='REVISION' WHERE id=$1", [r.id]);
        return { ok: false, motivo };
      }

      // Cuentas: se crean si faltan (nacen en cero) y se bloquean en orden ascendente de id.
      await c.query(
        `INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,estudiante_id,tipo)
         VALUES ($1,$2,NULL,'BANCO'), ($1,$2,$3,'ANTICIPO_ALUMNO') ON CONFLICT DO NOTHING`,
        [r.escuela_id, r.cooperativa_id, r.estudiante_id]);
      const cuentas = (await c.query<{ id: string; tipo: string }>(
        `SELECT id, tipo FROM cuenta_ledger WHERE cooperativa_id=$1
            AND ((tipo='BANCO' AND estudiante_id IS NULL) OR (tipo='ANTICIPO_ALUMNO' AND estudiante_id=$2))
          ORDER BY id FOR UPDATE`, [r.cooperativa_id, r.estudiante_id])).rows;
      const banco = cuentas.find((x) => x.tipo === 'BANCO')?.id;
      const anticipo = cuentas.find((x) => x.tipo === 'ANTICIPO_ALUMNO')?.id;
      if (!banco || !anticipo || cuentas.length !== 2) throw new ErrorInterno('Cuentas de la recarga inconsistentes');

      const transaccionId = (await c.query<{ id: string }>(
        `INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
         VALUES ($1,$2,$3,'RECARGA_CODI',$4,$5) RETURNING id`,
        [r.escuela_id, r.cooperativa_id, r.estudiante_id, e.peyTransactionId, e.montoCentavos])).rows[0].id;
      await c.query(
        `INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
         VALUES ($1,$2,$3,'DEBITO',$5), ($1,$2,$4,'CREDITO',$5)`,
        [transaccionId, r.cooperativa_id, banco, anticipo, e.montoCentavos]);
      await c.query('INSERT INTO acreditacion_recarga(recarga_id,cooperativa_id,transaccion_id,pey_transaction_id) VALUES ($1,$2,$3,$4)',
        [r.id, r.cooperativa_id, transaccionId, e.peyTransactionId]);
      await c.query("UPDATE recarga SET status='PAGADA', pagada_en=to_timestamp($2) WHERE id=$1", [r.id, pagadoEn]);
      return { ok: true, transaccionId, saldoCentavos: await saldoAnticipo(c, r.estudiante_id), yaAcreditada: false };
    });
  }
  return { acreditarRecarga };
}

/** Instancia con el pool de la app; la reexporta src/server/ledger/index.ts. */
export function acreditarRecarga(input: Parameters<ReturnType<typeof crearRecargas>['acreditarRecarga']>[0]) {
  return crearRecargas(poolPorDefecto()).acreditarRecarga(input);
}
