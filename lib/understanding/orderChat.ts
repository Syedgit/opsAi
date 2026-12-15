import type { PrismaClient } from '@prisma/client';
import { getLatestPendingBatch } from '../pendingActionService';
import { applyFixToPayload, describeEntryPayload } from './plan';
import { explicitStoreName, matchStore, type Check } from './checks';
import type { StoreProfile } from './profile';
import { loadStoreProfiles } from './storeProfiles';

/**
 * A short WhatsApp reply that corrects the store or vendor on the latest order,
 * instead of being treated as chatter. A fresh item list still goes through the
 * normal read; "save it to Rockaway" on that list is handled in resolveStore.
 */

export interface OrderChatFix {
  storeName?: string;
  vendorName?: string;
  /** One word that might be a store or a vendor. Ignored when nothing is waiting. */
  bare?: boolean;
  /** They pasted the confirmation back, so this must not become a second order. */
  quoted: boolean;
}

function cleanName(raw: string): string {
  return raw
    .replace(/\([^)]*\)\s*$/g, '')
    .replace(/[?.!,]+$/g, '')
    .replace(/\b(please|thanks|thank you)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitStoreVendor(fragment: string): { store?: string; vendor?: string } {
  const vendor = fragment.match(/^(.*?)(?:\s*(?:,|and)\s*|\s+)(?:the\s+)?vendor(?:\s+name)?(?:\s+is|:)?\s+(.+)$/i);
  if (!vendor) {
    const store = cleanName(fragment);
    return store ? { store } : {};
  }
  const store = cleanName(vendor[1] || '');
  const name = cleanName(vendor[2] || '');
  return { ...(store ? { store } : {}), ...(name ? { vendor: name } : {}) };
}

const DIRECTED =
  /\b(?:save|put|file|move)\s+(?:it|this|that|the order|order)\s+(?:under|to|on)\s+([^\n]+)/i;

function directedFragment(text: string): string | null {
  return text.match(DIRECTED)?.[1] ?? null;
}

export { explicitStoreName };

function looksLikeItemList(text: string): boolean {
  const hits = text.match(/\b\d+\s*(?:case|cases|pack|packs|box|boxes|carton|cartons)\b/gi);
  return (hits?.length ?? 0) >= 2;
}

/**
 * Plain corrections: "save it to Rockaway", "store Rockaway", "vendor ABC",
 * or both. A new item list returns null so it is filed, not treated as a fix.
 */
export function parseOrderChat(text: string): OrderChatFix | null {
  const raw = text.trim();
  if (!raw || raw.length > 2000) return null;
  const quoted = /please confirm this list/i.test(raw);
  const stripped = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^reply\s+ok\b/i.test(line))
    .join('\n')
    .trim();
  if (!stripped) return null;

  const lines = stripped.split('\n').map((line) => line.trim()).filter(Boolean);
  const last = lines[lines.length - 1] || '';
  const lastVendor = last.match(/^(?:please\s+)?(?:the\s+)?vendor(?:\s+name)?(?:\s+is|:)?\s+(.+)$/i);
  const lastStore = last.match(/^(?:please\s+)?(?:store|for store|business)\s+(.+)$/i);
  const fragment = directedFragment(stripped);
  const fromDirected = fragment ? splitStoreVendor(fragment) : {};

  if (looksLikeItemList(stripped) && !quoted) return null;

  if (fragment || (quoted && (lastVendor || lastStore))) {
    const vendor = lastVendor ? cleanName(lastVendor[1]) : fromDirected.vendor;
    const store = fromDirected.store || (lastStore ? cleanName(lastStore[1]) : undefined);
    if (store || vendor) {
      return { storeName: store, vendorName: vendor, quoted };
    }
  }

  if (quoted) return null;
  if (stripped.length > 120) return null;

  const vendorFirst = stripped.match(
    /^(?:please\s+)?(?:the\s+)?vendor(?:\s+name)?(?:\s+is|:)?\s+(.+?)\s+(?:and\s+)?(?:store|save it to|for)\s+(.+)$/i
  );
  if (vendorFirst) {
    const vendorName = cleanName(vendorFirst[1]);
    const storeName = cleanName(vendorFirst[2]);
    if (vendorName && storeName) return { vendorName, storeName, quoted: false };
  }

  const vendorOnly = stripped.match(/^(?:please\s+)?(?:the\s+)?vendor(?:\s+name)?(?:\s+is|:)?\s+(.+)$/i);
  if (vendorOnly) {
    const vendorName = cleanName(vendorOnly[1]);
    if (vendorName) return { vendorName, quoted: false };
  }

  const storeOnly = stripped.match(/^(?:please\s+)?(?:store|for store|business)\s+(.+)$/i);
  if (storeOnly) {
    const parsed = splitStoreVendor(storeOnly[1]);
    if (parsed.store || parsed.vendor) {
      return { storeName: parsed.store, vendorName: parsed.vendor, quoted: false };
    }
  }

  if (
    lines.length === 1 &&
    /^[A-Za-z][A-Za-z0-9 .'-]{1,40}$/.test(stripped) &&
    !/^(ok|okay|thanks|thank you|hi|hello|hey|yes|no|cancel|fix|help)$/i.test(stripped)
  ) {
    return { storeName: stripped, bare: true, quoted: false };
  }
  return null;
}

type OrderRow = {
  actionId: string;
  storeId: string;
  type: string;
  status: string;
  payloadJson: unknown;
};

function isOrder(row: { type: string; payloadJson: unknown }): boolean {
  const payload = row.payloadJson as Record<string, unknown> | null;
  return row.type === 'ORDER_REQUEST' || payload?._kind === 'order';
}

function vendorMissing(payload: Record<string, unknown>): boolean {
  const name = typeof payload.vendor === 'string' ? payload.vendor.trim().toLowerCase() : '';
  if (!name || name === 'unknown') return true;
  const checks = Array.isArray(payload.checks) ? (payload.checks as Check[]) : [];
  return checks.some((check) => check.id === 'vendor_unmatched');
}

function retarget(
  payload: Record<string, unknown>,
  dest: StoreProfile,
  vendorName?: string
): { ok: true; payload: Record<string, unknown> } | { ok: false; message: string } {
  const catalog = dest.vendors ?? [];
  const current = typeof payload.vendor === 'string' ? payload.vendor.trim() : '';
  const nextVendor = vendorName?.trim() || (current && current.toLowerCase() !== 'unknown' ? current : '');
  let next: Record<string, unknown> = { ...payload, vendors_catalog: catalog };
  if (nextVendor) {
    const fixed = applyFixToPayload(next, 'vendor', nextVendor);
    if (!fixed.ok) return fixed;
    next = fixed.payload;
  }
  const checks = (Array.isArray(next.checks) ? (next.checks as Check[]) : []).filter(
    (check) => !String(check.id).startsWith('store_')
  );
  const order =
    next.order && typeof next.order === 'object'
      ? { ...(next.order as Record<string, unknown>), storeHint: dest.storeName }
      : next.order;
  return { ok: true, payload: { ...next, checks, order } };
}

function noOrderMessage(profiles: StoreProfile[]): string {
  const example = profiles.find((p) => p.storeName)?.storeName || 'Rockaway';
  return `I don't have a recent order from you to change. Send the list, then say the store (save it to ${example}) or the vendor (vendor ABC).`;
}

export async function tryOrderChatCorrection(
  prisma: PrismaClient,
  phoneE164: string,
  homeStoreId: string,
  text: string
): Promise<{ message: string; storeId: string } | null> {
  const fix = parseOrderChat(text);
  if (!fix) return null;

  const member = await prisma.userDirectory.findUnique({
    where: { phoneE164 },
    select: { role: true, isActive: true },
  });
  if (!member?.isActive) return null;
  const canAll = member.role === 'OWNER' || member.role === 'MANAGER';
  const profiles = await loadStoreProfiles(prisma, homeStoreId, { includeOwnerSiblings: canAll });

  const pending = await getLatestPendingBatch(prisma, phoneE164);
  let row: OrderRow | null =
    [...pending].reverse().find((item) => isOrder(item)) ?? null;
  if (!row) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    row = await prisma.pendingActions.findFirst({
      where: {
        phoneE164,
        status: 'CONFIRMED',
        type: 'ORDER_REQUEST',
        createdAt: { gte: since },
      },
      orderBy: { createdAt: 'desc' },
    });
  }
  if (!row || !isOrder(row)) {
    if (fix.bare) return null;
    return { message: noOrderMessage(profiles), storeId: homeStoreId };
  }

  const payload = { ...((row.payloadJson ?? {}) as Record<string, unknown>) };
  let storeName = fix.storeName;
  let vendorName = fix.vendorName;
  if (fix.bare && storeName) {
    const asStore = matchStore(storeName, profiles);
    if (asStore.profile && !asStore.ambiguous) {
      storeName = asStore.profile.storeName;
    } else if (vendorMissing(payload)) {
      vendorName = storeName;
      storeName = undefined;
    } else {
      return null;
    }
  }

  const current = profiles.find((p) => p.storeId === row.storeId) ?? profiles[0];
  let dest = current;
  if (storeName) {
    const matched = matchStore(storeName, profiles);
    if (!matched.profile || matched.ambiguous) {
      const names = profiles.map((p) => p.storeName).join(', ');
      const why = matched.ambiguous
        ? `"${storeName}" could be more than one store.`
        : `I don't have a store called "${storeName}".`;
      return { message: `${why} Yours: ${names}.`, storeId: row.storeId };
    }
    dest = matched.profile;
  }

  const updated = retarget(payload, dest, vendorName);
  if (!updated.ok) return { message: updated.message, storeId: row.storeId };

  await prisma.pendingActions.update({
    where: { actionId: row.actionId },
    data: { storeId: dest.storeId, payloadJson: updated.payload as object },
  });

  const changed: string[] = [];
  if (storeName) changed.push(`store to ${dest.storeName}`);
  if (vendorName) changed.push(`vendor to ${String(updated.payload.vendor ?? vendorName)}`);
  const summary = describeEntryPayload(updated.payload, dest.storeName) ?? [];
  const saved = row.status === 'CONFIRMED';
  const head = saved
    ? `Updated the saved order (${changed.join(' and ')}). It is under Sales → Orders.`
    : `Updated ${changed.join(' and ')}.`;
  const foot = saved
    ? 'Say the store or the vendor again if something is still wrong.'
    : 'Reply OK to save. You can still say the store or the vendor.';
  return {
    message: [head, '', ...summary, '', foot].filter((line) => line !== undefined).join('\n'),
    storeId: dest.storeId,
  };
}
