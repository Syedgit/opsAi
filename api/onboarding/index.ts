import type { VercelRequest, VercelResponse } from '@vercel/node';
import { z } from 'zod';
import { connectOwner, ConnectError } from '../../lib/whatsappConnect';
import { PrismaClient } from '@prisma/client';
import { getAuthUser } from '../../lib/apiAuth';
import { getGroupSetupMode } from '../../lib/whatsappGroupConfig';
import { completeOwnerStoreOnboarding } from '../../lib/storeOwnerOnboarding';
import { syncStripeSubscriptionQuantity } from '../../lib/billing/stripeActions';
import { logAppError, loggedHandler, serializeError } from '../../lib/requestLog';

const prisma = new PrismaClient();

/**
 * GET /api/onboarding/status
 * POST /api/onboarding/complete-store
 */
async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  const path = req.url?.split('?')[0] || '';

  if (path.endsWith('/whatsapp') && req.method === 'POST') {
    res.setHeader('Cache-Control', 'private, no-store');
    const actor = getAuthUser(req);
    if (!actor) { res.status(401).json({ error: 'Sign in again.' }); return; }
    const request = z.object({
      storeId: z.string().regex(/^S[0-9]{3,10}$/),
      action: z.enum(['status', 'start', 'finish']),
      phone: z.string().max(32).optional(),
      code: z.string().max(100).optional(),
    }).strict().safeParse(req.body);
    if (!request.success || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      res.status(400).json({ error: 'Check the connection details.' });
      return;
    }
    const { storeId, action, phone, code } = request.data;
    try {
      res.json(await connectOwner(prisma, actor.userId, storeId, action, phone, code));
    } catch (error) {
      if (error instanceof ConnectError) res.status(error.status).json({ error: error.message });
      else res.status(409).json({ error: 'Could not verify this connection. Refresh and try again.' });
    }
    return;
  }

  if (path.endsWith('/status') && req.method === 'GET') {
    const authUser = getAuthUser(req);
    if (!authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      const membership = await prisma.userStore.findFirst({
        where: { userId: authUser.userId },
        select: { storeId: true, role: true },
      });
      res.json({
        success: true,
        needsOnboarding: !membership,
        storeId: membership?.storeId ?? null,
        role: membership?.role ?? null,
        groupSetupMode: getGroupSetupMode(),
        opsWhatsAppDisplayNumber: process.env.OPS_WHATSAPP_DISPLAY_NUMBER?.trim() || null,
      });
    } catch (e: unknown) {
      res.status(500).json({
        error: 'Failed to load onboarding status',
        details: e instanceof Error ? e.message : 'Unknown error',
      });
    }
    return;
  }

  if (path.endsWith('/complete-store') && req.method === 'POST') {
    const authUser = getAuthUser(req);
    if (!authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      const body = req.body as {
        storeName?: string;
        ownerPhoneE164?: string;
        whatsappGroupSubject?: string;
        groupDescription?: string;
        timezone?: string;
        joinApprovalMode?: 'auto_approve' | 'approval_required';
      };

      const result = await completeOwnerStoreOnboarding(prisma, {
        userId: authUser.userId,
        storeName: typeof body.storeName === 'string' ? body.storeName : '',
        ownerPhoneE164: typeof body.ownerPhoneE164 === 'string' ? body.ownerPhoneE164 : '',
        whatsappGroupSubject: typeof body.whatsappGroupSubject === 'string' ? body.whatsappGroupSubject : undefined,
        groupDescription: typeof body.groupDescription === 'string' ? body.groupDescription : undefined,
        timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
        joinApprovalMode: body.joinApprovalMode,
      });

      if (!result.ok) {
        res.status(result.status).json({
          error: result.error,
          ...(result.details !== undefined ? { details: result.details } : {}),
        });
        return;
      }

      void syncStripeSubscriptionQuantity(prisma, authUser.userId);

      const message =
        result.provision.status === 'started'
          ? 'Your store is ready. WhatsApp group creation started — open the dashboard for the invite link when Meta finishes.'
          : result.provision.status === 'skipped'
            ? `Store created. ${result.provision.reason}`
            : 'Your store is ready. WhatsApp group request failed — you can retry from store settings when auto-provision is enabled.';

      res.status(201).json({
        success: true,
        message,
        storeId: result.storeId,
        provision: result.provision,
        groupSetupMode: getGroupSetupMode(),
        opsWhatsAppDisplayNumber: process.env.OPS_WHATSAPP_DISPLAY_NUMBER?.trim() || null,
      });
    } catch (e: unknown) {
      logAppError('onboarding', serializeError(e));
      res.status(500).json({
        error: 'Onboarding failed',
        details: e instanceof Error ? e.message : 'Unknown error',
      });
    }
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}

export default loggedHandler('onboarding', handler);
