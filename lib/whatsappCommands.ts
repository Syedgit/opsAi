import type { PrismaClient } from '@prisma/client';
import { PendingStatus } from '@prisma/client';
import { format, startOfDay, endOfDay } from 'date-fns';
import { deliverStoreMessage, managerPhonesForStore, postToStoreGroups, sendWhatsAppButtons, sendWhatsAppMessage, sendWhatsAppTemplate } from './whatsappMessaging';
import { computerDashboardHint, groupDashboardHint, isPublicAppUrl, sendPrivateDashboardLinks } from './whatsappLogin';
import { handlePhoneLoginKeyword, isPhoneLoginKeyword } from './whatsappPhoneAuth';
import {
  cancelPendingAction,
  confirmPendingAction,
  getLatestPendingAction,
  getLatestPendingBatch,
  isAwaitingText,
} from './pendingActionService';
import { attentionLine } from './agents/attentionLines';
import { adminFlagNotice, failCheckMessages, shortReviewBlurb, whatsAppReviewFollowUp } from './entryReview';
import { describeDepositRule, matchStore, type Check } from './understanding/checks';
import { applyFixToPayload, dailyClosePayload, describeEntryPayload, invoicePayload, scheduleHoursMessage, scheduleSheetMessage } from './understanding/plan';
import { mergeDailyCloseReports } from './understanding/closeMerge';
import { reportFromClosePayload } from './understanding/depositDue';
import type { DailyCloseReport } from './understanding/schema';
import {
  businessDayOf,
  formatDaySummary,
  loadDayActivity,
  storeTypeOf,
  summaryKindForStore,
} from './understanding/daySummary';
import { formatBagLine, formatSlipResult, isDepositStoreType, loadDepositBag } from './understanding/depositDue';
import { DepositRuleSchema, clearDepositRule, parseStoredProfile, saveDepositRule } from './understanding/profileStore';
import { loadStoreProfiles } from './understanding/storeProfiles';
import { completeOpenFuelPriceTask, describeOpenTasks } from './tasks/evidence';
import { describeOpenBills, formatInvoiceDay, loadOpenInvoices, scheduleInvoicePaymentReminder } from './tasks/invoiceReminder';
import { localDateString } from './tasks/time';
import type { Invoice } from './understanding/schema';

export interface CommandResult {
  success: boolean;
  message: string;
  storeId?: string;
}

const COMMAND_RE =
  /^(OK|CANCEL|FIX|STATUS|TODAY|TASKS|WEEK|MONTH|HELP|SEND|RULE|DUE|STOP|GOTIT|SUMMARY|LOGIN|START|SIGNIN|DASHBOARD)(\s|$)/i;
/** Taps on opsAi's buttons arrive as their title when Meta drops the payload. */
const TAP_RE = /^(show summary|👍 got it|got it)$/i;
/** Old link command only — not "store sales" / "store cash" captions on a close photo. */
const STORE_LINK_RE = /^STORE(\s+S\d+)?$/i;

/** "take all as OK", "OK all", "approve all" — save every draft waiting for this store. */
export function isBulkOk(text: string): boolean {
  const trimmed = text.trim().replace(/[.!]+$/, '');
  return (
    /^take\s+all\s+as\s+ok(?:ay)?$/i.test(trimmed) ||
    /^(?:ok|okay|approve|confirm|save|accept)\s+all$/i.test(trimmed) ||
    /^(?:all|everything)\s+(?:ok|okay|approved)$/i.test(trimmed)
  );
}

export function isWhatsAppCommand(text: string): boolean {
  const trimmed = text.trim();
  return (
    COMMAND_RE.test(trimmed) ||
    STORE_LINK_RE.test(trimmed) ||
    TAP_RE.test(trimmed) ||
    isPhoneLoginKeyword(trimmed)
  );
}

