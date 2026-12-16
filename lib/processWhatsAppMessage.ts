import type { PrismaClient } from '@prisma/client';
import { ClassificationType } from '@prisma/client';
import { classifyMessage } from './messageClassifier';
import { extractDataFromText, unusedNumbers } from './messageExtraction';
import { claimMessage, logMessage, updateMessageLog } from './messageLogService';
import { checkHourlyLimit, shouldReplyNotLinked } from './rateLimit';
import { createPendingAction } from './pendingActionService';
import {
  resolveStoreIdBySenderPhone,
  tryAutoLinkGroupFromSender,
} from './autoLinkWhatsAppGroup';
import { resolveStoreIdForIncomingMessage } from './whatsappStoreResolution';
import { confirmAllWaitingDrafts, handleWhatsAppCommand, isBulkOk, isWhatsAppCommand } from './whatsappCommands';
import { releaseHeldMessages, sendWhatsAppMessage } from './whatsappMessaging';
import { createOpenAiUnderstander } from './understanding/extractor';
import { understandAndRespond } from './understanding/service';
import { routeIntent } from './understanding/intent';
import { isWhereSavedQuestion, whereSavedReply } from './understanding/gate';
import { isSheetConnected } from './googleSheetsRows';
import { tryTaskEvidence } from './tasks/evidence';
import { downloadWhatsAppMedia } from './whatsappMedia';
import { readProductLabelPhoto, LABEL_PHOTO_OFF } from './tasks/labelPhoto';
import { readStoredSetup } from './tasks/storeSetup';
import { localDateString } from './tasks/time';
import { LABEL_DATE_UNREADABLE, answerLabelMessage } from './tasks/productLabels';
import { tryWhatsAppAiChat } from './aiChatAsk';
import { tryOrderChatCorrection } from './understanding/orderChat';
import { checkAiBudget } from './understanding/budget';
import { logApp, logAppError, maskPhone, serializeError } from './requestLog';
import {
  AGENT_DISPLAY,
  agentForWhatsAppPath,
  isAgentEnabled,
  type WaAgentPath,
} from './agents/crew';
import { invoicePayload, saleLinesFromFields } from './understanding/plan';
import type { Invoice } from './understanding/schema';

function logWaPath(fields: {
  messageId: string;
  from: string;
  storeId?: string | null;
  path: WaAgentPath | string;
  type?: ClassificationType | null;
  [key: string]: unknown;
}): void {
  const path = String(fields.path) as WaAgentPath;
  const agentId = agentForWhatsAppPath(
    path,
    fields.type ?? null
  );
  logApp('wa.path', {
    ...fields,
    agentId,
    agent: AGENT_DISPLAY[agentId],
  });
}

export interface ProcessWhatsAppMessageInput {
  messageId: string;
  phoneE164: string;
  messageText?: string;
  mediaId?: string;
  mediaType?: string;
  storeId?: string | null;
  groupId?: string | null;
  phoneNumberId?: string | null;
}

function formatExtractionSummary(type: ClassificationType, fields: Record<string, unknown>): string {
  switch (type) {
    case ClassificationType.ORDER_REQUEST:
      return '📦 Order detected\n\nReply OK to confirm, FIX to correct, or CANCEL to reject.';
    case ClassificationType.INVOICE_EXPENSE:
      return `🧾 Invoice/Expense\nVendor: ${fields.vendor || 'N/A'}\nAmount: $${fields.amount || 0}\n\nReply OK to confirm, FIX to correct, or CANCEL to reject.`;
    case ClassificationType.STORE_SALES: {
      const lines = saleLinesFromFields(fields);
      const body = lines.length > 0 ? lines.join('\n') : 'No amounts read.';
      return `💰 Store Sales\n${body}\n\nReply OK to confirm, FIX to correct, or CANCEL to reject.`;
    }
    case ClassificationType.FUEL_SALES:
      return `⛽ Fuel Sales\nGallons: ${fields.gallons || 0}\nSales: $${fields.fuel_sales || 0}\n\nReply OK to confirm, FIX to correct, or CANCEL to reject.`;
    case ClassificationType.PAID_OUT:
      return `💸 Paid Out\nAmount: $${fields.amount || 0}\n\nReply OK to confirm, FIX to correct, or CANCEL to reject.`;
    default:
      return '📋 Entry detected\n\nReply OK to confirm, FIX to correct, or CANCEL to reject.';
  }
}

/**
 * Process one inbound WhatsApp message (shared by Vercel webhook and Express worker).
 */
