import type { VercelRequest, VercelResponse } from '@vercel/node';
import { PrismaClient } from '@prisma/client';
import { requireStoreAccess, isMockRequested } from '../../lib/storeAccess';
import { readStoreAgentsConfig } from '../../lib/agents/crew';
import { localDateString } from '../../lib/tasks/time';
import { closeFiledOn, openBill, photoKind, photoNote } from '../../lib/todayBoard';
import { logAppError, loggedHandler, serializeError } from '../../lib/requestLog';

const prisma = new PrismaClient();

function queryString(req: VercelRequest, key: string): string {
  const value = req.query?.[key];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const storeId = queryString(req, 'storeId').toUpperCase();
  if (!storeId) {
    res.status(400).json({ error: 'Store ID required (?storeId=S001)' });
    return;
  }
  const useMock = isMockRequested(req);
  const access = await requireStoreAccess(req, res, prisma, storeId, useMock);
  if (!useMock && !access) return;

  try {
    const store = await prisma.storeConfig.findUnique({
      where: { storeId },
      select: { storeName: true, timezone: true, profileJson: true },
    });
    if (!store) {
      res.status(404).json({ error: 'Business not found' });
      return;
    }
    const tz = store.timezone || 'America/New_York';
    const day = localDateString(new Date(), tz);
    const [runs, closes, bills, photos] = await Promise.all([
      prisma.taskRun.findMany({
        where: { storeId, localDate: day, status: 'OPEN' },
        orderBy: { dueAt: 'asc' },
        take: 8,
        select: { title: true, dueAt: true },
      }),
      prisma.pendingActions.findMany({
        where: { storeId, status: 'CONFIRMED', type: 'STORE_SALES' },
        orderBy: { createdAt: 'desc' },
        take: 14,
        select: { payloadJson: true },
      }),
      prisma.pendingActions.findMany({
        where: { storeId, status: 'CONFIRMED', type: 'INVOICE_EXPENSE' },
        orderBy: { createdAt: 'desc' },
        take: 40,
        select: { payloadJson: true },
      }),
      prisma.messageLog.findMany({
        where: { storeId, messageType: { startsWith: 'image' } },
        orderBy: { createdAt: 'desc' },
        take: 40,
        select: { messageId: true, createdAt: true, classification: true, messageText: true },
      }),
    ]);
    const open = bills.map((row) => openBill(row.payloadJson)).filter((bill): bill is NonNullable<typeof bill> => !!bill).slice(0, 6);
    res.json({
      success: true,
      storeId,
      storeName: store.storeName,
      date: day,
      timezone: tz,
      agentName: readStoreAgentsConfig(store.profileJson).leadName,
      reminders: runs.map((run) => ({ title: run.title, dueAt: run.dueAt.toISOString() })),
      closeFiled: closes.some((row) => closeFiledOn(row.payloadJson, day)),
      bills: open,
      photos: photos.map((row) => ({
        id: row.messageId,
        at: row.createdAt.toISOString(),
        kind: photoKind(row.classification),
        note: photoNote(row.messageText),
      })),
    });
  } catch (error: unknown) {
    logAppError('today', serializeError(error));
    res.status(500).json({ error: 'Could not load today' });
  }
}

export default loggedHandler('stores.today', handler);
