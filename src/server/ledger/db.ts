// Acceso a PostgreSQL del ledger. Solo lo usan los módulos de src/server/ledger/.
import pg from 'pg';
import { ErrorEntrada, ErrorIdempotencia, ErrorInterno, ErrorNoAutorizado, ErrorReintentable } from './index.ts';

let porDefecto: pg.Pool | undefined;

/** Pool de la app (rol nutripey_app vía DATABASE_URL). Se crea al primer uso. */
export function poolPorDefecto(): pg.Pool {
  if (!porDefecto) {
    if (!process.env.DATABASE_URL) throw new ErrorInterno('DATABASE_URL no configurada');
    // Una transacción abandonada por la app (proceso colgado) no retiene bloqueos más de 5 s.
    porDefecto = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 30_000,
      idle_in_transaction_session_timeout: 5_000 });
  }
  return porDefecto;
}

const REINTENTO_SEGURO = new Set(['40001', '40P01']); // serialización e interbloqueo: rollback confirmado
const MAX_INTENTOS = 3;

/**
 * Fallo transitorio de infraestructura: conexión caída o rechazada por carga, servidor reiniciando,
 * timeout (statement_timeout 57014, transaction_timeout 25P04). Un error de SQL, permisos, configuración o código (42xxx, 28xxx, TypeError) es permanente:
 * reintentarlo solo repetiría el 503, así que es ErrorInterno.
 */
function esTransitorio(error: unknown): boolean {
  const code = codigoSql(error);
  if (code) return code.startsWith('08') || ['53300', '57P01', '57P02', '57P03', '57014', '25P04'].includes(code);
  const msg = error instanceof Error ? error.message : '';
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|timeout|Connection terminated/i.test(msg);
}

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
      if (esTransitorio(causa)) throw new ErrorReintentable(undefined, { cause: causa });
      throw new ErrorInterno('No se pudo abrir la conexión del ledger', { cause: causa });
    }
    let enCommit = false;
    let roto = false;
    // transaction_timeout termina la sesión mientras el cliente está prestado: sin este listener el
    // 'error' del socket sería una excepción no atrapada. La consulta en curso ya falla por su lado.
    let errorConexion: Error | undefined;
    const alCaer = (error: Error) => { roto = true; errorConexion ??= error; };
    cliente.on?.('error', alCaer); // opcional: los dobles de prueba envuelven solo query y release
    try {
      await cliente.query('BEGIN');
      const resultado = await fn(cliente);
      enCommit = true;
      await cliente.query('COMMIT');
      return resultado;
    } catch (capturado) {
      const error = errorConexion ?? capturado;
      const code = codigoSql(error);
      const terminada = errorConexion !== undefined || code === '25P04';
      roto ||= terminada;
      roto ||= code === undefined && !esDelLedger(error);
      if (!enCommit && !terminada) await cliente.query('ROLLBACK').catch(() => { roto = true; });
      if (esDelLedger(error)) throw error;
      if (!enCommit && code && (REINTENTO_SEGURO.has(code) || code === '23505')) {
        if (intento < MAX_INTENTOS) continue;
        throw code === '23505' ? new ErrorInterno('Conflicto de unicidad persistente', { cause: error })
          : new ErrorReintentable(undefined, { cause: error });
      }
      if (code?.startsWith('23')) throw new ErrorInterno('Invariante del ledger rechazada por la BD', { cause: error });
      // COMMIT sin respuesta: el efecto pudo o no existir; el llamador repite con la misma llave.
      if (enCommit || esTransitorio(error)) throw new ErrorReintentable(undefined, { cause: error });
      throw new ErrorInterno('Error permanente del ledger', { cause: error });
    } finally {
      cliente.off?.('error', alCaer);
      cliente.release(roto);
    }
  }
}
