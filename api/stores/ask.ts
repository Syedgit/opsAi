import type { VercelRequest, VercelResponse } from '@vercel/node';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { requireStoreAccess } from '../../lib/storeAccess';
import { isBooksChatAllowed, withBooksAlignedToPlan } from '../../lib/aiChatAccess';
import { planBoardPayload } from '../../lib/billing/plans';
import { AGENT_DISPLAY, readStoreAgentsConfig, syncAgentsBooksFromAiChat } from '../../lib/agents/crew';
import { answerAiChatQuestion } from '../../lib/aiChatAsk';
import { answerChatPhoto, isPhotoSaveReply, photoSaveDecision, webChatPhone } from '../../lib/understanding/chatPhoto';
import { answerChatClose, looksLikeTypedClose } from '../../lib/understanding/chatClose';
import { cancelLatestReport, confirmAllWaitingDrafts, confirmLatestReport, correctLatestReport, isBulkOk } from '../../lib/whatsappCommands';
import { parseLastAsk } from '../../lib/agents/lastAsk';
import { readStoredSetup } from '../../lib/tasks/storeSetup';
import { logApp, logAppError, loggedHandler, serializeError } from '../../lib/requestLog';
import { withStoreHeading } from '../../lib/storeHeading';

const prisma = new PrismaClient();

const TurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(2000),
  /** What the agent fetched for that reply; sent back so follow-ups build on the same data. */
  data: z.string().max(4500).optional(),
});

const LastAskSchema = z
  .object({
    toolId: z.string().min(1).max(64),
    slots: z
      .object({
        period: z.enum(['week', 'month', 'custom']).nullable().optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        vendor: z.string().trim().max(60).nullable().optional(),
        status: z.enum(['all', 'open', 'paid']).nullable().optional(),
      })
      .optional(),
  })
  .optional()
  .nullable();

const ImageSchema = z.object({
  base64: z.string().trim().min(40).max(3_000_000),
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
});

const BodySchema = z
  .object({
  storeId: z.string().min(1).max(20),
  question: z.string().trim().max(500).optional().default(''),
  image: ImageSchema.optional(),
  history: z.array(TurnSchema).max(12).optional(),
  /** Previous tool+slots so short follow-ups stay on topic. */
  lastAsk: LastAskSchema,
  /** supervisor = open main chat; books = direct Books shortcut */
  agentId: z.enum(['supervisor', 'books', 'close', 'finance', 'staff', 'followup']).optional(),
  })
  .refine((body) => body.question.length > 0 || Boolean(body.image), { message: 'Send a question or a photo' });

/**
 * Supervisor / Books ask (enrolled stores only).
 * Entry Supervisor → tool loader → exit AI. Same answerer as WhatsApp 1:1.
 */
