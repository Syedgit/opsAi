import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { createPendingAction } from '../pendingActionService';
import { createOpenAiUnderstander, type MessageUnderstander } from './extractor';
import { dailyClosePayload, describeEntryPayload, formatEntriesReply, planUnderstanding, type PlanContext } from './plan';
import { loadOpenInvoices } from '../tasks/invoiceReminder';
import { loadConfirmedTillCash } from './daySummary';
import { loadOpenCloses } from './closeMerge';
import { loadStoreProfiles } from './storeProfiles';
import { checkAiBudget } from './budget';
import { webChatPhone } from './chatPhoto';
import type { DailyCloseReport } from './schema';
import { parseStoredProfile } from './profileStore';

const RETRY_REPLY = "I couldn't read that right now. Please send it again in a minute, or type the numbers like: cash 298 card 1355 gas 1440.";

export interface ChatCloseReply {
  handled: boolean;
  answer: string;
  needsConfirmation: boolean;
}

/**
 * A typed close, not a question. "cash 298 card 1355 gas 1440" is a filing.
 * "what was cash yesterday?" stays a question.
 */
export function looksLikeTypedClose(text: string): boolean {
  const t = text.trim();
  if (t.length < 3 || t.length > 500) return false;
  if (t.endsWith('?')) return false;
  if (/^(yes|ok|save|no|cancel)$/i.test(t)) return false;
  if (/^fix\b/i.test(t)) return false;
  if (/^(how|what|when|where|why|who|which|can|could|show|list|tell)\b/i.test(t)) return false;
  if (!/\d/.test(t)) return false;
  return /\b(cash|card|credit|gas|fuel|gallons?|deposit|sales)\b/i.test(t);
}

function takeAmount(text: string, labels: string[]): { amount: number; rest: string } | null {
  const re = new RegExp(`\\b(?:${labels.join('|')})\\b\\s*[:\\-=]?\\s*\\$?\\s*(\\d[\\d,]*(?:\\.\\d+)?)`, 'i');
  const match = text.match(re);
  if (!match || match.index == null) return null;
  const amount = parseFloat(match[1].replace(/,/g, ''));
  if (!Number.isFinite(amount)) return null;
  return { amount, rest: `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}` };
}

/** Labeled numbers when picture reading is off. Gas is gallons, not dollars. */
export function typedCloseReport(text: string): DailyCloseReport | null {
  let rest = text;
  const take = (labels: string[]): number | null => {
    const hit = takeAmount(rest, labels);
    if (!hit) return null;
    rest = hit.rest;
    return hit.amount;
  };
  const storeCredit = take(['store credit']);
  const storeCash = take(['store cash']);
  const gallons = take(['gallons', 'gallon', 'gal', 'gas', 'fuel']);
  const deposit = take(['deposit']);
  const card = take(['card', 'credit']);
  const cash = take(['cash']);
  const cardSales = storeCredit ?? card;
  const cashSales = storeCash ?? cash;
  if (cardSales == null && cashSales == null && gallons == null) return null;
  return {
    storeHint: null,
    reportDate: null,
    cardSales,
    cashSales,
    storeSalesTotal: null,
    fuelSales: null,
    fuelGallons: gallons,
    fuelDiscounts: null,
    payouts: [],
    reportedDeposit: deposit,
    reportedDayTotal: null,
    periodClosed: null,
  };
}

async function fileRulesClose(
  prisma: PrismaClient,
  input: { userId: string; storeId: string; text: string }
): Promise<ChatCloseReply> {
  const report = typedCloseReport(input.text);
  if (!report) return { handled: false, answer: '', needsConfirmation: false };
  const store = await prisma.storeConfig.findUnique({
    where: { storeId: input.storeId },
    select: { storeName: true, profileJson: true },
  });
  const payload = dailyClosePayload(report, [], [], null, { textReport: report });
  const phone = webChatPhone(input.userId);
  const messageId = `web-close:${randomUUID()}`;
  await createPendingAction(prisma, phone, input.storeId, 'STORE_SALES', payload, 0.6, messageId);
  const rate = parseStoredProfile(store?.profileJson).gallonCommission;
  const lines = describeEntryPayload(payload, store?.storeName || input.storeId, rate) ?? [];
  const answer = `${lines.join('\n')}\n\nReply OK to save, FIX <field> <value> to correct, or CANCEL.`;
  return { handled: true, answer, needsConfirmation: true };
}

/**
 * File a typed close from the app the same way WhatsApp files one.
 * The reply is the sales receipt. Save and Cancel already on the thread confirm it.
 */
export async function answerChatClose(
  prisma: PrismaClient,
  input: { userId: string; storeId: string; text: string; now?: Date; understander?: MessageUnderstander | null }
): Promise<ChatCloseReply> {
  const text = input.text.trim();
  if (!looksLikeTypedClose(text)) return { handled: false, answer: '', needsConfirmation: false };

  const now = input.now ?? new Date();
  const understander = input.understander === undefined ? createOpenAiUnderstander() : input.understander;
  if (!understander) return fileRulesClose(prisma, { ...input, text });

  const budget = await checkAiBudget(prisma, input.storeId, now);
  if (!budget.allowed) return fileRulesClose(prisma, { ...input, text });

  const profiles = await loadStoreProfiles(prisma, input.storeId, { includeOwnerSiblings: false });
  let understanding;
  try {
    understanding = await understander.understand({ text, profiles, now });
  } catch {
    return fileRulesClose(prisma, { ...input, text });
  }
  if (understanding.kind !== 'daily_close') return { handled: false, answer: '', needsConfirmation: false };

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
    messageText: text,
    source: 'text',
    textStores: [],
  };
  const plan = planUnderstanding(understanding, ctx);
  if (plan.entries.length === 0) {
    return { handled: true, answer: plan.notice || RETRY_REPLY, needsConfirmation: false };
  }

  const phone = webChatPhone(input.userId);
  const messageId = `web-close:${randomUUID()}`;
  for (const entry of plan.entries) {
    await createPendingAction(prisma, phone, entry.storeId, entry.actionType, entry.payload, entry.confidence, messageId);
  }
  const waiting = plan.entries.some((entry) => !entry.awaitingText);
  return { handled: true, answer: formatEntriesReply(plan.entries), needsConfirmation: waiting };
}
