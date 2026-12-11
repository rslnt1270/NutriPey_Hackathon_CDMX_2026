'use server';
// Acciones de servidor de la pantalla del tutor (#14). Errores del ledger → códigos del contrato §5,
// sin detalles ni datos personales.
import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { respuestaDeError } from '@/src/server/ledger/index.ts';
import type { ConsultaRecarga, ResultadoRecargaQr } from '@/src/server/pey/recargas.ts';
import { demoHabilitada, fuenteTutor, type AlumnoRef, type AlumnoTutor, type FuenteTutor, type SaldoAlumno } from '../_datos/fuente.ts';

export type Resultado<T> = { ok: true; valor: T } | { ok: false; error: string };

const COOKIE_DEMO = 'nutripey_demo';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sesión demo del visitante; se crea al primer uso. Sin modo demo no hay sesión. */
async function sesionDemo(): Promise<string | null> {
  if (!demoHabilitada()) return null;
  const jar = await cookies();
  const actual = jar.get(COOKIE_DEMO)?.value;
  if (actual && UUID.test(actual)) return actual;
  const id = randomUUID();
  jar.set(COOKIE_DEMO, id, { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/tutor' });
  return id;
}

async function conFuente<T>(f: (fuente: FuenteTutor) => Promise<T>): Promise<Resultado<T>> {
  const fuente = fuenteTutor(await sesionDemo());
  if (!fuente) return { ok: false, error: 'SIN_SESION' };
  try {
    return { ok: true, valor: await f(fuente) };
  } catch (error) {
    return { ok: false, error: respuestaDeError(error).body.error };
  }
}

export async function cargarPanel(): Promise<Resultado<{ alumnos: AlumnoTutor[]; simulada: boolean }>> {
  return conFuente(async (f) => ({ alumnos: await f.alumnos(), simulada: f.simulada }));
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