export async function handleWhatsAppCommand(
  prisma: PrismaClient,
  phoneE164: string,
  commandText: string,
  extra: { groupId?: string | null } = {}
): Promise<CommandResult> {
  const trimmed = commandText.trim();
  if (/^show summary$/i.test(trimmed)) return handleShowSummary(prisma, phoneE164, []);
  if (/^(👍 )?got it$/i.test(trimmed)) return { success: true, message: '' };
  if (isPhoneLoginKeyword(trimmed) || /^(log\s*in|sign\s*in)$/i.test(trimmed)) {
    return handlePhoneLoginKeyword(prisma, phoneE164);
  }

  const parts = trimmed.split(/\s+/);
  const command = parts[0].toUpperCase();

  switch (command) {
    case 'GOTIT':
      // Only there so the person writes back and tomorrow's summary still gets through.
      return { success: true, message: '' };
    case 'LOGIN':
    case 'START':
    case 'SIGNIN':
    case 'DASHBOARD':
      return handlePhoneLoginKeyword(prisma, phoneE164);
    case 'SUMMARY':
      return handleShowSummary(prisma, phoneE164, parts.slice(1));
    case 'STOP':
      return handleStop(prisma, phoneE164);
    case 'OK':
      return confirmLatestReport(prisma, phoneE164, extra.groupId ?? null);
    case 'CANCEL':
      return cancelLatestReport(prisma, phoneE164);
    case 'FIX':
      return correctLatestReport(prisma, phoneE164, parts.slice(1));
    case 'STATUS':
      return handleStatus(prisma, phoneE164);
    case 'TODAY':
      return handleToday(prisma, phoneE164);
    case 'TASKS':
      return handleTasks(prisma, phoneE164);
    case 'RULE':
      return handleRule(prisma, phoneE164, parts.slice(1));
    case 'HELP':
      return handleHelp();
    case 'DUE':
      return handleDue(prisma, phoneE164);
    case 'STORE':
      return {
        success: false,
        message:
          'Store linking via WhatsApp is disabled for security. Ask your store owner to add your number from the dashboard.',
      };
    default:
      return {
        success: false,
        message: 'Unknown command. Reply HELP for available commands.',
      };
  }
}

function sourceGroupId(payload: Record<string, unknown> | null, inboundGroupId?: string | null): string | null {
  const fromPayload = typeof payload?.source_group_id === 'string' ? payload.source_group_id.trim() : '';
  const inbound = inboundGroupId?.trim() || '';
  return fromPayload || inbound || null;
}

export async function confirmLatestReport(prisma: PrismaClient, phoneE164: string, inboundGroupId?: string | null, storeId?: string): Promise<CommandResult> {
  const batch = await getLatestPendingBatch(prisma, phoneE164, storeId);
  if (batch.length === 0) {
    // Also the answer to the welcome template ("Reply OK to confirm").
    return {
      success: true,
      message: "✅ You're all set. Send today's close, an invoice, or a photo here. Reply HELP for commands.",
    };
  }
  return confirmDraftBatch(prisma, phoneE164, batch, inboundGroupId);
}

/** Save every draft still waiting for this store. A hard fail stays waiting. */
export async function confirmAllWaitingDrafts(
  prisma: PrismaClient,
  phoneE164: string,
  storeId: string,
  inboundGroupId?: string | null
): Promise<CommandResult> {
  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { storeName: true },
  });
  const storeName = store?.storeName || storeId;
  const rows = await prisma.pendingActions.findMany({
    where: { storeId, status: PendingStatus.PENDING },
    orderBy: { createdAt: 'asc' },
  });
  const open = rows.filter((row) => !isAwaitingText(row.payloadJson));
  const held = open.filter((row) => failCheckMessages(row.payloadJson).length > 0);
  const ready = open.filter((row) => failCheckMessages(row.payloadJson).length === 0);
  if (ready.length === 0 && held.length === 0) {
    return { success: true, message: `${storeName}\nNothing is waiting for OK.`, storeId };
  }
  if (ready.length === 0) {
    return {
      success: false,
      storeId,
      message: [
        `${storeName}`,
        'Not saved yet — fix these first:',
        ...held.map((row) => `• ${attentionLine(row)}`),
        '',
        'Reply FIX <field> <value>, then OK. Or CANCEL.',
      ].join('\n'),
    };
  }
  const saved = await confirmDraftBatch(prisma, phoneE164, ready, inboundGroupId);
  if (held.length === 0) return saved;
  return {
    ...saved,
    storeId,
    message: [
      saved.message,
      '',
      `Still waiting, fix these first:`,
      ...held.map((row) => `• ${attentionLine(row)}`),
    ].join('\n'),
  };
}