export async function processWhatsAppMessage(
  prisma: PrismaClient,
  input: ProcessWhatsAppMessageInput
): Promise<void> {
  const { messageId, phoneE164, messageText = '', mediaId, mediaType } = input;
  const from = maskPhone(phoneE164) ?? '***';

  // Only one worker may process a message, even if Meta delivers it twice.
  const claimed = await claimMessage(prisma, {
    messageId,
    phoneE164,
    messageType: mediaId ? mediaType || 'image' : 'text',
    messageText: messageText.trim() || undefined,
    mediaId,
  });
  if (!claimed) {
    logApp('wa.skip', { messageId, from, reason: 'duplicate' });
    return;
  }
  logApp('wa.message', {
    messageId,
    from,
    type: mediaId ? mediaType || 'media' : 'text',
    hasText: Boolean(messageText.trim()),
    hasGroup: Boolean(input.groupId),
  });

  if (!input.groupId) await releaseHeldMessages(prisma, phoneE164);

  try {
    await handleInboundWhatsApp(prisma, input, from);
  } catch (error) {
    // Meta will not re-run a claimed message, so the sender must hear that it failed.
    logAppError('wa.message.fail', { messageId, from, ...serializeError(error) });
    try {
      await sendWhatsAppMessage(
        prisma,
        phoneE164,
        "😕 I couldn't finish reading that. Please send the photo or numbers again in a minute.",
        input.storeId ?? undefined
      );
      await updateMessageLog(prisma, messageId, { classification: 'ERROR', processed: true });
    } catch (sendError) {
      logAppError('wa.fail_reply', { messageId, ...serializeError(sendError) });
    }
  }
}

