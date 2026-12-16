import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { describeBilling } from './billing/plans';
import { loadStoreTeam } from './tasks/people';
import { pairWhatsAppDashboardLogins } from './whatsappLogin';
import { whatsappLoginDeepLink } from './whatsappPhoneAuth';
import { normalizeOwnerPhoneE164 } from './storeOwnerOnboarding';

const lifetime = 5 * 60 * 1000;
const codePattern = /^[a-z0-9]{8}\.[a-f0-9]{32}\.[a-f0-9]{32}$/;
const receipt = (code: string) => 'wa-connect:' + createHash('sha256').update(code).digest('hex');
export class ConnectError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function linkingReady() {
  return Boolean(process.env.WHATSAPP_APP_SECRET?.trim() &&
    process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() && whatsappLoginDeepLink());
}

function signature(nonce: string, phone: string, userId: string, storeId: string) {
  const secret = process.env.WHATSAPP_APP_SECRET?.trim();
  if (!secret || !linkingReady()) {
    throw new ConnectError(503, 'WhatsApp linking is unavailable. You can keep using OpsAI.');
  }
  return createHmac('sha256', secret)
    .update(JSON.stringify(['opsai-connect-v1', nonce, phone, userId, storeId]))
    .digest('hex')
    .slice(0, 32);
}

export function issueLink(phone: string, userId: string, storeId: string) {
  const expiresAt = Date.now() + lifetime;
  const nonce = expiresAt.toString(36).padStart(8, '0') + '.' + randomBytes(16).toString('hex');
  const code = nonce + '.' + signature(nonce, phone, userId, storeId);
  return { code, expiresAt, href: whatsappLoginDeepLink('Connect ' + code) };
}

function validTime(code: string) {
  const remaining = parseInt(code.slice(0, 8), 36) - Date.now();
  return remaining > 0 && remaining <= lifetime;
}

// Called only after the raw Meta signature has been verified. A message is proof
// of sender control, never authorization to choose a business or create a user.
export async function recordConnectionMessage(
  db: PrismaClient,
  text: string,
  phone: string,
  groupId: string | null,
  phoneNumberId: string | null
): Promise<boolean> {
  const match = /^connect\s+(\S+)$/i.exec(text.trim());
  if (!match || !codePattern.test(match[1])) return false;
  const code = match[1];
  if (
    groupId ||
    !process.env.WHATSAPP_APP_SECRET?.trim() ||
    !phoneNumberId ||
    phoneNumberId !== process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ||
    !validTime(code)
  )
    return true;
  // Include the sender in the receipt so a forwarded link cannot block the intended sender.
  await db.messageLog.createMany({
    data: [
      {
        messageId: receipt(code + phone),
        phoneE164: phone,
        messageType: 'text',
        classification: 'WA_CONNECT',
        processed: false,
      },
    ],
    skipDuplicates: true,
  });
  return true;
}

type Db = Prisma.TransactionClient;
async function owner(db: Db, userId: string, storeId: string) {
  const member = await db.userStore.findFirst({
    // Legacy databases store roles as varchar. Comparing to Prisma's UserRole in SQL raises 42883.
    where: { userId, storeId },
    select: {
      role: true,
      user: { select: { name: true, isActive: true, planStatus: true, trialEndsAt: true, createdAt: true } },
      store: { select: { active: true } },
    },
  });
  if (member?.role !== 'OWNER' || !member.store.active || !member.user.isActive || !describeBilling(member.user).access) {
    throw new ConnectError(403, 'An active owner account is required.');
  }
  return member.user;
}

export async function connectOwner(
  db: PrismaClient,
  userId: string,
  storeId: string,
  action: 'status' | 'start' | 'finish',
  input = '',
  code = ''
) {
  await owner(db, userId, storeId);
  if (action === 'status') {
    const team = await loadStoreTeam(db, storeId);
    const linked = pairWhatsAppDashboardLogins(team).find((m) => m.userId === userId);
    return linked ? { connected: true, ending: linked.phoneE164.slice(-4) } : { connected: false, linkingReady: linkingReady() };
  }
  const phone = normalizeOwnerPhoneE164(input);
  if (!phone) throw new ConnectError(400, 'Include the country code, for example +12025550142.');
  if (action === 'start') return issueLink(phone, userId, storeId);
  if (
    !codePattern.test(code) ||
    !validTime(code) ||
    !timingSafeEqual(
      Buffer.from(code.slice(-32)),
      Buffer.from(signature(code.slice(0, -33), phone, userId, storeId))
    )
  ) {
    throw new ConnectError(400, 'This link is no longer valid. Start again.');
  }
  const proof = {
    messageId: receipt(code + phone),
    phoneE164: phone,
    classification: 'WA_CONNECT',
    processed: false,
  };
  if (!(await db.messageLog.findFirst({ where: proof, select: { id: true } }))) return { connected: false };
  return db.$transaction(
    async (tx) => {
      const user = await owner(tx, userId, storeId);
      const claimed = await tx.messageLog.updateMany({ where: proof, data: { processed: true } });
      if (!claimed.count || !validTime(code))
        throw new ConnectError(409, 'Link expired or already used. Check your connection.');
      const existing = await tx.userDirectory.findUnique({ where: { phoneE164: phone } });
      const account = await tx.user.findFirst({
        where: { provider: 'whatsapp', providerId: phone, id: { not: userId } },
      });
      if (existing || account)
        throw new ConnectError(409, 'This number cannot be linked here. Check People and permissions.');
      const team = await loadStoreTeam(tx, storeId);
      const before = pairWhatsAppDashboardLogins(team);
      const person = { id: 'candidate', phoneE164: phone, name: user.name, role: 'OWNER' as const };
      const after = pairWhatsAppDashboardLogins({ ...team, whatsapp: [...team.whatsapp, person] });
      if (
        !after.some((t) => t.userId === userId && t.phoneE164 === phone) ||
        before.some((a) => !after.some((b) => a.phoneE164 === b.phoneE164 && a.userId === b.userId))
      ) {
        throw new ConnectError(
          409,
          'Cannot safely match this account. Review owner names under People and permissions.'
        );
      }
      await tx.userDirectory.create({
        data: { storeId, name: user.name, phoneE164: phone, role: 'OWNER', isActive: true },
      });
      return { connected: true, ending: phone.slice(-4) };
    },
    { isolationLevel: 'Serializable' }
  );
}
