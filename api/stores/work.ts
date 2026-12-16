import type { VercelRequest, VercelResponse } from '@vercel/node';
import { PrismaClient } from '@prisma/client';
import { requireAuthUser } from '../../lib/apiAuth';
import { listWork, saveWork, workAccess, workCommand, WorkError } from '../../lib/customerWork';
import { loggedHandler } from '../../lib/requestLog';

const prisma = new PrismaClient();

async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  const actor = requireAuthUser(req, res);
  if (!actor) return;
  const storeId = req.query.storeId;
  if (typeof storeId !== 'string' || !/^S\d{3,10}$/.test(storeId)) {
    res.status(400).json({ error: 'Select one business.' });
    return;
  }
  try {
    if (req.method === 'GET') {
      const scope = await workAccess(prisma, actor.userId, storeId);
      res.json(await listWork(prisma, scope));
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed.' });
      return;
    }
    const command = workCommand.safeParse(req.body);
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') || !command.success) {
      res.status(400).json({ error: 'Check the customer, date and all quoted amounts.' });
      return;
    }
    const item = await prisma.$transaction(async db => {
      const scope = await workAccess(db, actor.userId, storeId);
      return saveWork(db, scope, command.data);
    });
    res.json({ storeId, item });
  } catch (e) {
    if (e instanceof WorkError) res.status(e.status).json({ error: e.message });
    else if ((e as { code?: string })?.code === 'P2002') {
      res.status(409).json({ error: 'Already saved. Reload to see the latest records.' });
    } else res.status(500).json({ error: 'Could not verify your records. Reload before trying again.' });
  }
}

export default loggedHandler('stores.work', handler);