async function confirmDraftBatch(
  prisma: PrismaClient,
  phoneE164: string,
  batch: Awaited<ReturnType<typeof getLatestPendingBatch>>,
  inboundGroupId?: string | null
): Promise<CommandResult> {
  // Hard fails stay in WhatsApp: FIX before OK. Soft flags can save, then we repeat them in the reply.
  const blocked: string[] = [];
  for (const pending of batch) {
    const fails = failCheckMessages(pending.payloadJson);
    if (fails.length === 0) continue;
    for (const msg of fails) {
      if (!blocked.includes(msg)) blocked.push(msg);
    }
  }
  if (blocked.length > 0) {
    return {
      success: false,
      message: [
        '❌ Not saved yet — fix these first:',
        ...blocked.map((m) => `• ${m}`),
        '',
        'Reply FIX <field> <value> (example: FIX cash 1260), then OK. Or CANCEL.',
      ].join('\n'),
      storeId: batch[0].storeId,
    };
  }

  let sheetsWritten = 0;
  let sheetsFailed = 0;
  const learned: string[] = [];
  const hoursPosted: string[] = [];
  const hoursPostedDirect: string[] = [];
  const hoursNotPosted: string[] = [];
  const invoiceReminders: string[] = [];
  const softFlags: string[] = [];

  for (const pending of batch) {
    let payload = pending.payloadJson as Record<string, unknown> | null;
    let mergedAway = false;
    const updateId = typeof payload?.updates_action_id === 'string' ? payload.updates_action_id : '';
    if (payload?._kind === 'daily_close' && updateId && updateId !== pending.actionId) {
      try {
        const original = await prisma.pendingActions.findFirst({
          where: { actionId: updateId, storeId: pending.storeId },
        });
        const incoming = reportFromClosePayload(payload);
        if (original && incoming) {
          const origPayload = (original.payloadJson ?? {}) as Record<string, unknown>;
          const existing = reportFromClosePayload(origPayload);
          const merged = existing ? mergeDailyCloseReports(existing, incoming) : incoming;
          const checks = Array.isArray(payload.checks) ? (payload.checks as Check[]) : [];
          const review = Array.isArray(payload.needs_review) ? (payload.needs_review as string[]) : [];
          const mergedPayload = {
            ...origPayload,
            ...dailyClosePayload(merged as DailyCloseReport, checks, review),
          };
          await prisma.pendingActions.update({
            where: { actionId: original.actionId },
            data: { payloadJson: mergedPayload as object, status: PendingStatus.CONFIRMED },
          });
          await prisma.pendingActions.update({
            where: { actionId: pending.actionId },
            data: { status: PendingStatus.CANCELLED },
          });
          payload = mergedPayload;
          mergedAway = true;
        }
      } catch (e) {
        console.warn('Could not merge close pages', e instanceof Error ? e.message : e);
      }
    }

    if (!mergedAway) {
      await confirmPendingAction(prisma, pending.actionId);
    }

    const followUp = whatsAppReviewFollowUp(payload, pending.confidence);
    if (followUp && !softFlags.includes(followUp)) softFlags.push(followUp);

    // The owner saw "OK also teaches me this store's deposit rule" and confirmed, so remember it.
    const proposed = payload?.suggested_deposit_rule;
    const rule = proposed ? DepositRuleSchema.safeParse(proposed) : null;
    if (rule?.success) {
      try {
        await saveDepositRule(prisma, pending.storeId, rule.data);
        const store = await prisma.storeConfig.findUnique({
          where: { storeId: pending.storeId },
          select: { storeName: true },
        });
        learned.push(
          `🧠 Remembered the deposit rule for ${store?.storeName ?? pending.storeId}: ${describeDepositRule(rule.data)}.`
        );
      } catch (e) {
        console.warn('Could not save deposit rule', e instanceof Error ? e.message : e);
      }
    }
    if ((payload?._kind === 'invoice' || payload?._kind === 'invoice_payment') && payload.invoice) {
      if (payload._kind === 'invoice_payment' && typeof payload.updates_action_id === 'string') {
        try {
          const original = await prisma.pendingActions.findFirst({
            where: { actionId: payload.updates_action_id, storeId: pending.storeId },
          });
          const invoice = payload.invoice as Invoice;
          const checks = Array.isArray(payload.checks) ? (payload.checks as Check[]) : [];
          const review = Array.isArray(payload.needs_review) ? (payload.needs_review as string[]) : [];
          if (original) {
            const origPayload = (original.payloadJson ?? {}) as Record<string, unknown>;
            await prisma.pendingActions.update({
              where: { actionId: original.actionId },
              data: { payloadJson: { ...origPayload, ...invoicePayload(invoice, checks, review), _kind: 'invoice' } as object },
            });
          } else {
            await prisma.pendingActions.update({
              where: { actionId: pending.actionId },
              data: { payloadJson: { ...payload, ...invoicePayload(invoice, checks, review), _kind: 'invoice' } as object },
            });
          }
        } catch (e) {
          console.warn('Could not merge invoice payment', e instanceof Error ? e.message : e);
        }
      }
      try {
        const store = await prisma.storeConfig.findUnique({
          where: { storeId: pending.storeId },
          select: { storeName: true, timezone: true },
        });
        const timeZone = store?.timezone || 'America/New_York';
        const now = new Date();
        const result = await scheduleInvoicePaymentReminder(prisma, pending.storeId, payload.invoice as Invoice, {
          today: localDateString(now, timeZone),
          now,
          timeZone,
        });
        if (result.scheduled) {
          invoiceReminders.push(
            `⏰ I'll send a reminder on ${formatInvoiceDay(result.reminderDate)} to pay ${result.title.replace(/^Pay /, '')}.`
          );
        }
      } catch (e) {
        console.warn('Could not schedule invoice payment reminder', e instanceof Error ? e.message : e);
      }
    }

    const payloadKind = (pending.payloadJson as Record<string, unknown> | null)?._kind;
    if (payloadKind === 'fuel_prices') {
      const source = (pending.payloadJson as { source?: string }).source === 'own' ? 'own' : 'competitor';
      try {
        await completeOpenFuelPriceTask(prisma, {
          storeId: pending.storeId,
          phoneE164,
          source,
        });
      } catch (e) {
        console.warn('Could not close competitor-price task', e instanceof Error ? e.message : e);
      }
    }

    // Confirmed hours go to the store group, or 1:1 to the owner when there is no group. Never pay.
    if (payloadKind === 'work_schedule') {
      const store = await prisma.storeConfig.findUnique({ where: { storeId: pending.storeId }, select: { storeName: true } });
      const payloadJson = pending.payloadJson as Record<string, unknown>;
      const storeName = store?.storeName ?? pending.storeId;
      const sheet = scheduleSheetMessage(payloadJson, storeName);
      const extraGroup = sourceGroupId(pending.payloadJson as Record<string, unknown> | null, inboundGroupId);
      const delivery = sheet
        ? await deliverStoreMessage(prisma, pending.storeId, sheet, {
            extraGroupId: extraGroup,
            extraPhone: phoneE164,
            directMessage: scheduleHoursMessage(payloadJson, storeName),
          })
        : { posted: 0, via: 'none' as const };
      if (delivery.via === 'group') hoursPosted.push(store?.storeName ?? pending.storeId);
      else if (delivery.via === 'direct') hoursPostedDirect.push(store?.storeName ?? pending.storeId);
      else hoursNotPosted.push(store?.storeName ?? pending.storeId);
    }

    try {
      const { writeConfirmedActionToSheets } = await import('./googleSheetsWrite');
      const result = await writeConfirmedActionToSheets(
        prisma,
        pending.storeId,
        pending.type,
        payload,
        pending.confidence
      );
      if (result === 'written') sheetsWritten += 1;
    } catch (e) {
      sheetsFailed += 1;
      console.warn('Google Sheets write failed', e instanceof Error ? e.message : e);
    }
  }

  const count = batch.length > 1 ? `${batch.length} entries` : 'entry';
  const storeIds = [...new Set(batch.map((p) => p.storeId))];
  const storeRows = await prisma.storeConfig.findMany({
    where: { storeId: { in: storeIds } },
    select: { storeId: true, storeName: true },
  });
  const nameById = new Map(storeRows.map((s) => [s.storeId, s.storeName || s.storeId]));
  const storeNames = storeIds.map((id) => nameById.get(id) || id);
  const head = storeNames.length === 1 ? storeNames[0] : storeNames.join(' · ');
  const orderOnly = batch.every((p) => {
    const payload = p.payloadJson as Record<string, unknown> | null;
    return payload?._kind === 'order' || p.type === 'ORDER_REQUEST';
  });
  const place = orderOnly ? 'Sales → Orders' : 'Daily sales / Invoices';
  const sheetLine =
    sheetsFailed > 0
      ? 'The Google Sheet could not be updated.'
      : sheetsWritten > 0
        ? 'Copied to the Google Sheet.'
        : '';
  let message = head ? `${head}\nSaved ${count}. ${place}.` : `Saved ${count}. ${place}.`;
  if (sheetLine) message += `\n${sheetLine}`;
  if (orderOnly) {
    message += '\nIf the store or vendor is wrong, say it here, like: save it to Rockaway, or vendor ABC.';
  }

  if (softFlags.length > 0) message += `\n\n${softFlags.join('\n\n')}`;
  if (learned.length > 0) message += `\n${learned.join('\n')}`;
  if (hoursPosted.length > 0) message += `\n📣 Posted this week's shifts to the ${hoursPosted.join(' and ')} group.`;
  if (hoursPostedDirect.length > 0) {
    message += `\n📣 Sent the hours to your WhatsApp${hoursPostedDirect.length === 1 ? '' : ` (${hoursPostedDirect.join(' and ')})`}.`;
  }
  if (hoursNotPosted.length > 0) {
    message += `\n⚠️ Hours are on the dashboard, but I could not send them on WhatsApp.`;
  }
  if (invoiceReminders.length > 0) message += `\n${invoiceReminders.join('\n')}`;

  // Staff confirm the day; the money summary goes to owners and managers only.
  let isStaff = false;
  try {
    const sender = await prisma.userDirectory.findUnique({ where: { phoneE164 }, select: { role: true } });
    isStaff = sender?.role === 'STAFF';
  } catch {
    isStaff = false;
  }

  const flagBlurbs = batch
    .map((p) => shortReviewBlurb(p.payloadJson, p.confidence))
    .filter((b): b is string => Boolean(b));
  const wrapUp = await maybePostDaySummary(prisma, batch, isStaff ? undefined : phoneE164, flagBlurbs);
  if (wrapUp) message += isStaff ? '\n📤 The end-of-day summary went to the owner and managers.' : `\n\n${wrapUp}`;

  // If there was no day summary (e.g. invoice only), still ping owners/managers about flags.
  if (flagBlurbs.length > 0 && !wrapUp) {
    const flagged = await notifyManagersOfFlags(prisma, batch[0].storeId, flagBlurbs, isStaff ? undefined : phoneE164);
    if (flagged > 0) message += `\n📤 Flagged details went to ${flagged} owner${flagged === 1 ? '' : 's'}/manager${flagged === 1 ? '' : 's'}.`;
  }

  const bagNote = await maybeDepositBagNote(prisma, batch);
  if (bagNote) message += `\n${bagNote}`;

  return { success: true, message, storeId: batch[0].storeId };
}