async function handleInboundWhatsApp(
  prisma: PrismaClient,
  input: ProcessWhatsAppMessageInput,
  from: string
): Promise<void> {
  const { messageId, phoneE164, messageText = '', mediaId, mediaType } = input;

  let storeId = input.storeId ?? null;
  let groupJustLinked = false;

  if (!storeId) {
    const resolved = await resolveStoreIdForIncomingMessage(
      prisma,
      input.groupId ?? null,
      input.phoneNumberId ?? null
    );
    storeId = resolved.storeId;
  }

  if (input.groupId) {
    const linked = await tryAutoLinkGroupFromSender(prisma, input.groupId, phoneE164);
    if (linked) {
      if (!storeId) storeId = linked.storeId;
      groupJustLinked = linked.linked;
    }
  }

  if (!storeId) {
    storeId = await resolveStoreIdBySenderPhone(prisma, phoneE164);
  }

  const text = messageText.trim();
  logApp('wa.store', { messageId, from, storeId: storeId || null, groupJustLinked });

  if (text && isWhatsAppCommand(text)) {
    await logMessage(prisma, {
      messageId,
      phoneE164,
      storeId,
      messageType: 'text',
      messageText: text,
    });

    const result = await handleWhatsAppCommand(prisma, phoneE164, text, { groupId: input.groupId ?? null });
    logWaPath({ messageId, from, storeId, path: 'command' });
    if (result.message) await sendWhatsAppMessage(prisma, phoneE164, result.message, result.storeId ?? storeId ?? undefined);
    await updateMessageLog(prisma, messageId, { processed: true, storeId: storeId ?? undefined });
    return;
  }

  await logMessage(prisma, {
    messageId,
    phoneE164,
    storeId,
    messageType: mediaId ? mediaType || 'image' : 'text',
    messageText: text || undefined,
    mediaId,
  });

  // Voice notes are ignored completely: no reply, no download, no AI.
  if (mediaId && mediaType?.toLowerCase().startsWith('audio')) {
    logWaPath({ messageId, from, storeId, path: 'audio_ignored' });
    await updateMessageLog(prisma, messageId, { classification: 'AUDIO_IGNORED', processed: true, storeId: storeId ?? undefined });
    return;
  }

  if (!storeId) {
    // One reply per stranger per day; every reply costs money and an open number attracts spam.
    if (await shouldReplyNotLinked(prisma, phoneE164)) {
      await sendWhatsAppMessage(
        prisma,
        phoneE164,
        "📱 I don't recognize this number yet.\n\nOwners: sign up at opsai.us with this WhatsApp number. Staff: ask your owner to add your number on Tasks & alerts → Store admin, then message me again.",
        undefined
      );
    }
    logWaPath({ messageId, from, path: 'not_linked' });
    await updateMessageLog(prisma, messageId, { classification: 'NOT_LINKED', processed: true });
    return;
  }

  const limit = await checkHourlyLimit(prisma, phoneE164);
  if (!limit.allowed) {
    if (limit.notify) {
      await sendWhatsAppMessage(
        prisma,
        phoneE164,
        '⏳ That is a lot of messages in a short time. Please wait a little and send the rest later.',
        storeId
      );
    }
    logWaPath({ messageId, from, storeId, path: 'rate_limited' });
    await updateMessageLog(prisma, messageId, { classification: 'RATE_LIMITED', processed: true, storeId });
    return;
  }

  if (groupJustLinked) {
    await sendWhatsAppMessage(
      prisma,
      phoneE164,
      `✅ ops group connected to your store (${storeId}).\n\nSend sales, invoices, or photos here. Reply HELP for commands.`,
      storeId
    );
  }

  if (!text && !mediaId) {
    logWaPath({ messageId, from, storeId, path: 'empty' });
    await sendWhatsAppMessage(
      prisma,
      phoneE164,
      'Send a photo or text with sales, invoice, order, or fuel details. Reply HELP for commands.',
      storeId
    );
    await updateMessageLog(prisma, messageId, { processed: true, storeId });
    return;
  }

  const storeProfile = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { profileJson: true, setupJson: true, timezone: true },
  });

  // Explicit caption only. Uncaptioned proof, invoice photos and task numbers keep their routes.
  if (mediaId && /^label$/i.test(text.trim()) && readStoredSetup(storeProfile?.setupJson)?.storeType === 'seven_eleven') {
    let answer = LABEL_PHOTO_OFF;
    let readPhoto = false;
    try {
      if ((await checkAiBudget(prisma, storeId)).allowed) {
        const media = await downloadWhatsAppMedia(mediaId);
        answer = LABEL_DATE_UNREADABLE;
        if (media.mimeType.startsWith('image/')) {
          const now = new Date();
          readPhoto = true;
          const label = await readProductLabelPhoto({
            image: { base64: media.buffer.toString('base64'), mimeType: media.mimeType },
            today: localDateString(now, storeProfile?.timezone || 'America/New_York'),
          });
          if (label.kind === 'label') answer = await answerLabelMessage(prisma, storeId, label.sentence, now) || LABEL_DATE_UNREADABLE;
          if (label.kind === 'off') answer = LABEL_PHOTO_OFF;
        }
      }
    } catch {
      answer = 'Could not verify this label. Check the saved list or send the product and printed expiry as text.';
    }
    await sendWhatsAppMessage(prisma, phoneE164, answer, storeId);
    await updateMessageLog(prisma, messageId, { classification: readPhoto ? 'PRODUCT_LABEL_PHOTO' : 'PRODUCT_LABEL', processed: true, storeId });
    return;
  }

  // Replies to shift tasks ("2 190F", a photo with caption 3) are proof for a task, not store data.
  if (isAgentEnabled(storeProfile?.profileJson, 'staff')) {
    try {
      const member = await prisma.userDirectory.findUnique({ where: { phoneE164 }, select: { role: true } });
      const handled = await tryTaskEvidence(prisma, {
        messageId,
        phoneE164,
        storeId,
        text,
        mediaId,
        groupId: input.groupId ?? null,
        role: member?.role ?? null,
      });
      if (handled) {
        logWaPath({ messageId, from, storeId, path: 'task_evidence' });
        return;
      }
    } catch (error) {
      // Tasks must never stop normal reporting (for example while the tables are not created yet).
      logAppError('wa.task_evidence', { messageId, ...serializeError(error) });
    }
  }

  // A dated product label, from the app chat or from staff on WhatsApp. Enjoy by, use by, and expire by all set the reminder.
  if (text) {
    try {
      const labelAnswer = await answerLabelMessage(prisma, storeId, text);
      if (labelAnswer) {
        logWaPath({ messageId, from, storeId, path: 'product_label' });
        await sendWhatsAppMessage(prisma, phoneE164, labelAnswer, storeId);
        await updateMessageLog(prisma, messageId, { classification: 'PRODUCT_LABEL', processed: true, storeId });
        return;
      }
    } catch (error) {
      logAppError('wa.product_label', { messageId, ...serializeError(error) });
    }
  }

  // "save it to Rockaway" or "vendor ABC" corrects the latest order instead of being dropped.
  if (text && !mediaId) {
    try {
      const corrected = await tryOrderChatCorrection(prisma, phoneE164, storeId, text);
      if (corrected) {
        logWaPath({ messageId, from, storeId: corrected.storeId, path: 'order_chat' });
        await sendWhatsAppMessage(prisma, phoneE164, corrected.message, corrected.storeId);
        await updateMessageLog(prisma, messageId, {
          classification: 'ORDER_CHAT',
          processed: true,
          storeId: corrected.storeId,
        });
        return;
      }
    } catch (error) {
      logAppError('wa.order_chat', { messageId, ...serializeError(error) });
    }
  }

  // "take all as OK" saves every draft waiting for this store, not only the latest message.
  if (text && !mediaId && isBulkOk(text)) {
    try {
      const member = await prisma.userDirectory.findUnique({ where: { phoneE164 }, select: { role: true } });
      const allowed = member?.role === 'OWNER' || member?.role === 'MANAGER';
      const result = allowed
        ? await confirmAllWaitingDrafts(prisma, phoneE164, storeId, input.groupId ?? null)
        : {
            success: false,
            storeId,
            message: 'Only the owner or manager can save every draft. Reply OK to save the latest one.',
          };
      logWaPath({ messageId, from, storeId, path: 'bulk_ok' });
      await sendWhatsAppMessage(prisma, phoneE164, result.message, storeId);
      await updateMessageLog(prisma, messageId, { classification: 'OK', processed: true, storeId });
      return;
    } catch (error) {
      logAppError('wa.bulk_ok', { messageId, ...serializeError(error) });
    }
  }

  // Owner/manager question, in a private chat or the store group. A photo or a filing stays on the ops path.
  if (text && !mediaId) {
    try {
      const chat = await tryWhatsAppAiChat(prisma, {
        phoneE164,
        storeId,
        text,
        groupId: input.groupId ?? null,
        hasMedia: false,
      });
      if (chat.handled) {
        const chatStoreId = chat.storeId || storeId;
        logWaPath({ messageId, from, storeId: chatStoreId, path: 'ai_chat' });
        await sendWhatsAppMessage(prisma, phoneE164, chat.answer, chatStoreId);
        await updateMessageLog(prisma, messageId, {
          classification: 'AI_CHAT',
          processed: true,
          storeId: chatStoreId,
          extractedData: { answer: chat.answer.slice(0, 2000), context: chat.context?.slice(0, 4500) ?? null },
        });
        return;
      }
    } catch (error) {
      logAppError('wa.ai_chat', { messageId, ...serializeError(error) });
    }
  }

  // Intent (code) → reason (one AI read, only if needed) → execute (always code).
  const intent = routeIntent({ text, hasMedia: Boolean(mediaId) });

  if (intent.layer === 'execute' && (intent.action === 'chatter' || intent.action === 'no_data')) {
    logWaPath({ messageId, from, storeId, path: intent.action });
    let reply = intent.reply;
    if (reply && text && isWhereSavedQuestion(text)) {
      const store = await prisma.storeConfig.findUnique({
        where: { storeId },
        select: { storeName: true, sheetId: true },
      });
      reply = whereSavedReply({
        storeName: store?.storeName,
        sheetConnected: isSheetConnected(store?.sheetId),
      });
    }
    if (reply) await sendWhatsAppMessage(prisma, phoneE164, reply, storeId);
    await updateMessageLog(prisma, messageId, { classification: intent.classification, processed: true, storeId });
    return;
  }

  if (intent.layer === 'execute' && intent.action === 'rules') {
    logWaPath({ messageId, from, storeId, path: 'rules', type: intent.type });
    await executeRuleExtraction(prisma, {
      messageId,
      phoneE164,
      storeId,
      type: intent.type,
      fields: intent.fields,
      confidence: intent.confidence,
    });
    return;
  }

  // Reasoning: photos, invoices (due dates), order lists, leftover numbers, equipment. Not reminders or alerts.
  const understander = createOpenAiUnderstander();
  let aiAllowed = true;
  if (understander) {
    const budget = await checkAiBudget(prisma, storeId);
    if (!budget.allowed) {
      aiAllowed = false;
      if (budget.notify) {
        await sendWhatsAppMessage(
          prisma,
          phoneE164,
          '⏳ This store has used today\'s smart-reading budget. Typed numbers like "cash 298 card 1355 gas 1440" still work. Photos work again tomorrow.',
          storeId
        );
        await prisma.messageLog
          .create({
            data: {
              messageId: `ai-limit:${storeId}:${messageId}`,
              phoneE164,
              storeId,
              messageType: 'system',
              classification: 'AI_LIMIT',
              processed: true,
            },
          })
          .catch((error: unknown) => logAppError('wa.ai_limit_log', serializeError(error)));
      }
      if (mediaId) {
        logWaPath({ messageId, from, storeId, path: 'ai_limit' });
        await updateMessageLog(prisma, messageId, { classification: 'AI_LIMIT', processed: true, storeId });
        return;
      }
    }
  }

  if (understander && aiAllowed) {
    logWaPath({ messageId, from, storeId, path: 'ai' });
    const outcome = await understandAndRespond(prisma, {
      messageId,
      phoneE164,
      storeId,
      text,
      mediaId,
      mediaType,
      understander,
      groupId: input.groupId ?? null,
    });
    if (outcome === 'handled') return;
  }

  // Number rules cannot see pixels. Never turn a photo into "Could not classify".
  if (mediaId) {
    logWaPath({ messageId, from, storeId, path: understander ? 'photo_unread' : 'ai_off' });
    await sendWhatsAppMessage(
      prisma,
      phoneE164,
      '📷 I got the photo, but picture reading is not on for this app yet. Type the totals like: cash 298 card 1355 gas 1440.',
      storeId
    );
    await updateMessageLog(prisma, messageId, {
      classification: understander ? 'AI_UNAVAILABLE' : 'AI_OFF',
      processed: true,
      storeId,
    });
    return;
  }

  logWaPath({ messageId, from, storeId, path: 'fallback_rules' });
  await executeRuleExtraction(prisma, { messageId, phoneE164, storeId, text });
}

