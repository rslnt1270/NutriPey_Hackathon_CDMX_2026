// Fuente de datos de la pantalla del tutor (#14). La forma sigue docs/contratos/ledger.md §3
// (`saldo`) y src/server/pey/recargas.ts (`crearRecargaQr`, `consultarRecarga`).
//
// Mientras no exista sesión de tutor ni estén fusionados `saldo` (#7) e `historial`, solo hay una
// fuente SIMULADA en memoria, que se activa con NUTRIPEY_MODO_DEMO=1. Sin esa variable no hay
// fuente: la pantalla no muestra datos (no hay fixtures en producción). Datos ficticios: solo
// iniciales y grupo, nunca nombres, fotos ni alergias.
import { randomUUID } from 'node:crypto';
import { ErrorEntrada, ErrorInterno, ErrorNoAutorizado, validarMontoOperacion, type Centavos } from '../../../src/server/ledger/index.ts';
import type { ConsultaRecarga, ResultadoRecargaQr } from '../../../src/server/pey/recargas.ts';

export type AlumnoTutor = { estudianteId: string; cooperativaId: string; iniciales: string; gradoGrupo: string };
export type SaldoAlumno = { saldoCentavos: Centavos; gastadoHoyCentavos: Centavos; topeDiarioCentavos: Centavos | null };
export type AlumnoRef = { cooperativaId: string; estudianteId: string };

export interface FuenteTutor {
  readonly simulada: boolean;
  alumnos(): Promise<AlumnoTutor[]>;
  saldo(input: AlumnoRef): Promise<SaldoAlumno>;
  crearRecargaQr(input: AlumnoRef & { montoCentavos: unknown }): Promise<ResultadoRecargaQr>;
  consultarRecarga(input: { recargaId: string }): Promise<ConsultaRecarga>;
  /** Solo en la fuente simulada: marca la recarga como pagada, como lo haría el webhook (#9). */
  simularPago?(input: { recargaId: string }): Promise<ConsultaRecarga>;
}

/** Vigencia del QR simulado; igual a la del QR real (EXPIRACION_QR_S de cliente.ts). */
export const VIGENCIA_QR_DEMO_MS = 600_000;
/** Límites de memoria de la demo: recargas por visitante y visitantes por proceso. */
export const MAX_RECARGAS_DEMO = 50;
export const MAX_VISITANTES_DEMO = 500;
/** Un visitante sin actividad durante este tiempo pierde su estado. */
export const INACTIVIDAD_DEMO_MS = 2 * 60 * 60_000;

