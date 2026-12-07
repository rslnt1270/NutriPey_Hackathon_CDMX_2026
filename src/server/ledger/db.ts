// Acceso a PostgreSQL del ledger. Solo lo usan los módulos de src/server/ledger/.
import pg from 'pg';
import { ErrorEntrada, ErrorIdempotencia, ErrorInterno, ErrorNoAutorizado, ErrorReintentable } from './index.ts';

let porDefecto: pg.Pool | undefined;

/** Pool de la app (rol nutripey_app vía DATABASE_URL). Se crea al primer uso. */
export function poolPorDefecto(): pg.Pool {
  if (!porDefecto) {
    if (!process.env.DATABASE_URL) throw new ErrorInterno('DATABASE_URL no configurada');
    porDefecto = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 30_000 });
  }
  return porDefecto;
}

const REINTENTO_SEGURO = new Set(['40001', '40P01']); // serialización e interbloqueo: rollback confirmado
const MAX_INTENTOS = 3;

function esDelLedger(error: unknown): boolean {
  return error instanceof ErrorEntrada || error instanceof ErrorIdempotencia || error instanceof ErrorNoAutorizado
    || error instanceof ErrorReintentable || error instanceof ErrorInterno;
}

function codigoSql(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Ejecuta `fn` en una transacción READ COMMITTED. Reintenta hasta 3 veces solo cuando se sabe que
 * hubo rollback antes del COMMIT (40001, 40P01 y 23505 de una carrera ya resuelta por la BD).
 * Si el COMMIT no responde, el resultado no está confirmado: ErrorReintentable (contrato §1).
 * Una violación de integridad al confirmar es una invariante rota: ErrorInterno.
 */
export async function enTransaccion<T>(db: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  for (let intento = 1; ; intento++) {
    let cliente: pg.PoolClient;
    try {
      cliente = await db.connect();
    } catch (causa) {
      throw new ErrorReintentable(undefined, { cause: causa });
    }
    let enCommit = false;
    let roto = false;
    try {
      await cliente.query('BEGIN');
      const resultado = await fn(cliente);
      enCommit = true;
      await cliente.query('COMMIT');
      return resultado;
    } catch (error) {
      const code = codigoSql(error);
      roto = code === undefined && !esDelLedger(error);
      if (!enCommit) await cliente.query('ROLLBACK').catch(() => { roto = true; });
      if (esDelLedger(error)) throw error;
      if (!enCommit && code && (REINTENTO_SEGURO.has(code) || code === '23505')) {
        if (intento < MAX_INTENTOS) continue;
        throw code === '23505' ? new ErrorInterno('Conflicto de unicidad persistente', { cause: error })
          : new ErrorReintentable(undefined, { cause: error });
      }
      if (code?.startsWith('23')) throw new ErrorInterno('Invariante del ledger rechazada por la BD', { cause: error });
      // Conexión caída, timeout o COMMIT sin respuesta: el efecto pudo o no existir.
      throw new ErrorReintentable(undefined, { cause: error });
    } finally {
      cliente.release(roto);
    }
  }
}
