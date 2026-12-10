// POST /api/cron/conciliar (#16). Lógica y pruebas en src/server/pey/conciliador.ts; disparo en docs/03_flujos.md §2.
import { poolPorDefecto } from '@/src/server/ledger/db.ts';
import { acreditarRecarga } from '@/src/server/ledger/index.ts';
import { crearClientePey } from '@/src/server/pey/cliente.ts';
import { conciliarCooperativas, crearCronConciliacion } from '@/src/server/pey/conciliador.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  const conciliar = () => conciliarCooperativas({ db: poolPorDefecto, cliente: crearClientePey(), acreditarRecarga });
  return crearCronConciliacion({ secreto: process.env.CRON_SECRET, conciliar })(req);
}