type RecargaDemo = { id: string; alumno: AlumnoRef; montoCentavos: Centavos; expiraEn: number; pagadaEn: number | null };
type EstadoDemo = { saldos: Map<string, SaldoAlumno>; recargas: Map<string, RecargaDemo> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COOPERATIVA_DEMO = '00000000-0000-4000-8000-0000000000c1';
const ALUMNOS_DEMO: AlumnoTutor[] = [
  { estudianteId: '00000000-0000-4000-8000-0000000000a1', cooperativaId: COOPERATIVA_DEMO, iniciales: 'A.R.', gradoGrupo: '3° B' },
  { estudianteId: '00000000-0000-4000-8000-0000000000a2', cooperativaId: COOPERATIVA_DEMO, iniciales: 'M.R.', gradoGrupo: '1° A' },
];

function estadoInicial(): EstadoDemo {
  return {
    saldos: new Map([
      [ALUMNOS_DEMO[0].estudianteId, { saldoCentavos: 4_500, gastadoHoyCentavos: 1_500, topeDiarioCentavos: 5_000 }],
      [ALUMNOS_DEMO[1].estudianteId, { saldoCentavos: 12_000, gastadoHoyCentavos: 0, topeDiarioCentavos: null }],
    ]),
    recargas: new Map(),
  };
}

export function crearFuenteDemo(ahora: () => number = Date.now): FuenteTutor {
  const st = estadoInicial();

  function alumno(ref: AlumnoRef): AlumnoTutor {
    const a = ALUMNOS_DEMO.find((x) => x.estudianteId === ref?.estudianteId && x.cooperativaId === ref?.cooperativaId);
    if (!a) throw new ErrorNoAutorizado();
    return a;
  }

  function consulta(r: RecargaDemo): ConsultaRecarga {
    const estado = r.pagadaEn !== null ? 'PAGADA' : ahora() >= r.expiraEn ? 'EXPIRADA' : 'PENDIENTE';
    return { recargaId: r.id, estado, montoCentavos: r.montoCentavos, expiraEn: new Date(r.expiraEn).toISOString(),
      pagadaEn: r.pagadaEn === null ? null : new Date(r.pagadaEn).toISOString() };
  }

  function recarga(recargaId: unknown): RecargaDemo {
    // Como consultarRecarga de Pagos: formato inválido es ENTRADA_INVALIDA; inexistente o ajena, NO_AUTORIZADO.
    if (typeof recargaId !== 'string' || !UUID.test(recargaId)) throw new ErrorEntrada('recargaId');
    const r = st.recargas.get(recargaId);
    if (!r) throw new ErrorNoAutorizado(); // inexistente o ajena dan lo mismo, como en consultarRecarga
    return r;
  }

  return {
    simulada: true,
    async alumnos() { return ALUMNOS_DEMO.map((a) => ({ ...a })); },
    async saldo(ref) { alumno(ref); return { ...st.saldos.get(ref.estudianteId)! }; },
    async crearRecargaQr(input) {
      const a = alumno(input);
      const montoCentavos = validarMontoOperacion(input.montoCentavos);
      const id = randomUUID();
      const expiraEn = ahora() + VIGENCIA_QR_DEMO_MS;
      // Map conserva el orden de alta: al llegar al tope se descarta la recarga más antigua.
      if (st.recargas.size >= MAX_RECARGAS_DEMO) st.recargas.delete(st.recargas.keys().next().value!);
      st.recargas.set(id, { id, alumno: { cooperativaId: a.cooperativaId, estudianteId: a.estudianteId }, montoCentavos, expiraEn, pagadaEn: null });
      return { ok: true, recargaId: id, qrString: `DEMO-NUTRIPEY-${id}`, expiraEn: new Date(expiraEn).toISOString() };
    },
    async consultarRecarga({ recargaId }) { return consulta(recarga(recargaId)); },
    async simularPago({ recargaId }) {
      const r = recarga(recargaId), t = ahora(); // un instante para validar y registrar; vale hasta expira_en inclusive (§3)
      if (r.pagadaEn !== null || t > r.expiraEn) throw new ErrorEntrada('recargaId', 'La recarga ya no está pendiente');
      const saldo = st.saldos.get(r.alumno.estudianteId)!;
      const nuevo = saldo.saldoCentavos + r.montoCentavos;
      if (!Number.isSafeInteger(nuevo)) throw new ErrorInterno('Saldo fuera del rango seguro');
      r.pagadaEn = t;
      saldo.saldoCentavos = nuevo; // una sola vez: la recarga deja de estar PENDIENTE
      return consulta(r);
    },
  };
}

type FuenteDemo = ReturnType<typeof crearFuenteDemo>;

/**
 * Estado de la demo aislado por visitante (cookie de sesión demo): nadie ve ni paga las recargas
 * de otro. Los visitantes inactivos se descartan y el total por proceso tiene tope.
 */
export function crearRegistroDemo(ahora: () => number = Date.now) {
  const visitantes = new Map<string, { fuente: FuenteDemo; usadoEn: number }>();
  return {
    fuente(sesionId: string): FuenteDemo {
      const t = ahora();
      for (const [id, v] of visitantes) if (t - v.usadoEn >= INACTIVIDAD_DEMO_MS) visitantes.delete(id);
      const v = visitantes.get(sesionId);
      if (v) {
        visitantes.delete(sesionId); // reinsertar: el orden del Map queda de menos a más reciente
        visitantes.set(sesionId, { fuente: v.fuente, usadoEn: t });
        return v.fuente;
      }
      if (visitantes.size >= MAX_VISITANTES_DEMO) visitantes.delete(visitantes.keys().next().value!);
      const fuente = crearFuenteDemo(ahora);
      visitantes.set(sesionId, { fuente, usadoEn: t });
      return fuente;
    },
    get tamano() { return visitantes.size; },
  };
}

/** La demo solo existe con NUTRIPEY_MODO_DEMO=1 (valor exacto). */
export const demoHabilitada = () => process.env.NUTRIPEY_MODO_DEMO === '1';

// Un registro por proceso; sobrevive a la recarga en caliente de `next dev`.
const g = globalThis as typeof globalThis & { __nutripeyRegistroDemo?: ReturnType<typeof crearRegistroDemo> };

/**
 * Fuente del visitante, o null si no hay ninguna habilitada: sin modo demo (no hay fixtures en
 * producción) o sin sesión demo. La sesión real del tutor reemplazará este punto.
 */
export function fuenteTutor(sesionId: string | null): FuenteTutor | null {
  if (!demoHabilitada() || !sesionId) return null;
  return (g.__nutripeyRegistroDemo ??= crearRegistroDemo()).fuente(sesionId);
}