async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const parsed = BodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send storeId and a short question' });
    return;
  }
  const storeId = parsed.data.storeId.toUpperCase();
  const question = parsed.data.question;
  const history = parsed.data.history || [];
  const agentFilter = parsed.data.agentId || 'supervisor';
  const access = await requireStoreAccess(req, res, prisma, storeId, false);
  if (!access) return;
  if (access.role !== 'OWNER' && access.role !== 'MANAGER') {
    res.status(403).json({ error: 'Crew chat is for owners and managers only' });
    return;
  }

  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { storeName: true, profileJson: true, setupJson: true, timezone: true },
  });
  if (!store) {
    res.status(404).json({ error: 'Store not found' });
    return;
  }
  const billingUser = await prisma.user.findUnique({
    where: { id: access.user.userId },
    select: { plan: true },
  });
  const planFeatures = planBoardPayload(billingUser?.plan).features;
  const planIncludesBooks = planFeatures.booksLookups;
  let profileJson: unknown = store.profileJson;
  const aligned = withBooksAlignedToPlan(profileJson, planIncludesBooks);
  if (aligned) {
    profileJson = syncAgentsBooksFromAiChat(aligned);
    await prisma.storeConfig.update({
      where: { storeId },
      data: { profileJson: profileJson as object },
    });
  }
  // Chat agent is on every plan; books look-ups are Pro+ (or opted out).
  const booksEnrolled = isBooksChatAllowed(profileJson, planIncludesBooks);
  const headed = (text: string) => withStoreHeading(store.storeName, text);

  try {
    logApp('ask.data', {
      storeId,
      role: access.role,
      qLen: question.length,
      history: history.length,
      channel: 'web',
      agentFilter,
      booksEnrolled,
    });
    if (!parsed.data.image && isBulkOk(question)) {
      const allowed = access.role === 'OWNER' || access.role === 'MANAGER';
      const result = allowed
        ? await confirmAllWaitingDrafts(prisma, webChatPhone(access.user.userId), storeId)
        : { message: 'Only the owner or manager can save every draft. Reply OK to save the latest one.' };
      res.status(200).json({
        success: true,
        enrolled: booksEnrolled,
        answer: headed(result.message),
        agentId: 'supervisor',
        agent: AGENT_DISPLAY.supervisor,
        toolId: 'confirm_all',
        lastAsk: null,
        context: null,
      });
      return;
    }
    const lastReply = [...history].reverse().find((turn) => turn.role === 'assistant')?.text || '';
    const decision = !parsed.data.image && isPhotoSaveReply(lastReply) ? photoSaveDecision(question) : null;
    if (decision) {
      const phone = webChatPhone(access.user.userId);
      const result =
        decision === 'confirm'
          ? await confirmLatestReport(prisma, phone, null, storeId)
          : decision === 'cancel'
            ? await cancelLatestReport(prisma, phone, storeId)
            : await correctLatestReport(prisma, phone, question.trim().split(/\s+/).slice(1), storeId);
      res.status(200).json({
        success: true,
        enrolled: booksEnrolled,
        answer: headed(result.message),
        agentId: 'supervisor',
        agent: AGENT_DISPLAY.supervisor,
        toolId: decision === 'confirm' ? 'confirm_photo' : decision === 'cancel' ? 'cancel_photo' : 'fix_photo',
        lastAsk: null,
        context: isPhotoSaveReply(result.message) ? JSON.stringify({ needs_confirmation: true }) : null,
      });
      return;
    }
    if (!parsed.data.image && looksLikeTypedClose(question)) {
      const filed = await answerChatClose(prisma, {
        userId: access.user.userId,
        storeId,
        text: question,
      });
      if (filed.handled) {
        res.status(200).json({
          success: true,
          enrolled: booksEnrolled,
          answer: headed(filed.answer),
          agentId: 'supervisor',
          agent: AGENT_DISPLAY.supervisor,
          toolId: filed.needsConfirmation ? 'close_pending' : 'close_unread',
          lastAsk: null,
          context: filed.needsConfirmation ? JSON.stringify({ needs_confirmation: true }) : null,
        });
        return;
      }
    }
    if (parsed.data.image) {
      const read = await answerChatPhoto(prisma, {
        userId: access.user.userId,
        storeId,
        image: { base64: parsed.data.image.base64, mimeType: parsed.data.image.mime },
        caption: question,
      });
      res.status(200).json({
        success: true,
        enrolled: booksEnrolled,
        answer: headed(read.answer),
        agentId: 'supervisor',
        agent: AGENT_DISPLAY.supervisor,
        toolId: read.needsConfirmation ? 'photo_pending' : 'record_product_label',
        lastAsk: null,
        context: read.needsConfirmation ? JSON.stringify({ needs_confirmation: true }) : null,
      });
      return;
    }
    const { pack, enabled, leadName } = readStoreAgentsConfig(profileJson, readStoredSetup(store.setupJson)?.storeType ?? null);
    const selected = agentFilter === 'supervisor' || enabled[agentFilter] ? agentFilter : 'supervisor';
    const result = await answerAiChatQuestion(prisma, storeId, store.storeName, question, {
      history,
      // The selected specialist owns the thread, not a separate set of permissions.
      // Keep fallback routing consistent with the main web agent loop.
      agentFilter: 'supervisor',
      webAgent: { id: selected, pack, leadName },
      booksEnrolled,
      pack,
      channel: 'web',
      lastAsk: parseLastAsk(parsed.data.lastAsk),
      actor: { userId: access.user.userId, role: access.role, via: 'web' },
    });
    // Soft-fail: always return a usable reply on web — never a dead-end 400 for routing.
    const answer = headed(
      result.answer ||
        (booksEnrolled
          ? 'What do you want to know — standing/DMR, open invoices, who was paid last, or invoice counts?'
          : 'I can help with today’s ops. Books look-ups (sales, invoices) need Pro or Premium.')
    );
    if (result.skipped && !result.answer) {
      logApp('ask.soft_clarify', { storeId, agentFilter, toolId: result.toolId || null });
    }
    const agentId = result.agentId;
    res.status(200).json({
      success: true,
      enrolled: booksEnrolled,
      answer,
      agentId,
      agent: result.agent || AGENT_DISPLAY[agentId] || 'Books',
      toolId: result.toolId || (result.skipped ? 'clarify' : null),
      lastAsk: result.lastAsk ?? null,
      context: result.context || null,
    });
  } catch (error) {
    logAppError('ask.data', serializeError(error));
    res.status(500).json({ error: 'Could not answer that right now' });
  }
}

export default loggedHandler('stores.ask', handler);
