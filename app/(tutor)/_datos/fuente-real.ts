// Fuente REAL de la pantalla del tutor (#164): recarga CoDi con pey y saldo del ledger, para una
// sola identidad de demostración fija. Existe para mostrar el flujo de extremo a extremo con
// $0.01 MXN (única cantidad permitida en pruebas de pago) mientras no hay sesión de tutor (#125).
// El monto no es negociable: aunque la pantalla pida otro, la fuente solo emite MONTO_REAL_CENTAVOS.
// Datos ficticios: solo iniciales, nunca nombres, fotos ni alergias de menores.
import { ErrorEntrada, ErrorNoAutorizado, ErrorReintentable } from '../../../src/server/ledger/index.ts';
import { saldoAnticipo } from '../../../src/server/ledger/saldo-anticipo.ts';
import { consultarRecarga, crearRecargaQr } from '../../../src/server/pey/recargas.ts';
import { MONTO_REAL_CENTAVOS } from '../tutor/decisiones.ts';
import type { AlumnoRef, AlumnoTutor, FuenteTutor } from './fuente.ts';

export { MONTO_REAL_CENTAVOS };

export const MIN_ENTRE_RECARGAS_MS = 20_000;
export const MAX_RECARGAS_HORA = 20;
const HORA_MS = 60 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ConfigReal = { tutorId: string; cooperativaId: string; estudianteId: string };

/** Identidad fija del modo real, o null si falta alguna variable o no es un UUID. */
export function configRealDeEntorno(env: Record<string, string | undefined> = process.env): ConfigReal | null {
  const c = { tutorId: env.NUTRIPEY_REAL_TUTOR_ID, cooperativaId: env.NUTRIPEY_REAL_COOPERATIVA_ID, estudianteId: env.NUTRIPEY_REAL_ESTUDIANTE_ID };
  return Object.values(c).every((v) => typeof v === 'string' && UUID.test(v)) ? (c as ConfigReal) : null;
}

type Dependencias = {
  crearRecargaQr: typeof crearRecargaQr;
  consultarRecarga: typeof consultarRecarga;
  saldoAnticipo: typeof saldoAnticipo;
};
const REALES: Dependencias = { crearRecargaQr, consultarRecarga, saldoAnticipo };

/** Tope de recargas reales por proceso: una cada MIN_ENTRE_RECARGAS_MS y MAX_RECARGAS_HORA por hora. */
export function crearLimiteRecargas(ahora: () => number = Date.now) {
  let emitidas: number[] = [];
  return {
    intentar(): boolean {
      const t = ahora();
      emitidas = emitidas.filter((e) => t - e < HORA_MS);
      if (emitidas.length >= MAX_RECARGAS_HORA) return false;
      if (emitidas.length > 0 && t - emitidas[emitidas.length - 1] < MIN_ENTRE_RECARGAS_MS) return false;
      emitidas.push(t);
      return true;
    },
  };
}

// Un límite por proceso; sobrevive a la recarga en caliente de `next dev`.
const g = globalThis as typeof globalThis & { __nutripeyLimiteReal?: ReturnType<typeof crearLimiteRecargas> };
const limiteDelProceso = () => (g.__nutripeyLimiteReal ??= crearLimiteRecargas());

export function crearFuenteReal(cfg: ConfigReal, deps: Dependencias = REALES, limite = limiteDelProceso()): FuenteTutor {
  const alumno: AlumnoTutor = { estudianteId: cfg.estudianteId, cooperativaId: cfg.cooperativaId, iniciales: 'A.D.', gradoGrupo: 'Demo' };

  function propio(ref: AlumnoRef | undefined): void {
    if (ref?.estudianteId !== cfg.estudianteId || ref?.cooperativaId !== cfg.cooperativaId) throw new ErrorNoAutorizado();
  }

  return {
    simulada: false,
    async alumnos() { return [{ ...alumno }]; },
    async saldo(ref) {
      propio(ref);
      const saldoCentavos = await deps.saldoAnticipo({ tutorId: cfg.tutorId, cooperativaId: cfg.cooperativaId, estudianteId: cfg.estudianteId });
      return { saldoCentavos, gastadoHoyCentavos: 0, topeDiarioCentavos: null };
    },
    async crearRecargaQr(input) {
      propio(input);
      if (input.montoCentavos !== MONTO_REAL_CENTAVOS) throw new ErrorEntrada('montoCentavos');
      if (!limite.intentar()) throw new ErrorReintentable('Límite de recargas reales de la demo');
      return deps.crearRecargaQr({ tutorId: cfg.tutorId, cooperativaId: cfg.cooperativaId, estudianteId: cfg.estudianteId, montoCentavos: MONTO_REAL_CENTAVOS });
    },
    consultarRecarga({ recargaId }) {
      return deps.consultarRecarga({ tutorId: cfg.tutorId, recargaId });
    },
  };
}
