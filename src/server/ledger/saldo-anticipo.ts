// Lectura del saldo del anticipo de un alumno para su tutor (#164). Solo lectura: no toma bloqueos
// ni escribe. Es el mínimo que necesita la pantalla del tutor para mostrar el saldo tras una
// recarga real; `saldo` autorizado (#77) sigue su revisión y la reemplazará sin cambiar al llamador.
// La autorización repite la de crearRecargaQr: vínculo tutor↔alumno vigente y cooperativa de la
// misma escuela. Inexistente, ajeno o revocado dan lo mismo: ErrorNoAutorizado.
import type pg from 'pg';
import { poolPorDefecto } from './db.ts';
import { ErrorEntrada, ErrorNoAutorizado, centavosDeBd, type Centavos } from './index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorEntrada(campo);
  return valor;
}

export function crearSaldoAnticipo(db: pg.Pool) {
  async function saldoAnticipo(input: { tutorId: string; cooperativaId: string; estudianteId: string }): Promise<Centavos> {
    const tutorId = uuid(input?.tutorId, 'tutorId');
    const cooperativaId = uuid(input.cooperativaId, 'cooperativaId');
    const estudianteId = uuid(input.estudianteId, 'estudianteId');
    const r = await db.query<{ saldo: string | null }>(
      `SELECT cl.saldo_centavos AS saldo
         FROM tutor_estudiante te
         JOIN estudiante e ON e.id = te.estudiante_id AND e.activo
         JOIN cooperativa co ON co.id = $3 AND co.escuela_id = e.escuela_id
         LEFT JOIN cuenta_ledger cl ON cl.estudiante_id = e.id AND cl.cooperativa_id = co.id AND cl.tipo = 'ANTICIPO_ALUMNO'
        WHERE te.tutor_id = $1 AND te.estudiante_id = $2 AND te.revocado_en IS NULL`,
      [tutorId, estudianteId, cooperativaId]);
    if (r.rowCount !== 1) throw new ErrorNoAutorizado();
    // Sin cuenta aún (nunca se acreditó nada): el anticipo nace en cero al primer abono.
    return r.rows[0].saldo === null ? 0 : centavosDeBd(r.rows[0].saldo);
  }
  return { saldoAnticipo };
}

/** Instancia con el pool de la app. */
export const saldoAnticipo = (input: Parameters<ReturnType<typeof crearSaldoAnticipo>['saldoAnticipo']>[0]) =>
  crearSaldoAnticipo(poolPorDefecto()).saldoAnticipo(input);
