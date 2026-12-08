/**
 * Changes to the store's records and team made by asking the chat agent. Every change goes through
 * the code the app already uses (applyAdminEntryEdit = WhatsApp FIX, lib/tasks/people), never raw
 * writes. Changes that move money or access are planned first and only applied after the owner
 * says yes to the preview (see confirmGate in agentTools).
 */

import { createHash } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { applyAdminEntryEdit, type EntryPatch } from '../entryEdit';
import { businessDayOfRow } from '../storeReport';
import { logAppError, serializeError } from '../requestLog';
import { normalizeOwnerPhoneE164 } from '../storeOwnerOnboarding';
import { addWhatsAppPerson, loadStoreTeam, removeWhatsAppPerson, updateWhatsAppPerson, type TeamActor } from '../tasks/people';
import { addDaysLocal, localDateString, localToUtc } from '../tasks/time';
import { reportFromClosePayload } from '../understanding/depositDue';
import { invoiceFromPayload, paidOf, paymentDueOn, remainingOf, settleInvoice } from '../understanding/invoiceBalance';
import { pickDaySalesRows } from '../understanding/salesPick';
import { sendWelcomeTemplate } from '../whatsappMessaging';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

type Store = { storeId: string; storeName: string; timeZone: string };
export type ChatActor = TeamActor & { via: 'web' | 'whatsapp' };

/** A change ready to apply: `key` identifies exactly what will be written, `preview` is what the owner sees. */
export type PlannedChange =
  | { error: string; options?: unknown }
  | { key: string; preview: Record<string, unknown>; apply: () => Promise<Record<string, unknown>> };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function payloadOf(json: unknown): Record<string, unknown> {
  return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Short stable id for one exact change; the owner's "yes" must match it. */
export function changeIdOf(tool: string, key: string): string {
  return createHash('sha1').update(`${tool}|${key}`).digest('hex').slice(0, 10);
}

/** The owner-facing fields of an entry, so a preview can show before → after. */
export function entrySummary(payload: Record<string, unknown>): Record<string, string | number | null> {
  const kind = payload._kind;
  if (kind === 'invoice' || kind === 'invoice_payment') {
    const inv = invoiceFromPayload(payload);
    if (!inv) return { kind: 'bill' };
    return {
      kind: 'bill',
      vendor: inv.vendorName || null,
      invoiceNumber: inv.invoiceNumber ?? null,
      invoiceDate: inv.invoiceDate ?? null,
      total: round2(inv.total),
      paid: paidOf(inv),
      paidHow: [...new Set((inv.payments ?? []).map((p) => p.method))].join('+') || null,
      open: remainingOf(inv),
      dueDate: paymentDueOn(inv),
    };
  }
  if (kind === 'daily_close') {
    const r = reportFromClosePayload(payload);
    return {
      kind: 'close',
      date: r?.reportDate ?? null,
      cash: r?.cashSales ?? null,
      card: r?.cardSales ?? null,
      insideTotal: r?.storeSalesTotal ?? null,
      dayTotal: r?.reportedDayTotal ?? null,
      gas: r?.fuelSales ?? null,
      gallons: r?.fuelGallons ?? null,
      deposit: r?.reportedDeposit ?? null,
    };
  }
  if (kind === 'deposit_receipt') {
    const receipt = payloadOf(payload.receipt);
    return { kind: 'deposit slip', date: text(receipt.depositDate), amount: typeof receipt.totalDeposit === 'number' ? receipt.totalDeposit : null };
  }
  return { kind: typeof kind === 'string' ? kind : 'entry' };
}

function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k === 'kind') continue;
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) out[k] = { from: before[k] ?? null, to: after[k] ?? null };
  }
  return out;
}