async function executeRuleExtraction(
  prisma: PrismaClient,
  args: {
    messageId: string;
    phoneE164: string;
    storeId: string;
    text?: string;
    type?: ClassificationType;
    fields?: Record<string, unknown>;
    confidence?: number;
  }
): Promise<void> {
  const type = args.type ?? classifyMessage(args.text || 'image receipt').type;
  if (type === ClassificationType.UNKNOWN) {
    await sendWhatsAppMessage(
      prisma,
      args.phoneE164,
      '❓ Could not classify message. Try clearer text like "Sales cash 2100 card 5400" or a receipt photo with a caption. Reply HELP for examples.',
      args.storeId
    );
    await updateMessageLog(prisma, args.messageId, {
      classification: ClassificationType.UNKNOWN,
      processed: true,
      storeId: args.storeId,
    });
    return;
  }

  let fields = args.fields ?? extractDataFromText(type, args.text || 'image').fields;
  const confidence = args.confidence ?? 0.6;
  if (args.text) {
    const left = unusedNumbers(type, args.text, fields);
    if (left.length > 0) {
      await sendWhatsAppMessage(
        prisma,
        args.phoneE164,
        `😕 I can't read all of that right now (I would have left out: ${left.join(', ')}). Please send it again in a minute, or send one store at a time like: cash 298 card 1355.`,
        args.storeId
      );
      await updateMessageLog(prisma, args.messageId, {
        classification: 'RULES_INCOMPLETE',
        processed: true,
        storeId: args.storeId,
      });
      return;
    }
  }

  // Rules invoices used to be flat {vendor,amount} — normalize so FIX/OK/Sheets match the AI path.
  if (type === ClassificationType.INVOICE_EXPENSE && fields._kind !== 'invoice' && fields._kind !== 'invoice_payment') {
    const total = typeof fields.amount === 'number' ? fields.amount : Number(fields.amount) || 0;
    const vendorName = typeof fields.vendor === 'string' ? fields.vendor : 'Unknown';
    const paid = fields.paid === 'Y' || fields.paid === true;
    const invoice: Invoice = {
      vendorName,
      invoiceNumber: null,
      invoiceDate: null,
      lineItems: [],
      total,
      paymentStatus: paid ? 'paid_other' : 'unknown',
      ...(paid ? { payments: [{ amount: total, method: 'other' as const }] } : {}),
    };
    fields = invoicePayload(invoice, []);
  }

  const actionId = await createPendingAction(
    prisma,
    args.phoneE164,
    args.storeId,
    type,
    fields,
    confidence,
    args.messageId
  );
  const summary = formatExtractionSummary(type, fields);
  await sendWhatsAppMessage(prisma, args.phoneE164, `${summary}\n\nRef: ${actionId.slice(0, 8)}`, args.storeId);
  await updateMessageLog(prisma, args.messageId, {
    classification: type,
    extractedData: fields,
    processed: true,
    storeId: args.storeId,
  });
}
