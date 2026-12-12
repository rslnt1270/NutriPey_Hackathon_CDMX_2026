// saldo (docs/contratos/ledger.md §3). Solo lectura. El actor viene de la sesión autenticada;
// la ruta nunca lo toma del cuerpo. El ledger vuelve a autorizar dentro de la misma transacción.
import type pg from 'pg';
import { enTransaccion, poolPorDefecto } from './db.ts';
import { ErrorEntrada, ErrorNoAutorizado, centavosDeBd, type Centavos } from './index.ts';

export type ActorLectura = { tipo: 'TUTOR'; tutorId: string } | { tipo: 'OPERADOR'; operadorId: string };

export type Saldo = {
  saldoCentavos: Centavos;
  gastadoHoyCentavos: Centavos; // compras menos reversos del día CDMX
  topeDiarioCentavos: Centavos | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorEntrada(campo);
  return valor.toLowerCase(); // PostgreSQL devuelve uuid en minúsculas; la mayúscula no cambia el id
}

/**
 * Compras del alumno en el día de America/Mexico_City que no tienen reverso. Restar solo los
 * reversos de compras de hoy evita que anular una compra de ayer amplíe el tope de hoy.
 * `reloj` fija qué instante define "hoy" (#86):
 * - `saldo` usa statement_timestamp(): now() es el inicio de la transacción, y si la espera por un
 *   bloqueo cruza la medianoche CDMX la lectura vería compras del día nuevo con el corte del anterior.
 * - `cobrar` usa now(), el mismo instante que pone `transaccion.created_at` a la compra: valida y
 *   fecha con un solo reloj, así que nunca valida contra un día y registra la compra en otro.
 */
export const sqlGastadoHoy = (reloj: 'statement_timestamp()' | 'now()') => `
  SELECT coalesce(sum(t.monto_centavos), 0) FROM transaccion t
   WHERE t.estudiante_id = $1 AND t.cooperativa_id = $2 AND t.tipo = 'COMPRA'
     AND t.created_at >= (date_trunc('day', ${reloj} AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City')
     AND NOT EXISTS (SELECT 1 FROM transaccion r WHERE r.tipo = 'REVERSO' AND r.transaccion_origen_id = t.id)`;

export const SQL_GASTADO_HOY = sqlGastadoHoy('statement_timestamp()');

// Vínculo vigente con el alumno, y alumno de la escuela de esa cooperativa. FOR SHARE: una
// revocación concurrente espera a que termine esta lectura, o esta lectura ve la revocación.
const SQL_TUTOR = `
  SELECT 1 FROM tutor_estudiante te
    JOIN estudiante e ON e.id = te.estudiante_id
    JOIN cooperativa co ON co.id = $3 AND co.escuela_id = e.escuela_id
   WHERE te.tutor_id = $1 AND te.estudiante_id = $2 AND te.revocado_en IS NULL
     FOR SHARE OF te`;

// Operador activo de la cooperativa (CAJERO o ADMIN leen saldo) y alumno de su escuela.
const SQL_OPERADOR = `
  SELECT 1 FROM operador o
    JOIN cooperativa co ON co.id = o.cooperativa_id
    JOIN estudiante e ON e.id = $2 AND e.escuela_id = co.escuela_id
   WHERE o.id = $1 AND o.cooperativa_id = $3 AND o.activo
     FOR SHARE OF o`;

type Fila = { cuenta_propia: boolean; saldo_centavos: string | null; tope: string | null; gastado: string };

export function crearSaldo(db: pg.Pool) {
  async function saldo(input: { actor: ActorLectura; cooperativaId: string; estudianteId: string }): Promise<Saldo> {
    if (!input || typeof input !== 'object') throw new ErrorEntrada('entrada');
    const actor = input.actor;
    if (!actor || typeof actor !== 'object') throw new ErrorEntrada('actor');
    let consulta: string, actorId: string;
    if (actor.tipo === 'TUTOR') [consulta, actorId] = [SQL_TUTOR, uuid(actor.tutorId, 'actor')];
    else if (actor.tipo === 'OPERADOR') [consulta, actorId] = [SQL_OPERADOR, uuid(actor.operadorId, 'actor')];
    else throw new ErrorEntrada('actor');
    const cooperativaId = uuid(input.cooperativaId, 'cooperativaId');
    const estudianteId = uuid(input.estudianteId, 'estudianteId');

    return enTransaccion(db, async (c) => {
      // Alumno inexistente, ajeno o sin permiso dan la misma respuesta: no revela qué ids existen.
      if ((await c.query(consulta, [actorId, estudianteId, cooperativaId])).rowCount !== 1) throw new ErrorNoAutorizado();

      // Saldo, gastado y tope en una sola sentencia: la misma foto de la base. Vuelve a exigir que
      // el alumno sea de la escuela de la cooperativa: el bloqueo de arriba protege al actor, no al
      // alumno, y un traslado confirmado entre ambas sentencias no debe filtrar el tope de otra escuela.
      const f = (await c.query<Fila>(
        `SELECT (ca.cooperativa_id IS NULL OR ca.cooperativa_id = $2) AS cuenta_propia,
                ca.saldo_centavos, rt.tope_diario_centavos AS tope, (${SQL_GASTADO_HOY}) AS gastado
           FROM estudiante e
           JOIN cooperativa co ON co.id = $2 AND co.escuela_id = e.escuela_id
           LEFT JOIN cuenta_ledger ca ON ca.estudiante_id = e.id AND ca.tipo = 'ANTICIPO_ALUMNO'
           LEFT JOIN regla_tutor rt ON rt.estudiante_id = e.id
          WHERE e.id = $1`, [estudianteId, cooperativaId])).rows[0];
      // Sin fila: el alumno dejó la escuela después de autorizar. La cuenta de anticipo, si ya
      // existe, tiene que ser de esta cooperativa; si aún no existe (nunca ha recargado) el saldo
      // es cero: toda cuenta nace en cero.
      if (!f || !f.cuenta_propia) throw new ErrorNoAutorizado();
      return {
        saldoCentavos: f.saldo_centavos === null ? 0 : centavosDeBd(f.saldo_centavos),
        gastadoHoyCentavos: centavosDeBd(f.gastado),
        topeDiarioCentavos: f.tope === null ? null : centavosDeBd(f.tope),
      };
    });
  }
  return { saldo };
}

/** Instancia con el pool de la app; la reexporta src/server/ledger/index.ts. */
export function saldo(input: Parameters<ReturnType<typeof crearSaldo>['saldo']>[0]): Promise<Saldo> {
  return crearSaldo(poolPorDefecto()).saldo(input);
}
