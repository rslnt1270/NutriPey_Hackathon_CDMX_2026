// Resultado público de las acciones del tutor (#14): códigos del contrato §5, sin detalles ni datos
// personales. Separado de acciones.ts ('use server' solo exporta acciones) para probarlo sin Next.
import { respuestaDeError } from '../../../src/server/ledger/index.ts';
import type { FuenteTutor } from '../_datos/fuente.ts';

export type CodigoFallo = 'NO_AUTORIZADO' | 'LLAVE_REUTILIZADA' | 'REINTENTAR' | 'INTERNO' | 'SIN_SESION';
/** ENTRADA_INVALIDA siempre dice qué campo falló; el tipo no permite omitirlo. */
export type Fallo = { ok: false; error: 'ENTRADA_INVALIDA'; campo: string } | { ok: false; error: CodigoFallo };
export type Resultado<T> = { ok: true; valor: T } | Fallo;

export function falloDe(error: unknown): Fallo {
  const { error: codigo, campo } = respuestaDeError(error).body;
  if (codigo === 'ENTRADA_INVALIDA') return { ok: false, error: codigo, campo: campo ?? 'desconocido' };
  return { ok: false, error: codigo as CodigoFallo };
}

export async function conFuente<T>(fuente: FuenteTutor | null, f: (fuente: FuenteTutor) => Promise<T>): Promise<Resultado<T>> {
  if (!fuente) return { ok: false, error: 'SIN_SESION' };
  try {
    return { ok: true, valor: await f(fuente) };
  } catch (error) {
    return falloDe(error);
  }
}