/** End of day: every owner and manager gets the summary 1:1 (not the person who just confirmed it). */
async function sendSummaryToManagers(
  prisma: PrismaClient,
  store: { storeId: string; storeName: string; day: string },
  text: string,
  senderPhone?: string
): Promise<number> {
  try {
    const phones = await managerPhonesForStore(prisma, store.storeId);
    if (!Array.isArray(phones)) return 0;
    let sent = 0;
    for (const phone of phones.filter((p) => p !== senderPhone)) {
      // The tap keeps the 24-hour window open for tomorrow's summary.
      const direct = await sendWhatsAppButtons(prisma, phone, text, [{ id: 'GOTIT', title: '👍 Got it' }], store.storeId);
      if (direct.ok) {
        sent += 1;
        continue;
      }
      if (!direct.windowClosed) continue;
      const nudge = await sendWhatsAppTemplate(prisma, phone, 'daily_summary_ready', [store.storeName], store.storeId, {
        buttonPayloads: [`SUMMARY ${store.storeId} ${store.day}`],
      });
      if (nudge.ok) sent += 1;
    }
    return sent;
  } catch (e) {
    console.warn('Could not send the day summary to managers', e instanceof Error ? e.message : e);
    return 0;
  }
}

/** The end-of-day text: sales, invoices, paid outs, tasks, and what goes to the bank. */
async function buildDaySummary(
  prisma: PrismaClient,
  store: { storeId: string; timezone?: string | null; profileJson?: unknown },
  kind: NonNullable<ReturnType<typeof summaryKindForStore>>,
  day: string,
  now: Date
): Promise<string | null> {
  const activity = await loadDayActivity(prisma, store.storeId, day, kind, now);
  if (!activity) return null;
  let text = formatDaySummary(activity, { withDepositBag: kind === 'store_day' });
  if (!text) return null;
  if (kind === 'store_day') {
    const bag = await loadDepositBag(prisma, store, now, { includeTodayCloses: true });
    const bagLine = formatBagLine(bag, day);
    if (bagLine) text += `\n${bagLine}`;
  }
  return text;
}

