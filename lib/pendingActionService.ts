import type { ClassificationType, PrismaClient } from '@prisma/client';
import { PendingStatus } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';

export async function createPendingAction(
  prisma: PrismaClient,
  phoneE164: string,
  storeId: string,
  type: ClassificationType,
  fields: Record<string, unknown>,
  confidence: number,
  messageIdInbound: string
): Promise<string> {
  const actionId = uuidv4();
  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + 24);

  await prisma.pendingActions.create({
    data: {
      actionId,
      phoneE164,
      storeId,
      type,
      payloadJson: fields as object,
      confidence,
      status: PendingStatus.PENDING,
      messageIdInbound,
      expiresAt,
    },
  });

  return actionId;
}

/**
 * Photos waiting for the store's daily text are not confirmed (or cancelled) by a plain OK.
 * Filter in JS — a Prisma `NOT { path equals true }` drops every row where the key is missing
 * (SQL NULL), which is every normal night report.
 */
export function isAwaitingText(payload: unknown): boolean {
  return Boolean(payload && typeof payload === 'object' && (payload as Record<string, unknown>).awaiting_text === true);
}

export async function getLatestPendingAction(prisma: PrismaClient, phoneE164: string, storeId?: string) {
  const rows = await prisma.pendingActions.findMany({
    where: {
      phoneE164,
      ...(storeId ? { storeId } : {}),
      status: PendingStatus.PENDING,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
    take: 40,
  });
  return rows.find((row) => !isAwaitingText(row.payloadJson)) ?? null;
}

/**
 * All pending entries that came from the same inbound message as the latest one.
 * WhatsApp can batch multiple authorized stores. Web requests supply an explicit store.
 */
export async function getLatestPendingBatch(prisma: PrismaClient, phoneE164: string, storeId?: string) {
  const latest = await getLatestPendingAction(prisma, phoneE164, storeId);
  if (!latest) return [];
  if (!latest.messageIdInbound) return [latest];
  const rows = await prisma.pendingActions.findMany({
    where: {
      phoneE164,
      ...(storeId ? { storeId } : {}),
      status: PendingStatus.PENDING,
      expiresAt: { gt: new Date() },
      messageIdInbound: latest.messageIdInbound,
    },
    orderBy: { createdAt: 'asc' },
  });
  return rows.filter((row) => !isAwaitingText(row.payloadJson));
}

export async function confirmPendingAction(prisma: PrismaClient, actionId: string): Promise<boolean> {
  const result = await prisma.pendingActions.updateMany({
    where: { actionId, status: PendingStatus.PENDING },
    data: { status: PendingStatus.CONFIRMED },
  });
  return result.count > 0;
}

export async function cancelPendingAction(prisma: PrismaClient, actionId: string): Promise<boolean> {
  const result = await prisma.pendingActions.updateMany({
    where: { actionId, status: PendingStatus.PENDING },
    data: { status: PendingStatus.CANCELLED },
  });
  return result.count > 0;
}
