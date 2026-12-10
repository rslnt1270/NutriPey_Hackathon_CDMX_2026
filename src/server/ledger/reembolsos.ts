// registrarReembolso (RN-05, #29; contrato §3): registra una transferencia que la cooperativa ya hizo
// fuera de la plataforma. Idempotente por el registro de intención (§1); no mueve dinero real.
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { enTransaccion, poolPorDefecto } from './db.ts';
import { ErrorEntrada, ErrorIdempotencia, ErrorInterno, ErrorNoAutorizado, centavosDeBd, validarMontoOperacion, type Centavos } from './index.ts';

export type MotivoReembolso = 'BAJA_ALUMNO' | 'SOLICITUD_TUTOR' | 'CORRECCION';

export type EntradaReembolso = {
  idempotencyKey: string; operadorId: string; cooperativaId: string; estudianteId: string;
  montoCentavos: Centavos; referenciaTransferencia: string; motivo: MotivoReembolso;
};

export type ResultadoReembolso =
  | { ok: true; transaccionId: string; saldoCentavos: Centavos }
  | { ok: false; motivo: 'SALDO_INSUFICIENTE' | 'ALUMNO_DE_OTRA_COOPERATIVA' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Clave de rastreo SPEI: hasta 30 alfanuméricos. 16 o 18 dígitos parecen tarjeta o CLABE: se rechazan
// para que ningún dato bancario del tutor quede en la auditoría.
const REFERENCIA = /^[A-Za-z0-9]{1,30}$/;
const PARECE_CUENTA = /^(?:[0-9]{16}|[0-9]{18})$/;
const MOTIVOS: readonly string[] = ['BAJA_ALUMNO', 'SOLICITUD_TUTOR', 'CORRECCION'];

function uuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorEntrada(campo);
  return valor.toLowerCase();
}

/** Valida antes de abrir cualquier transacción y devuelve la entrada normalizada. */
function validar(input: EntradaReembolso): EntradaReembolso {
  if (!input || typeof input !== 'object') throw new ErrorEntrada('entrada');
  const ref = input.referenciaTransferencia;
  if (typeof ref !== 'string' || !REFERENCIA.test(ref) || PARECE_CUENTA.test(ref)) throw new ErrorEntrada('referenciaTransferencia');
  if (typeof input.motivo !== 'string' || !MOTIVOS.includes(input.motivo)) throw new ErrorEntrada('motivo');
  return {
    idempotencyKey: uuid(input.idempotencyKey, 'idempotencyKey'),
    operadorId: uuid(input.operadorId, 'operadorId'),
    cooperativaId: uuid(input.cooperativaId, 'cooperativaId'),
    estudianteId: uuid(input.estudianteId, 'estudianteId'),
    montoCentavos: validarMontoOperacion(input.montoCentavos),
    referenciaTransferencia: ref.toUpperCase(),
    motivo: input.motivo,
  };
}

/** Entrada canónica (§1): claves en orden alfabético, sin espacios, sin operadorId. */
function hashEntrada(e: EntradaReembolso): Buffer {
  const canonica = JSON.stringify({
    cooperativaId: e.cooperativaId, estudianteId: e.estudianteId, montoCentavos: e.montoCentavos, motivo: e.motivo,
    operacion: 'REEMBOLSO', referenciaTransferencia: e.referenciaTransferencia,
  });
  return createHash('sha256').update(canonica).digest();
}

/** ADMIN activo de la cooperativa. FOR SHARE: una baja concurrente espera a que confirme el reembolso. */
async function autorizar(c: pg.PoolClient, e: EntradaReembolso): Promise<void> {
  const r = await c.query(
    "SELECT 1 FROM operador WHERE id=$1 AND cooperativa_id=$2 AND activo AND rol='ADMIN' FOR SHARE", [e.operadorId, e.cooperativaId]);
  if (r.rowCount !== 1) throw new ErrorNoAutorizado();
}

