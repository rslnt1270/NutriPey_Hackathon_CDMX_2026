'use server';
// Acciones de servidor de la pantalla del tutor (#14). Errores del ledger → códigos del contrato §5,
// sin detalles ni datos personales.
import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import type { ConsultaRecarga, ResultadoRecargaQr } from '@/src/server/pey/recargas.ts';
import { demoHabilitada, fuenteTutor, type AlumnoRef, type AlumnoTutor, type FuenteTutor, type SaldoAlumno } from '../_datos/fuente.ts';
import { configRealDeEntorno, crearFuenteReal } from '../_datos/fuente-real.ts';
import { COOKIE_REAL, VIGENCIA_ACCESO_REAL_MS, accesoVigente, credencialCorrecta, crearLimitadorFallos, firmarAcceso } from './acceso-real.ts';
import { MONTOS_CENTAVOS, MONTO_REAL_CENTAVOS } from './decisiones.ts';
import { conFuente as ejecutar, type Resultado } from './resultado.ts';

const COOKIE_DEMO = 'nutripey_demo';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Sesión demo del visitante. Solo `cargarPanel` la crea; las demás acciones exigen que ya exista.
 * Así ninguna recarga nace antes de que el navegador tenga la cookie. Si dos pestañas abren a la
 * vez sin cookie, el panel serializa `cargarPanel` entre pestañas (Web Locks, #95): la segunda
 * petición sale con la cookie de la primera y la reutiliza en lugar de emitir otra.
 */
async function sesionDemo(crear = false): Promise<string | null> {
  if (!demoHabilitada()) return null;
  const jar = await cookies();
  const actual = jar.get(COOKIE_DEMO)?.value;
  if (actual && UUID.test(actual)) return actual;
  if (!crear) return null;
  const id = randomUUID();
  jar.set(COOKIE_DEMO, id, { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/tutor' });
  return id;
}

/** El modo real existe solo con su identidad fija, la credencial de prueba y un secreto de sesión configurados. */
function realConfigurado() {
  const cfg = configRealDeEntorno();
  const secreto = process.env.SESSION_SECRET;
  const credencial = process.env.NUTRIPEY_REAL_TOKEN;
  return cfg && secreto && credencial ? { cfg, secreto, credencial } : null;
}

/** Fuente real si la cookie firmada es vigente; si no, la demo simulada del visitante. */
async function fuenteActiva(crearSesion: boolean): Promise<FuenteTutor | null> {
  const real = realConfigurado();
  if (real) {
    const valor = (await cookies()).get(COOKIE_REAL)?.value;
    if (accesoVigente(real.secreto, valor, Date.now())) return crearFuenteReal(real.cfg);
  }
  return fuenteTutor(await sesionDemo(crearSesion));
}

async function conFuente<T>(f: (fuente: FuenteTutor) => Promise<T>, crearSesion = false): Promise<Resultado<T>> {
  return ejecutar(await fuenteActiva(crearSesion), f);
}

export type PanelCargado = { alumnos: AlumnoTutor[]; simulada: boolean; montosCentavos: number[]; accesoRealDisponible: boolean };

export async function cargarPanel(): Promise<Resultado<PanelCargado>> {
  return conFuente(async (f) => ({
    alumnos: await f.alumnos(),
    simulada: f.simulada,
    // En el modo real el único monto es $0.01 (pey no tiene sandbox); la fuente lo vuelve a exigir.
    montosCentavos: f.simulada ? [...MONTOS_CENTAVOS] : [MONTO_REAL_CENTAVOS],
    accesoRealDisponible: f.simulada && realConfigurado() !== null,
  }), true);
}

// Intentos fallidos de credencial por proceso: 8 en 10 minutos bloquean hasta que pase la ventana.
const gl = globalThis as typeof globalThis & { __nutripeyFallosReal?: ReturnType<typeof crearLimitadorFallos> };
const fallosReal = () => (gl.__nutripeyFallosReal ??= crearLimitadorFallos(8, 10 * 60_000));

/** Entrar al modo real con la credencial de prueba de las instrucciones de entrega. */
export async function activarModoReal(credencial: string): Promise<Resultado<{ activo: true }>> {
  const real = realConfigurado();
  if (!real) return { ok: false, error: 'SIN_SESION' };
  const limite = fallosReal();
  if (!limite.permitido()) return { ok: false, error: 'REINTENTAR' };
  if (!credencialCorrecta(real.credencial, credencial)) { limite.registrarFallo(); return { ok: false, error: 'NO_AUTORIZADO' }; }
  (await cookies()).set(COOKIE_REAL, firmarAcceso(real.secreto, Date.now()), {
    httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/tutor',
    maxAge: Math.floor(VIGENCIA_ACCESO_REAL_MS / 1000),
  });
  return { ok: true, valor: { activo: true } };
}

/** Volver a la demo simulada. */
export async function salirModoReal(): Promise<Resultado<{ activo: false }>> {
  (await cookies()).delete({ name: COOKIE_REAL, path: '/tutor' });
  return { ok: true, valor: { activo: false } };
}

export async function leerSaldo(ref: AlumnoRef): Promise<Resultado<SaldoAlumno>> {
  return conFuente((f) => f.saldo(ref));
}

export async function generarRecarga(ref: AlumnoRef, montoCentavos: number): Promise<Resultado<ResultadoRecargaQr>> {
  return conFuente((f) => f.crearRecargaQr({ ...ref, montoCentavos }));
}

export async function consultarEstado(recargaId: string): Promise<Resultado<ConsultaRecarga>> {
  return conFuente((f) => f.consultarRecarga({ recargaId }));
}

export async function simularPago(recargaId: string): Promise<Resultado<ConsultaRecarga>> {
  return conFuente(async (f) => {
    if (!f.simularPago) throw new Error('Solo disponible en modo demo');
    return f.simularPago({ recargaId });
  });
}
