// Recarga CoDi QR (#8): crear el QR y consultar su estado. Generar el QR no acredita nada: el saldo
// solo cambia con acreditarRecarga (webhook #9 o conciliador #16). La identidad del tutor viene
// siempre de la sesión del servidor, nunca del cuerpo de la solicitud.
import type pg from 'pg';
import { enTransaccion, poolPorDefecto } from '../ledger/db.ts';
import { ErrorEntrada, ErrorInterno, ErrorNoAutorizado, ErrorReintentable, centavosDeBd, validarMontoOperacion, type Centavos } from '../ledger/index.ts';
import { EXPIRACION_QR_S, ErrorPey, crearClientePey, type ClientePey } from './cliente.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Sin nombres del alumno: el concepto lo ve el banco del tutor y pey.
const CONCEPTO = 'Recarga NutriPey';
const MARGEN_VENCIMIENTO_S = 30; // > timeout del cliente pey (10 s)

export type EstadoRecarga = 'PENDIENTE' | 'PAGADA' | 'EXPIRADA' | 'REVISION';
export type ResultadoRecargaQr =
  | { ok: true; recargaId: string; qrString: string; expiraEn: string }
  | { ok: false; motivo: 'CODI_NO_DISPONIBLE' };
export type ConsultaRecarga = { recargaId: string; estado: EstadoRecarga; montoCentavos: Centavos; expiraEn: string; pagadaEn: string | null };

function uuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorEntrada(campo);
  return valor;
}

export function crearRecargasQr(db: pg.Pool, pey: ClientePey) {
  async function crearRecargaQr(input: { tutorId: string; cooperativaId: string; estudianteId: string; montoCentavos: unknown }): Promise<ResultadoRecargaQr> {
    const tutorId = uuid(input?.tutorId, 'tutorId');
    const cooperativaId = uuid(input.cooperativaId, 'cooperativaId');
    const estudianteId = uuid(input.estudianteId, 'estudianteId');
    const montoCentavos = validarMontoOperacion(input.montoCentavos);

    // 1. Transacción corta: autorizar y dejar la recarga PENDIENTE antes de hablar con pey.
    const creada = await enTransaccion(db, async (c) => {
      // Vínculo vigente FOR SHARE (docs/02_modelo_de_datos.md §7): una revocación simultánea espera o se ve.
      const a = (await c.query<{ escuela_id: string; bank: string | null; codi: string; activa: boolean }>(
        `SELECT e.escuela_id, co.pey_bank_account_id AS bank, co.codi_status AS codi, co.activa
           FROM tutor_estudiante te
           JOIN estudiante e ON e.id = te.estudiante_id AND e.activo
           JOIN cooperativa co ON co.id = $3 AND co.escuela_id = e.escuela_id
          WHERE te.tutor_id = $1 AND te.estudiante_id = $2 AND te.revocado_en IS NULL
          FOR SHARE OF te`, [tutorId, estudianteId, cooperativaId])).rows[0];
      if (!a) throw new ErrorNoAutorizado();
      if (!a.activa || a.codi !== 'ACTIVE' || !a.bank) return null;
      // clock_timestamp(), no now(): now() se fija al inicio de la transacción y una espera por el
      // bloqueo de arriba consumiría el margen. El QR de pey vence EXPIRACION_QR_S después de
      // crearse, y eso ocurre DESPUÉS de este instante; el margen (mayor que el timeout del cliente
      // pey) evita que un pago válido en los últimos segundos del QR caiga en REVISION_MANUAL.
      // Al tutor se le informa el vencimiento conservador del QR (expira_en - margen).
      const r = (await c.query<{ id: string; expira_en: Date }>(
        `INSERT INTO recarga(escuela_id,cooperativa_id,estudiante_id,metodo,monto_centavos,expira_en)
         VALUES ($1,$2,$3,'CODI_QR',$4, clock_timestamp() + make_interval(secs => $5))
         RETURNING id, expira_en - make_interval(secs => $6) AS expira_en`,
        [a.escuela_id, cooperativaId, estudianteId, montoCentavos, EXPIRACION_QR_S + MARGEN_VENCIMIENTO_S, MARGEN_VENCIMIENTO_S])).rows[0];
      return { recargaId: r.id, expiraEn: r.expira_en.toISOString(), bankAccountId: a.bank };
    });
    if (!creada) return { ok: false, motivo: 'CODI_NO_DISPONIBLE' };

    // 2. Fuera de la transacción: ningún lock queda abierto mientras pey responde.
    let qr;
    try {
      qr = await pey.crearQr({ montoCentavos, concepto: CONCEPTO, bankAccountId: creada.bankAccountId,
        metadata: { recarga_id: creada.recargaId, estudiante_id: estudianteId } });
    } catch (error) {
      // La recarga queda PENDIENTE sin QR y vence sola; nadie recibió el qrString, nadie puede pagarlo.
      if (error instanceof ErrorPey && error.reintentable) throw new ErrorReintentable('pey no disponible; generar otro QR', { cause: error });
      throw new ErrorInterno('pey rechazó la creación del QR', { cause: error });
    }

    // 3. Correlación persistente. Si no se guarda, el qrString no se entrega: un pago sin
    //    pey_codi_qr_id no correlacionaría y caería en revisión.
    await enTransaccion(db, async (c) => {
      const r = await c.query('UPDATE recarga SET pey_codi_qr_id=$2 WHERE id=$1 AND pey_codi_qr_id IS NULL', [creada.recargaId, qr.id]);
      if (r.rowCount !== 1) throw new ErrorInterno('Recarga sin asignar QR');
    });
    return { ok: true, recargaId: creada.recargaId, qrString: qr.qrString, expiraEn: creada.expiraEn };
  }

  /** Estado de una recarga, solo lectura. Inexistente o ajena dan lo mismo: ErrorNoAutorizado. */
  async function consultarRecarga(input: { tutorId: string; recargaId: string }): Promise<ConsultaRecarga> {
    const tutorId = uuid(input?.tutorId, 'tutorId');
    const recargaId = uuid(input.recargaId, 'recargaId');
    const r = (await db.query<{ status: EstadoRecarga; monto_centavos: string; expira_en: Date; pagada_en: Date | null }>(
      `SELECT r.status, r.monto_centavos, r.expira_en - make_interval(secs => ${MARGEN_VENCIMIENTO_S}) AS expira_en, r.pagada_en
         FROM recarga r
         JOIN tutor_estudiante te ON te.estudiante_id = r.estudiante_id AND te.tutor_id = $1 AND te.revocado_en IS NULL
        WHERE r.id = $2`, [tutorId, recargaId])).rows[0];
    if (!r) throw new ErrorNoAutorizado();
    return { recargaId, estado: r.status, montoCentavos: centavosDeBd(r.monto_centavos),
      expiraEn: r.expira_en.toISOString(), pagadaEn: r.pagada_en?.toISOString() ?? null };
  }

  return { crearRecargaQr, consultarRecarga };
}

/** Instancias con el pool de la app y la API key de PEY_API_KEY. */
export const crearRecargaQr = (input: Parameters<ReturnType<typeof crearRecargasQr>['crearRecargaQr']>[0]) =>
  crearRecargasQr(poolPorDefecto(), crearClientePey()).crearRecargaQr(input);
export const consultarRecarga = (input: Parameters<ReturnType<typeof crearRecargasQr>['consultarRecarga']>[0]) =>
  crearRecargasQr(poolPorDefecto(), crearClientePey()).consultarRecarga(input);
