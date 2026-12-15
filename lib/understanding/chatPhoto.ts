import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { createPendingAction } from '../pendingActionService';
import { createOpenAiUnderstander } from './extractor';
import { formatEntriesReply, planUnderstanding, type PlanContext } from './plan';
import { loadOpenInvoices } from '../tasks/invoiceReminder';
import { loadConfirmedTillCash } from './daySummary';
import { loadOpenCloses } from './closeMerge';
import { loadStoreProfiles } from './storeProfiles';
import { loadTextStores } from './service';
import type { AiUsageRecord } from './usage';
import { checkAiBudget } from './budget';
import { readProductLabelPhoto, LABEL_PHOTO_OFF } from '../tasks/labelPhoto';
import { LABEL_DATE_UNREADABLE, answerLabelMessage } from '../tasks/productLabels';
import { localDateString } from '../tasks/time';

/** Pending rows for an app-chat photo are keyed to the signed-in user, not a WhatsApp number. */
export function webChatPhone(userId: string): string {
  return `web:${userId}`;
}

export function isPhotoSaveReply(text: string): boolean {
  return /Reply OK to save/i.test(text);
}

export function photoSaveDecision(question: string): 'confirm' | 'cancel' | 'fix' | null {
  const q = question.trim();
  if (/^(yes|ok|save)$/i.test(q)) return 'confirm';
  if (/^(no|cancel)$/i.test(q)) return 'cancel';
  if (/^fix\s+\S/i.test(q)) return 'fix';
  return null;
}

const BUDGET_REPLY =
  "This store has used today's smart-reading budget. Typed numbers like cash 298 card 1355 gas 1440 still work. Photos work again tomorrow.";

const RETRY_REPLY = "I couldn't read that right now. Please send it again in a minute, or type the numbers like: cash 298 card 1355 gas 1440.";

export interface ChatPhotoReply {
  answer: string;
  /** Set when the numbers are waiting for OK, so the chat can show Save and Cancel. */
  needsConfirmation: boolean;
}

/**
 * One uploaded photo, saved the same way as a WhatsApp photo.
 * A close, invoice, deposit, schedule, or price board waits for OK.
 * A sticker with no money report is saved as a product label.
 */
export async function answerChatPhoto(
  prisma: PrismaClient,
  input: { userId: string; storeId: string; image: { base64: string; mimeType: string }; caption?: string; now?: Date }
): Promise<ChatPhotoReply> {
  const now = input.now ?? new Date();
  const phone = webChatPhone(input.userId);
  const understander = createOpenAiUnderstander();
  if (!understander) return { answer: LABEL_PHOTO_OFF, needsConfirmation: false };

  const budget = await checkAiBudget(prisma, input.storeId, now);
  if (!budget.allowed) return { answer: BUDGET_REPLY, needsConfirmation: false };

  const profiles = await loadStoreProfiles(prisma, input.storeId, { includeOwnerSiblings: false });
  const usage: AiUsageRecord[] = [];
  let understanding;
  try {
    understanding = await understander.understand({
      text: input.caption?.trim() || '',
      image: input.image,
      profiles,
      now,
      onUsage: (u) => usage.push(u),
    });
  } catch {
    return { answer: RETRY_REPLY, needsConfirmation: false };
  }

  const storeIds = profiles.map((p) => p.storeId);
  const ctx: PlanContext = {
    profiles,
    primaryStoreId: input.storeId,
    now,
    multiStoreSender: profiles.length > 1,
    canTeachRules: true,
    canManageSchedules: true,
    openInvoices: await loadOpenInvoices(prisma, storeIds).catch(() => []),
    tillCash: await loadConfirmedTillCash(prisma, storeIds, now).catch(() => []),
    openCloses: await loadOpenCloses(prisma, storeIds).catch(() => []),
    messageText: input.caption?.trim() || '',
    source: 'photo',
    textStores: await loadTextStores(prisma, storeIds),
  };
  const plan = planUnderstanding(understanding, ctx);
  const messageId = `web-photo:${randomUUID()}`;

  await prisma.messageLog.create({
    data: {
      messageId,
      phoneE164: phone,
      storeId: input.storeId,
      messageType: 'image',
      messageText: input.caption?.trim() || null,
      classification: understanding.kind.toUpperCase(),
      extractedData: { understanding, ...(usage.length ? { usage } : {}) } as object,
      processed: true,
    },
  });

  if (plan.entries.length === 0) {
    // A close the model could not read stays on that reply. A sticker is not a money report, so try the label reader.
    if (understanding.kind !== 'unknown') {
      return { answer: plan.notice || RETRY_REPLY, needsConfirmation: false };
    }
    const store = await prisma.storeConfig.findUnique({ where: { storeId: input.storeId }, select: { timezone: true } });
    const today = localDateString(now, store?.timezone?.trim() || 'America/New_York');
    const label = await readProductLabelPhoto({ image: input.image, today, caption: input.caption });
    if (label.kind === 'label') {
      const saved = await answerLabelMessage(prisma, input.storeId, label.sentence, now);
      return { answer: saved || LABEL_DATE_UNREADABLE, needsConfirmation: false };
    }
    return { answer: plan.notice || (label.kind === 'off' ? LABEL_PHOTO_OFF : LABEL_DATE_UNREADABLE), needsConfirmation: false };
  }

  for (const entry of plan.entries) {
    const payload = entry.payload;
    const updateId = typeof payload.updates_action_id === 'string' ? payload.updates_action_id : '';
    if (entry.kind === 'daily_close' && updateId) {
      const original = await prisma.pendingActions.findFirst({ where: { actionId: updateId, storeId: entry.storeId } });
      if (original?.status === 'PENDING' && original.phoneE164 === phone) {
        const { updates_action_id: _ignored, ...rest } = payload;
        await prisma.pendingActions.update({
          where: { actionId: original.actionId },
          data: { payloadJson: rest as object, confidence: entry.confidence, messageIdInbound: messageId },
        });
        continue;
      }
    }
    await createPendingAction(prisma, phone, entry.storeId, entry.actionType, payload, entry.confidence, messageId);
  }

  const waitingForOk = plan.entries.some((entry) => !entry.awaitingText);
  return { answer: formatEntriesReply(plan.entries), needsConfirmation: waitingForOk };
}