/** "Show summary" from the template: owners and managers of that store only. */
async function handleShowSummary(prisma: PrismaClient, phoneE164: string, args: string[]): Promise<CommandResult> {
  const sender = await prisma.userDirectory.findUnique({ where: { phoneE164 }, select: { storeId: true, role: true } });
  const storeId = (args[0] || sender?.storeId || '').toUpperCase();
  if (!storeId) return { success: false, message: 'I could not tell which store. Reply HELP for commands.' };
  const managers = await managerPhonesForStore(prisma, storeId);
  if (!managers.includes(phoneE164)) {
    return { success: false, message: 'The end-of-day summary is for owners and managers.' };
  }
  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { storeId: true, storeName: true, timezone: true, setupJson: true, profileJson: true },
  });
  if (!store) return { success: false, message: 'Store not found.' };
  const now = new Date();
  let day = /^\d{4}-\d{2}-\d{2}$/.test(args[1] ?? '') ? args[1] : '';
  if (!day) {
    const last = await prisma.pendingActions.findFirst({
      where: { storeId, status: 'CONFIRMED', type: 'STORE_SALES' },
      orderBy: { createdAt: 'desc' },
      select: { type: true, payloadJson: true },
    });
    const rows = last ? [{ type: last.type, payload: (last.payloadJson ?? {}) as Record<string, unknown> }] : [];
    day = businessDayOf(rows, now, store.timezone?.trim() || 'America/New_York');
  }
  const kind = summaryKindForStore(storeTypeOf(store.setupJson), [{ type: 'STORE_SALES', payload: { _kind: 'daily_close' } }]);
  const text = kind ? await buildDaySummary(prisma, store, kind, day, now) : null;
  return { success: Boolean(text), message: text ?? `No end-of-day summary for ${store.storeName} yet.`, storeId };
}