export function crearReembolsos(db: pg.Pool) {
  async function registrarReembolso(input: EntradaReembolso): Promise<ResultadoReembolso> {
    const e = validar(input);
    const hash = hashEntrada(e);

    // 1. Alta de la intención en su propia transacción; sobrevive a cualquier rollback posterior.
    //    Se autoriza antes, para que nadie sin permiso pueda atar una llave a una entrada.
    const intentoId = await enTransaccion(db, async (c) => {
      await autorizar(c, e);
      await c.query(
        `INSERT INTO intento_operacion(cooperativa_id,operacion,llave,hash_entrada) VALUES ($1,'REEMBOLSO',$2,$3)
         ON CONFLICT (cooperativa_id,operacion,llave) DO NOTHING`, [e.cooperativaId, e.idempotencyKey, hash]);
      const fila = (await c.query<{ id: string; hash_entrada: Buffer }>(
        "SELECT id, hash_entrada FROM intento_operacion WHERE cooperativa_id=$1 AND operacion='REEMBOLSO' AND llave=$2",
        [e.cooperativaId, e.idempotencyKey])).rows[0];
      if (!fila) throw new ErrorInterno('Intención de reembolso inexistente tras el alta');
      if (!fila.hash_entrada.equals(hash)) throw new ErrorIdempotencia();
      return fila.id;
    });

    // 2. Operación: intención, operador y cuentas bloqueados; todo se valida aquí dentro.
    return enTransaccion(db, async (c) => {
      const intento = (await c.query<{ estado: string; resultado: ResultadoReembolso | null }>(
        'SELECT estado, resultado FROM intento_operacion WHERE id=$1 FOR UPDATE', [intentoId])).rows[0];
      if (!intento) throw new ErrorInterno('Intención de reembolso perdida');
      await autorizar(c, e);
      if (intento.estado === 'CONFIRMADA' && intento.resultado) return intento.resultado;

      const rechazar = async (motivo: 'SALDO_INSUFICIENTE' | 'ALUMNO_DE_OTRA_COOPERATIVA'): Promise<ResultadoReembolso> => {
        await c.query("UPDATE intento_operacion SET estado='RECHAZADA', evaluaciones=evaluaciones+1, ultimo_motivo=$2 WHERE id=$1",
          [intentoId, motivo]);
        return { ok: false, motivo };
      };

      // Alumno de la escuela de esta cooperativa; si ya tiene anticipo, debe ser de esta cooperativa.
      const alumno = (await c.query<{ escuela_id: string }>(
        `SELECT co.escuela_id FROM estudiante es JOIN cooperativa co ON co.escuela_id = es.escuela_id AND co.id = $2
          WHERE es.id = $1 AND NOT EXISTS (SELECT 1 FROM cuenta_ledger k WHERE k.estudiante_id = es.id
            AND k.tipo = 'ANTICIPO_ALUMNO' AND k.cooperativa_id <> co.id)`, [e.estudianteId, e.cooperativaId])).rows[0];
      if (!alumno) return rechazar('ALUMNO_DE_OTRA_COOPERATIVA');

      // Una transferencia real no se registra dos veces con llaves distintas.
      const previa = await c.query('SELECT 1 FROM reembolso WHERE cooperativa_id=$1 AND referencia_transferencia=$2',
        [e.cooperativaId, e.referenciaTransferencia]);
      if (previa.rowCount) throw new ErrorIdempotencia('Referencia de transferencia ya registrada con otra llave');

      // BANCO nace en cero si falta (el anticipo pudo venir solo de efectivo). El anticipo no se crea:
      // sin cuenta no hay saldo que reembolsar.
      await c.query(`INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,estudiante_id,tipo) VALUES ($1,$2,NULL,'BANCO')
        ON CONFLICT DO NOTHING`, [alumno.escuela_id, e.cooperativaId]);
      const cuentas = (await c.query<{ id: string; tipo: string; saldo_centavos: string }>(
        `SELECT id, tipo, saldo_centavos FROM cuenta_ledger WHERE cooperativa_id=$1
            AND ((tipo='BANCO' AND estudiante_id IS NULL) OR (tipo='ANTICIPO_ALUMNO' AND estudiante_id=$2))
          ORDER BY id FOR UPDATE`, [e.cooperativaId, e.estudianteId])).rows;
      const banco = cuentas.find((x) => x.tipo === 'BANCO');
      const anticipo = cuentas.find((x) => x.tipo === 'ANTICIPO_ALUMNO');
      if (!banco || cuentas.length > 2) throw new ErrorInterno('Cuentas del reembolso inconsistentes');
      // Saldo leído con la cuenta bloqueada. El CHECK de la BD sigue como respaldo contra el sobregiro.
      if (!anticipo || centavosDeBd(anticipo.saldo_centavos) < e.montoCentavos) return rechazar('SALDO_INSUFICIENTE');

      const transaccionId = (await c.query<{ id: string }>(
        `INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
         VALUES ($1,$2,$3,'REEMBOLSO',$4,$5) RETURNING id`,
        [alumno.escuela_id, e.cooperativaId, e.estudianteId, e.idempotencyKey, e.montoCentavos])).rows[0].id;
      await c.query(
        `INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
         VALUES ($1,$2,$3,'DEBITO',$5), ($1,$2,$4,'CREDITO',$5)`,
        [transaccionId, e.cooperativaId, anticipo.id, banco.id, e.montoCentavos]);
      await c.query(
        'INSERT INTO reembolso(transaccion_id,cooperativa_id,operador_id,referencia_transferencia,motivo) VALUES ($1,$2,$3,$4,$5)',
        [transaccionId, e.cooperativaId, e.operadorId, e.referenciaTransferencia, e.motivo]);
      const saldo = (await c.query<{ saldo_centavos: string }>('SELECT saldo_centavos FROM cuenta_ledger WHERE id=$1', [anticipo.id])).rows[0];
      const resultado: ResultadoReembolso = { ok: true, transaccionId, saldoCentavos: centavosDeBd(saldo?.saldo_centavos) };
      await c.query(
        "UPDATE intento_operacion SET estado='CONFIRMADA', evaluaciones=evaluaciones+1, resultado=$2, transaccion_id=$3 WHERE id=$1",
        [intentoId, JSON.stringify(resultado), transaccionId]);
      return resultado;
    });
  }
  return { registrarReembolso };
}

/** Instancia con el pool de la app; la reexporta src/server/ledger/index.ts. */
export function registrarReembolso(input: EntradaReembolso): Promise<ResultadoReembolso> {
  return crearReembolsos(poolPorDefecto()).registrarReembolso(input);
}
