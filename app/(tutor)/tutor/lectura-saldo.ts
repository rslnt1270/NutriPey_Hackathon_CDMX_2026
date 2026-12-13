import type { SaldoAlumno } from '../_datos/fuente.ts';
import type { ResultadoCliente } from './decisiones.ts';

type LecturaSaldo =
  | { estado: 'cargando'; id: number }
  | { estado: 'disponible'; id: number; saldo: SaldoAlumno }
  | { estado: 'error'; id: number; codigo: string };

type Accion =
  | { tipo: 'inicio'; id: number }
  | { tipo: 'fin'; id: number; resultado: ResultadoCliente<SaldoAlumno> };

export const lecturaInicial: LecturaSaldo = { estado: 'cargando', id: 0 };

export function actualizarLecturaSaldo(actual: LecturaSaldo, accion: Accion): LecturaSaldo {
  if (accion.tipo === 'inicio') return { estado: 'cargando', id: accion.id };
  if (accion.id !== actual.id) return actual;
  return accion.resultado.ok
    ? { estado: 'disponible', id: accion.id, saldo: accion.resultado.valor }
    : { estado: 'error', id: accion.id, codigo: accion.resultado.error };
}
