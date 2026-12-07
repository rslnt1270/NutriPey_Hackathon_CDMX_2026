// POST /api/webhooks/pey (#9). La lógica y sus pruebas viven en src/server/pey/webhook.ts.
import { poolPorDefecto } from '@/src/server/ledger/db.ts';
import { acreditarRecarga } from '@/src/server/ledger/index.ts';
import { crearWebhookPey } from '@/src/server/pey/webhook.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return crearWebhookPey({ secreto: process.env.PEY_WEBHOOK_SECRET, db: poolPorDefecto, acreditarRecarga })(req);
}