/** STOP from the welcome template: no more messages to this number until the owner adds it again. */
async function handleStop(prisma: PrismaClient, phoneE164: string): Promise<CommandResult> {
  await prisma.userDirectory.updateMany({ where: { phoneE164, isActive: true }, data: { isActive: false } });
  return {
    success: true,
    message: "You won't get opsAi messages on this number. If this was a mistake, ask your store owner to add you again.",
  };
}

async function notifyManagersOfFlags(
  prisma: PrismaClient,
  storeId: string,
  blurbs: string[],
  senderPhone?: string
): Promise<number> {
  try {
    const store = await prisma.storeConfig.findUnique({ where: { storeId }, select: { storeName: true } });
    const notice = adminFlagNotice(store?.storeName || storeId, blurbs);
    if (!notice) return 0;
    const phones = await managerPhonesForStore(prisma, storeId);
    if (!Array.isArray(phones)) return 0;
    let sent = 0;
    for (const phone of phones.filter((p) => p !== senderPhone)) {
      if (await sendWhatsAppMessage(prisma, phone, notice, storeId)) sent += 1;
    }
    return sent;
  } catch (e) {
    console.warn('Could not send flag notice to managers', e instanceof Error ? e.message : e);
    return 0;
  }
}

async function maybePostDaySummary(
  prisma: PrismaClient,
  batch: Array<{ storeId: string; type: string; payloadJson: unknown }>,
  senderPhone?: string,
  flagBlurbs: string[] = []
): Promise<string | null> {
  const storeId = batch[0]?.storeId;
  if (!storeId) return null;
  try {
    const store = await prisma.storeConfig.findUnique({
      where: { storeId },
      select: { storeId: true, storeName: true, timezone: true, setupJson: true, profileJson: true },
    });
    const rows = batch.map((p) => ({
      type: p.type,
      payload: (p.payloadJson ?? {}) as Record<string, unknown>,
    }));
    const kind = summaryKindForStore(storeTypeOf(store?.setupJson), rows);
    if (!kind) return null;
    const timeZone = store?.timezone?.trim() || 'America/New_York';
    const now = new Date();
    const day = businessDayOf(rows, now, timeZone);
    const activity = await loadDayActivity(prisma, storeId, day, kind, now);
    if (!activity) return null;
    let text = await buildDaySummary(prisma, store ?? { storeId }, kind, day, now);
    if (!text) return null;
    const flagNote = adminFlagNotice(store?.storeName || storeId, flagBlurbs);
    if (flagNote) text += `\n\n${flagNote}`;
    const hasClose = rows.some((r) => r.type === 'STORE_SALES' || r.payload._kind === 'daily_close');
    if (hasClose) {
      const sent = await sendSummaryToManagers(prisma, { storeId, storeName: store?.storeName || 'your', day }, text, senderPhone);
      if (sent > 0) text += `\n📤 Sent to ${sent} owner${sent === 1 ? '' : 's'}/manager${sent === 1 ? '' : 's'}.`;
    }
    try {
      const privateLinks = await sendPrivateDashboardLinks(prisma, storeId, store?.storeName || 'Store');
      if (privateLinks > 0) text += `\n${groupDashboardHint()}`;
      else if (!isPublicAppUrl()) text += `\n${computerDashboardHint(store?.storeName || 'this store')}`;
    } catch (e) {
      console.warn('Could not send private dashboard links', e instanceof Error ? e.message : e);
    }
    const extraGroup = rows.map((r) => sourceGroupId(r.payload)).find((id) => id) ?? null;
    const posted = hasClose && (await postToStoreGroups(prisma, storeId, text, extraGroup)) > 0;
    return posted ? `${text}\n📣 Posted to the group.` : text;
  } catch (e) {
    console.warn('Could not build the day summary', e instanceof Error ? e.message : e);
    return null;
  }
}

async function maybeDepositBagNote(
  prisma: PrismaClient,
  batch: Array<{ storeId: string; type: string; payloadJson: unknown }>
): Promise<string | null> {
  const storeId = batch[0]?.storeId;
  if (!storeId) return null;
  const hasSlip = batch.some((p) => (p.payloadJson as Record<string, unknown> | null)?._kind === 'deposit_receipt');
  if (!hasSlip) return null;
  try {
    const store = await prisma.storeConfig.findUnique({
      where: { storeId },
      select: { storeId: true, storeName: true, timezone: true, setupJson: true, profileJson: true },
    });
    if (!store || !isDepositStoreType(storeTypeOf(store.setupJson))) return null;
    const bag = await loadDepositBag(prisma, store, new Date(), { includeTodayCloses: true });
    return formatSlipResult(bag);
  } catch (e) {
    console.warn('Could not update the deposit bag', e instanceof Error ? e.message : e);
    return null;
  }
}

