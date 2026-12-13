'use server';
// Acciones de servidor de la pantalla del tutor (#14). Errores del ledger → códigos del contrato §5,
// sin detalles ni datos personales.
import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import type { ConsultaRecarga, ResultadoRecargaQr } from '@/src/server/pey/recargas.ts';
import { demoHabilitada, fuenteTutor, type AlumnoRef, type AlumnoTutor, type FuenteTutor, type SaldoAlumno } from '../_datos/fuente.ts';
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

async function conFuente<T>(f: (fuente: FuenteTutor) => Promise<T>, crearSesion = false): Promise<Resultado<T>> {
  return ejecutar(fuenteTutor(await sesionDemo(crearSesion)), f);
}

export async function cargarPanel(): Promise<Resultado<{ alumnos: AlumnoTutor[]; simulada: boolean }>> {
  return conFuente(async (f) => ({ alumnos: await f.alumnos(), simulada: f.simulada }), true);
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
