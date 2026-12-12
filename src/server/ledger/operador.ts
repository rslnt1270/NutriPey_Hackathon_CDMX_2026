import { ErrorEntrada } from './index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorEntrada(campo);
  return valor.toLowerCase();
}

// Operador activo de la cooperativa. FOR SHARE: una baja simultánea espera o se ve (docs/02 §7).
export const SQL_OPERADOR = `
  SELECT co.escuela_id, now() AS instante FROM operador o JOIN cooperativa co ON co.id = o.cooperativa_id
   WHERE o.id = $1 AND o.cooperativa_id = $2 AND o.activo AND o.rol IN ('CAJERO', 'ADMIN') FOR SHARE OF o`;