export async function cancelLatestReport(prisma: PrismaClient, phoneE164: string, storeId?: string): Promise<CommandResult> {
  const batch = await getLatestPendingBatch(prisma, phoneE164, storeId);
  if (batch.length === 0) {
    return { success: false, message: 'No pending action found.' };
  }
  for (const pending of batch) {
    await cancelPendingAction(prisma, pending.actionId);
  }
  return {
    success: true,
    message: batch.length > 1 ? `❌ Cancelled ${batch.length} entries.` : '❌ Cancelled.',
    storeId: batch[0].storeId,
  };
}

export async function correctLatestReport(
  prisma: PrismaClient,
  phoneE164: string,
  args: string[],
  storeId?: string
): Promise<CommandResult> {
  if (args.length < 2) {
    return { success: false, message: 'Usage: FIX <field> <value>\nExample: FIX amount 1260' };
  }

  const batch = await getLatestPendingBatch(prisma, phoneE164, storeId);
  if (batch.length === 0) {
    return { success: false, message: 'No pending action found.' };
  }
  if (batch.length > 1) {
    return {
      success: false,
      message: `That message had ${batch.length} entries, so FIX can't tell which one you mean. Reply CANCEL, then send it again with the correction.`,
      storeId: batch[0].storeId,
    };
  }
  const pending = batch[0];

  const field = args[0].toLowerCase();
  const value = args.slice(1).join(' ');
  const payload = { ...(pending.payloadJson as Record<string, unknown>) };

  if (payload._kind) {
    const fixed = applyFixToPayload(payload, field, value);
    if (!fixed.ok) {
      return { success: false, message: fixed.message, storeId: pending.storeId };
    }
    await prisma.pendingActions.update({
      where: { actionId: pending.actionId },
      data: { payloadJson: fixed.payload as object },
    });
    const store = await prisma.storeConfig.findUnique({
      where: { storeId: pending.storeId },
      select: { storeName: true, profileJson: true },
    });
    const summary = describeEntryPayload(
      fixed.payload,
      store?.storeName ?? pending.storeId,
      parseStoredProfile(store?.profileJson).gallonCommission
    );
    // Show the corrected entry so the owner can see the fix took; fall back to warnings alone for old-format entries.
    const warnings = summary
      ? ['', ...summary, '']
      : (fixed.payload.checks as Array<{ status: string; message: string }>)
          .filter((c) => c.status !== 'pass')
          .map((c) => `⚠️ ${c.message}`);
    const suggested = DepositRuleSchema.safeParse(fixed.payload.suggested_deposit_rule);
    const teaching = suggested.success
      ? [`💡 OK also teaches me this store's deposit rule (${describeDepositRule(suggested.data)}).`]
      : [];
    const vendorName = typeof fixed.payload.vendor === 'string' ? fixed.payload.vendor.trim() : '';
    const nextStep =
      fixed.payload._kind === 'order' && vendorName
        ? `Reply OK if this is right so we can send this order to ${vendorName}, or FIX to change more.`
        : 'Reply OK to save, or FIX to change more.';
    return {
      success: true,
      message: [`🔧 Updated ${field}.`, ...warnings, ...teaching, nextStep].join('\n'),
      storeId: pending.storeId,
    };
  }

  if (['amount', 'cash', 'card', 'tax', 'total_inside', 'gallons', 'fuel_sales', 'fuel_gp', 'qty'].includes(field)) {
    payload[field] = parseFloat(value) || 0;
  } else {
    payload[field] = value;
  }

  await prisma.pendingActions.update({
    where: { actionId: pending.actionId },
    data: { payloadJson: payload as object },
  });

  // One reply only — processWhatsAppMessage sends result.message (do not sendWhatsApp here).
  return {
    success: true,
    message: `🔧 Updated ${field}. Reply OK to confirm or FIX to change more.`,
    storeId: pending.storeId,
  };
}

async function handleStatus(prisma: PrismaClient, phoneE164: string): Promise<CommandResult> {
  const pending = await getLatestPendingAction(prisma, phoneE164);
  if (!pending) {
    return { success: true, message: 'No pending actions.' };
  }
  return {
    success: true,
    message: `📋 Pending ${pending.type}\nConfidence: ${(pending.confidence * 100).toFixed(0)}%\n\nReply OK to confirm or CANCEL to reject.`,
    storeId: pending.storeId,
  };
}