/** Same number written two ways ("812.4", "$812.40") is the same change. */
function canonicalValue(value: string): string {
  const n = Number(value.replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && /\d/.test(value) && !/[/-]/.test(value) ? String(round2(n)) : value.toLowerCase();
}

async function closeOnDay(prisma: PrismaClient, store: Store, day: string) {
  const rows = await prisma.pendingActions.findMany({
    where: {
      storeId: store.storeId,
      status: 'CONFIRMED',
      type: 'STORE_SALES',
      createdAt: { gte: localToUtc(addDaysLocal(day, -3), 0, store.timeZone), lt: localToUtc(addDaysLocal(day, 3), 0, store.timeZone) },
    },
    select: { actionId: true, type: true, createdAt: true, payloadJson: true },
  });
  return pickDaySalesRows(rows.filter((r) => businessDayOfRow(r, store.timeZone) === day));
}

/**
 * Correct a confirmed entry with the same fields as WhatsApp FIX. Find it by entry_id (from
 * query_records) or, for a day's close, by close_date.
 */
export async function planFixEntry(prisma: PrismaClient, store: Store, args: Record<string, unknown>): Promise<PlannedChange> {
  const changes: EntryPatch[] = (Array.isArray(args.changes) ? args.changes : [])
    .map((c) => ({ field: text(payloadOf(c).field)?.toLowerCase() ?? '', value: String(payloadOf(c).value ?? '').trim() }))
    .filter((c) => c.field);
  const paidBy = ['cash', 'check', 'other'].includes(String(args.paid_by)) ? (args.paid_by as 'cash' | 'check' | 'other') : null;
  if (!changes.length) return { error: 'Say what to change, e.g. changes=[{field:"paid", value:"812.40"}].' };

  let entryId = text(args.entry_id);
  const closeDate = text(args.close_date);
  if (!entryId && closeDate) {
    if (!ISO.test(closeDate)) return { error: 'close_date must be YYYY-MM-DD' };
    const closes = await closeOnDay(prisma, store, closeDate);
    if (!closes.length) return { error: `No confirmed close on ${closeDate}.` };
    if (closes.length > 1) {
      return {
        error: `${closes.length} closes count for ${closeDate}; ask which one.`,
        options: closes.map((c) => ({ entry_id: c.actionId, ...entrySummary(payloadOf(c.payloadJson)) })),
      };
    }
    entryId = closes[0].actionId;
  }
  if (!entryId) return { error: 'Need entry_id (from query_records) or close_date.' };

  const row = await prisma.pendingActions.findFirst({ where: { actionId: entryId, storeId: store.storeId } });
  if (!row) return { error: 'No entry with that id in this store.' };
  if (row.status !== 'CONFIRMED') return { error: 'Only confirmed entries can be corrected from chat; pending ones are fixed with FIX on WhatsApp.' };

  const payload = payloadOf(row.payloadJson);
  if ((payload._kind === 'invoice' && !invoiceFromPayload(payload)) || (payload._kind === 'daily_close' && !payload.report)) {
    return { error: 'This is an older entry in a format chat cannot edit; change it on the Data page.' };
  }
  const edited = applyAdminEntryEdit(payload, changes);
  if (!edited.ok) return { error: edited.message };
  let next = edited.payload;
  if (paidBy && (next._kind === 'invoice' || next._kind === 'invoice_payment') && changes.some((c) => c.field === 'paid')) {
    const inv = payloadOf(next.invoice) as unknown as Parameters<typeof settleInvoice>[0];
    next = { ...next, invoice: settleInvoice({ ...inv, payments: (inv.payments ?? []).map((p) => ({ ...p, method: paidBy })) }) };
  }

  const before = entrySummary(payload);
  const after = entrySummary(next);
  const changed = diff(before, after);
  if (!Object.keys(changed).length) return { error: 'That would not change anything on this entry.' };

  const key = JSON.stringify([entryId, changes.map((c) => [c.field, canonicalValue(c.value)]).sort(), paidBy]);
  return {
    key,
    preview: { entry: { entry_id: entryId, ...before }, changes: changed },
    apply: async () => {
      await prisma.pendingActions.update({ where: { actionId: entryId as string }, data: { payloadJson: next as object } });
      return { saved: true, entry_id: entryId, now: after, changed };
    },
  };
}

function maskPhone(phone: string): string {
  return phone.length > 4 ? `•••${phone.slice(-4)}` : phone;
}

/** WhatsApp people (name, role, last four digits) so the agent can pick the right one. */
export async function listPeople(prisma: PrismaClient, store: Store) {
  const team = await loadStoreTeam(prisma, store.storeId);
  return {
    count: team.whatsapp.length,
    people: team.whatsapp.map((p) => ({ id: p.id, name: p.name, role: p.role, phone: maskPhone(p.phoneE164) })),
  };
}

const ROLES = ['OWNER', 'MANAGER', 'STAFF'];

function roleArg(value: unknown): string | null {
  const r = String(value ?? '').toUpperCase();
  return ROLES.includes(r) ? r : null;
}

export async function planSavePerson(
  prisma: PrismaClient,
  store: Store,
  actor: ChatActor | null,
  args: Record<string, unknown>
): Promise<PlannedChange> {
  if (!actor) return { error: 'Team changes need a signed-in owner or manager.' };
  const id = text(args.id);
  const name = text(args.name);
  const role = args.role == null ? null : roleArg(args.role);
  if (args.role != null && !role) return { error: 'role must be OWNER, MANAGER or STAFF' };
  const rawPhone = text(args.phone);
  const phone = rawPhone ? normalizeOwnerPhoneE164(rawPhone) : null;
  if (rawPhone && !phone) return { error: `"${rawPhone}" is not a phone number I can use. Include the area code.` };

  if (!id) {
    if (!phone) return { error: 'A new person needs a phone number.' };
    const newRole = role ?? 'STAFF';
    return {
      key: JSON.stringify(['add', phone, name, newRole]),
      preview: { add: { name: name ?? null, phone: maskPhone(phone), role: newRole } },
      apply: async () => {
        const result = await addWhatsAppPerson(prisma, store.storeId, actor, { name: name ?? undefined, phoneE164: phone, role: newRole });
        if (!result.ok) return { error: result.error };
        let welcomed = false;
        try {
          welcomed = await sendWelcomeTemplate(prisma, phone, { storeId: store.storeId, storeName: store.storeName });
        } catch (error) {
          logAppError('chat.change.welcome', { storeId: store.storeId, ...serializeError(error) });
        }
        return { saved: true, added: { name, role: newRole, phone: maskPhone(phone) }, welcomeSent: welcomed };
      },
    };
  }

  const person = await prisma.userDirectory.findFirst({ where: { id, storeId: store.storeId, isActive: true } });
  if (!person) return { error: 'No active person with that id; call list_people.' };
  const patch = { ...(name ? { name } : {}), ...(phone ? { phoneE164: phone } : {}), ...(role ? { role } : {}) };
  if (!Object.keys(patch).length) return { error: 'Say what to change: name, phone or role.' };
  return {
    key: JSON.stringify(['update', id, patch]),
    preview: {
      person: { name: person.name, role: person.role, phone: maskPhone(person.phoneE164) },
      to: { ...(name ? { name } : {}), ...(phone ? { phone: maskPhone(phone) } : {}), ...(role ? { role } : {}) },
    },
    apply: async () => {
      const result = await updateWhatsAppPerson(prisma, store.storeId, actor, { id, ...patch });
      return result.ok ? { saved: true, id, ...(name ? { name } : {}), ...(role ? { role } : {}), ...(phone ? { phone: maskPhone(phone) } : {}) } : { error: result.error };
    },
  };
}

export async function planRemovePerson(
  prisma: PrismaClient,
  store: Store,
  actor: ChatActor | null,
  args: Record<string, unknown>
): Promise<PlannedChange> {
  if (!actor) return { error: 'Team changes need a signed-in owner or manager.' };
  const id = text(args.id);
  if (!id) return { error: 'id is required; call list_people.' };
  const person = await prisma.userDirectory.findFirst({ where: { id, storeId: store.storeId, isActive: true } });
  if (!person) return { error: 'No active person with that id; call list_people.' };
  return {
    key: JSON.stringify(['remove', id]),
    preview: { remove: { name: person.name, role: person.role, phone: maskPhone(person.phoneE164) } },
    apply: async () => {
      const result = await removeWhatsAppPerson(prisma, store.storeId, actor, id);
      return result.ok ? { saved: true, removed: person.name } : { error: result.error };
    },
  };
}

function moneyText(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A cost name the owner said: "rent", "electric bill", "trash". Not a fixed list. */
function expenseName(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (cleaned.length < 2 || !/[a-z]/i.test(cleaned)) return null;
  return cleaned.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/**
 * Post a named cost onto Expenses. It is included in net income
 * (sales − vendor bills − expenses). Preview first. Hours are not turned into pay here:
 * a payroll line is only the dollar amount the owner states.
 */
export async function planRecordExpense(prisma: PrismaClient, store: Store, args: Record<string, unknown>): Promise<PlannedChange> {
  const category = expenseName(text(args.category) || text(args.description));
  if (!category) return { error: 'Name the cost, such as rent, electric, or insurance, and the amount.' };
  const amount = typeof args.amount === 'number' ? args.amount : Number(String(args.amount ?? '').replace(/[$,\s]/g, ''));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
    return { error: 'amount is required, as a positive dollar amount.' };
  }
  const rounded = round2(amount);
  const date = text(args.date);
  const day = date && ISO.test(date) ? date : localDateString(new Date(), store.timeZone);
  if (!ISO.test(day)) return { error: 'date must be YYYY-MM-DD.' };
  const description = (text(args.description) || category).slice(0, 120);
  const payload = {
    _kind: 'expense',
    amount: rounded,
    category,
    description,
    reason: description,
    report_date: day,
    source: 'chat',
  };
  const card = { kind: 'expense', status: 'preview', category, amount: rounded, amountText: moneyText(rounded), description, date: day };
  return {
    key: JSON.stringify(['expense', category, rounded, day, description.toLowerCase()]),
    preview: { table: 'expenses', category, amount: rounded, description, date: day, card },
    apply: async () => {
      const row = await prisma.pendingActions.create({
        data: {
          phoneE164: 'web',
          storeId: store.storeId,
          type: 'PAID_OUT',
          payloadJson: payload,
          confidence: 1,
          status: 'CONFIRMED',
          createdAt: localToUtc(day, 12 * 60, store.timeZone),
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
        select: { actionId: true },
      });
      return {
        saved: true,
        table: 'expenses',
        entry_id: row.actionId,
        card: { ...card, status: 'saved' },
      };
    },
  };
}

/** Clear a due task (not counted as missed) or accept the photo sent for it, like the Due list buttons. */
export async function settleTaskRun(prisma: PrismaClient, store: Store, args: Record<string, unknown>) {
  const runId = text(args.run_id);
  const action = args.action === 'accept_photo' ? 'accept_photo' : args.action === 'dismiss' ? 'dismiss' : null;
  if (!runId || !action) return { error: 'run_id and action (dismiss | accept_photo) are required' };
  const run = await prisma.taskRun.findFirst({ where: { id: runId, storeId: store.storeId } });
  if (!run) return { error: 'No task run with that id; read today\'s tasks with query_records first.' };
  if (action === 'dismiss') {
    if (run.status !== 'OPEN' && run.status !== 'MISSED') return { error: `That task is already ${run.status.toLowerCase()}.` };
    await prisma.taskRun.update({ where: { id: run.id }, data: { status: 'CANCELLED' } });
    return { saved: true, task: run.title, date: run.localDate, now: 'cleared (not counted as missed)' };
  }
  if (run.status !== 'OPEN' || !run.evidenceMediaId) return { error: 'That task has no photo waiting to be accepted.' };
  await prisma.taskRun.update({
    where: { id: run.id },
    data: { status: 'DONE', completedAt: new Date(), outcome: 'fixed', photoVerdict: 'approved', evidenceType: 'photo' },
  });
  return { saved: true, task: run.title, date: run.localDate, now: 'done (photo accepted)' };
}
