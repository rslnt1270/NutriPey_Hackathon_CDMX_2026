import { createHash } from 'node:crypto';
import type pg from 'pg';
import { enTransaccion, poolPorDefecto } from './db.ts';
import { centavosDeBd, ErrorIdempotencia, ErrorInterno, ErrorNoAutorizado, type Centavos } from './index.ts';
import { SQL_OPERADOR, uuid } from './operador.ts';

export type EntradaAnulacion = {
  idempotencyKey: string;
  operadorId: string;
  cooperativaId: string;
  transaccionId: string;
};

type Motivo = 'NO_ENCONTRADA' | 'FUERA_DE_VENTANA' | 'YA_ANULADA';
type Confirmacion = { ok: true; reversoId: string; saldoCentavos: Centavos };
export type ResultadoAnulacion = Confirmacion | { ok: false; motivo: Motivo };

export function crearAnular(db: pg.Pool) {
  class Rechazo extends ErrorInterno {
    readonly motivo: Motivo;
    constructor(motivo: Motivo) {
      super('Reverso rechazado');
      this.motivo = motivo;
    }
  }

  async function anular(input: EntradaAnulacion): Promise<ResultadoAnulacion> {
    const cooperativa = uuid(input?.cooperativaId, 'cooperativaId');
    const operador = uuid(input?.operadorId, 'operadorId');
    const compra = uuid(input?.transaccionId, 'transaccionId');
    const llave = uuid(input?.idempotencyKey, 'idempotencyKey');
    const hash = createHash('sha256').update(JSON.stringify({
      cooperativaId: cooperativa, operacion: 'ANULAR', transaccionId: compra,
    })).digest();
    const autorizar = async (c: pg.PoolClient) => {
      if ((await c.query(SQL_OPERADOR, [operador, cooperativa])).rowCount !== 1) throw new ErrorNoAutorizado();
    };
    const intentoId = await enTransaccion(db, async (c) => {
      await autorizar(c);
      await c.query(`INSERT INTO intento_operacion(cooperativa_id,operacion,llave,hash_entrada)
        VALUES ($1,'ANULAR',$2,$3) ON CONFLICT DO NOTHING`, [cooperativa, llave, hash]);
      const i = (await c.query(`SELECT id, hash_entrada FROM intento_operacion
        WHERE cooperativa_id=$1 AND operacion='ANULAR' AND llave=$2`, [cooperativa, llave])).rows[0];
      if (!i.hash_entrada.equals(hash)) throw new ErrorIdempotencia();
      return i.id;
    });

    const bloquearIntento = async (c: pg.PoolClient) => (await c.query<{ estado: string; resultado: Confirmacion }>(
      'SELECT estado, resultado FROM intento_operacion WHERE id=$1 FOR UPDATE', [intentoId])).rows[0];
    try {
      return await enTransaccion(db, async (c) => {
        await autorizar(c);
        const i = await bloquearIntento(c);
        if (i.estado === 'CONFIRMADA') return i.resultado;
        const origen = (await c.query(`SELECT escuela_id, estudiante_id, monto_centavos FROM transaccion
          WHERE id=$1 AND cooperativa_id=$2 AND tipo='COMPRA'`, [compra, cooperativa])).rows[0];
        if (!origen) throw new Rechazo('NO_ENCONTRADA');
        const cuentas = (await c.query(`SELECT k.id, k.tipo FROM cuenta_ledger k
          JOIN asiento_contable a ON a.cuenta_ledger_id=k.id
          WHERE a.transaccion_id=$1 AND k.cooperativa_id=$2 ORDER BY k.id FOR UPDATE OF k`, [compra, cooperativa])).rows;
        const anticipo = cuentas.find((k) => k.tipo === 'ANTICIPO_ALUMNO');
        if (cuentas.length !== 2 || !anticipo) throw new ErrorInterno('Partida de compra inválida');
        // Leer otra vez después de esperar las cuentas para ver cualquier reverso concurrente.
        const estado = (await c.query(`SELECT EXISTS(SELECT FROM transaccion WHERE transaccion_origen_id=t.id AND tipo='REVERSO') AS anulada,
          clock_timestamp() <= t.created_at + interval '120 seconds' AS vigente FROM transaccion t WHERE t.id=$1`, [compra])).rows[0];
        if (estado.anulada) throw new Rechazo('YA_ANULADA');
        if (!estado.vigente) throw new Rechazo('FUERA_DE_VENTANA');
        const reverso = (await c.query(`INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,
          transaccion_origen_id,idempotency_key,monto_centavos) VALUES ($1,$2,$3,'REVERSO',$4,$5,$6) RETURNING id`,
        [origen.escuela_id, cooperativa, origen.estudiante_id, compra, llave, origen.monto_centavos])).rows[0].id;
        await c.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
          SELECT $2, cooperativa_id, cuenta_ledger_id,
            CASE tipo_asiento WHEN 'DEBITO' THEN 'CREDITO' ELSE 'DEBITO' END, monto_centavos
          FROM asiento_contable WHERE transaccion_id=$1`, [compra, reverso]);
        const saldo = (await c.query('SELECT saldo_centavos FROM cuenta_ledger WHERE id=$1', [anticipo.id])).rows[0];
        const resultado: Confirmacion = { ok: true, reversoId: reverso, saldoCentavos: centavosDeBd(saldo.saldo_centavos) };
        await c.query(`UPDATE intento_operacion SET estado='CONFIRMADA', transaccion_id=$2, resultado=$3,
          evaluaciones=evaluaciones+1 WHERE id=$1`, [intentoId, reverso, resultado]);
        return resultado;
      });
    } catch (error) {
      if (!(error instanceof Rechazo)) throw error;
      return enTransaccion(db, async (c) => {
        await autorizar(c);
        const i = await bloquearIntento(c);
        if (i.estado === 'CONFIRMADA') return i.resultado;
        await c.query(`UPDATE intento_operacion SET estado='RECHAZADA', evaluaciones=evaluaciones+1,
          ultimo_motivo=$2 WHERE id=$1`, [intentoId, error.motivo]);
        return { ok: false, motivo: error.motivo };
      });
    }
  }
  return { anular };
}

export function anular(input: EntradaAnulacion) {
  return crearAnular(poolPorDefecto()).anular(input);
}