async function handleToday(prisma: PrismaClient, phoneE164: string): Promise<CommandResult> {
  const user = await prisma.userDirectory.findUnique({ where: { phoneE164 } });
  if (!user?.storeId) {
    return { success: false, message: 'Your number is not linked to a store yet.' };
  }

  const today = startOfDay(new Date());
  const count = await prisma.pendingActions.count({
    where: {
      storeId: user.storeId,
      status: PendingStatus.CONFIRMED,
      createdAt: { gte: today, lte: endOfDay(new Date()) },
    },
  });

  return {
    success: true,
    message: `📊 Today (${format(today, 'MMM dd, yyyy')}): ${count} entries confirmed.`,
    storeId: user.storeId,
  };
}

async function handleRule(prisma: PrismaClient, phoneE164: string, args: string[]): Promise<CommandResult> {
  const member = await prisma.userDirectory.findUnique({
    where: { phoneE164 },
    select: { role: true, storeId: true, isActive: true },
  });
  if (!member?.isActive || !member.storeId) {
    return { success: false, message: 'Your number is not linked to a store yet.' };
  }
  if (member.role !== 'OWNER' && member.role !== 'MANAGER') {
    return { success: false, message: 'Only owners and managers can view or change deposit rules.' };
  }

  const profiles = await loadStoreProfiles(prisma, member.storeId, { includeOwnerSiblings: true });

  if (args[0]?.toUpperCase() === 'CLEAR') {
    const name = args.slice(1).join(' ').trim();
    if (!name && profiles.length > 1) {
      return { success: false, message: 'Which store? Example: RULE CLEAR Rockaway', storeId: member.storeId };
    }
    const target = name ? matchStore(name, profiles).profile : profiles[0];
    if (!target) {
      return { success: false, message: `I could not find a store called "${name}". Reply RULE to see your stores.`, storeId: member.storeId };
    }
    await clearDepositRule(prisma, target.storeId);
    return {
      success: true,
      message: `🧹 Cleared the deposit rule for ${target.storeName}. I'll suggest one again after your next report.`,
      storeId: member.storeId,
    };
  }

  const lines = profiles.map((p) =>
    p.depositRule
      ? `• ${p.storeName}: deposit = ${describeDepositRule(p.depositRule)}`
      : `• ${p.storeName}: not set yet (I'll suggest one after your next report)`
  );
  return {
    success: true,
    message: ['📐 Deposit rules', ...lines, '', 'To forget one: RULE CLEAR <store name>'].join('\n'),
    storeId: member.storeId,
  };
}

async function handleTasks(prisma: PrismaClient, phoneE164: string): Promise<CommandResult> {
  const member = await prisma.userDirectory.findUnique({ where: { phoneE164 }, select: { storeId: true, isActive: true } });
  if (!member || !member.isActive || !member.storeId) {
    return { success: false, message: 'Your number is not linked to a store. Ask the owner to add you from the dashboard.' };
  }
  return { success: true, message: await describeOpenTasks(prisma, member.storeId), storeId: member.storeId };
}

async function handleDue(prisma: PrismaClient, phoneE164: string): Promise<CommandResult> {
  const member = await prisma.userDirectory.findUnique({
    where: { phoneE164 },
    select: { role: true, storeId: true, isActive: true },
  });
  if (!member?.isActive || !member.storeId) {
    return { success: false, message: 'Your number is not linked to a store yet.' };
  }
  const canAll = member.role === 'OWNER' || member.role === 'MANAGER';
  const profiles = await loadStoreProfiles(prisma, member.storeId, { includeOwnerSiblings: canAll });
  const storeIds = canAll ? profiles.map((p) => p.storeId) : [member.storeId];
  const open = await loadOpenInvoices(prisma, storeIds);
  const names = Object.fromEntries(profiles.map((p) => [p.storeId, p.storeName]));
  return { success: true, message: describeOpenBills(open, names, storeIds.length > 1), storeId: member.storeId };
}

async function handleHelp(): Promise<CommandResult> {
  return {
    success: true,
    message: [
      '📱 opsAi commands',
      '',
      'OK — confirm last entry',
      'CANCEL — discard last entry',
      'FIX <field> <value> — correct a field',
      'STATUS — show pending entry',
      'RULE — see each store\'s deposit rule',
      'TODAY — today\'s confirmed count',
      'TASKS — what is still open for your shift',
      'DUE — vendor bills still owed',
      'LOGIN — open the dashboard (tap-link, no password)',
      'HELP — this message',
      '',
      '💬 Enrolled AI chat (owners/managers, 1:1 only): ask about standing, DMR, or open vendor bills in plain words.',
      '📸 Send a photo or text for sales, invoices, orders, fuel, or paid-outs.',
      '💵 Partial pay: Pepsi paid cash 500 remaining 400 send check Friday.',
      '✅ Answer a task by sending its number with a photo or a few words, for example: 2 190F',
      '📅 Send me a photo of the 7-Eleven Shift Schedule (Time In / Time Out). I add up hours from the sheet. Owners and managers reply OK to save it.',
    ].join('\n'),
  };
}
