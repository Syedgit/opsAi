import type { Prisma } from '@prisma/client';
import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import { CUSTOMER_WORK_SENDER, customerWorkspace } from './businessProfile';
import { describeBilling } from './billing/plans';
import { readStoredSetup } from './tasks/storeSetup';

// Like schedules, these are confirmed operational records, never sales or bills.
// The synthetic sender separates them from any person's WhatsApp/chat batch.
const service = { type: 'UNKNOWN', status: 'CONFIRMED', phoneE164: CUSTOMER_WORK_SENDER } as const;
const id = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const day = new Date(value + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
});
const contact = z.object({
  name: z.string().trim().min(1).max(100),
  contact: z.string().trim().max(120),
  notes: z.string().trim().max(500),
});
const terms = z.object({
  title: z.string().trim().min(1).max(160),
  lines: z.array(z.object({
    label: z.string().trim().min(1).max(100),
    cents: z.number().int().nonnegative().max(999_999_999),
  }).strict()).min(1).max(20),
  date: date.nullable(),
});
const current = { id, revision: z.number().int().positive() };
export const workCommand = z.discriminatedUnion('action', [
  contact.extend({ action: z.literal('customer'), requestId: id }).strict(),
  contact.extend({ action: z.literal('editCustomer'), ...current }).strict(),
  terms.extend({ action: z.literal('quote'), requestId: id, customerId: id, sourceId: id.nullable() }).strict(),
  terms.extend({ action: z.literal('revise'), ...current }).strict(),
  z.object({ action: z.literal('accept'), ...current, date: date.nullable() }).strict(),
  z.object({ action: z.enum(['decline', 'complete']), ...current }).strict(),
]);
type Command = z.infer<typeof workCommand>;
const stamp = z.object({ by: z.string(), at: z.string(), action: z.string(), previous: terms.optional() });
const audit = { history: z.array(stamp).min(1) };
const customer = contact.extend({ _kind: z.literal('service_customer'), ...audit });
const work = terms.extend({
  _kind: z.literal('service_work'), customerId: id, sourceId: id.nullable(),
  stage: z.enum(['quote', 'declined', 'job', 'complete']), ...audit,
});
const record = z.discriminatedUnion('_kind', [customer, work]);
const source = z.object({
  _kind: z.literal('record'), place: z.enum(['quote', 'job']), title: z.string().max(500),
  party: z.string().nullish(), amount: z.number().finite().nullish(), when: z.string().nullish(),
  needs_review: z.array(z.string()).optional(),
});
type Db = Prisma.TransactionClient;
type Scope = { storeId: string; userId: string; projects: boolean };
export class WorkError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function workAccess(db: Db, userId: string, storeId: string): Promise<Scope> {
  const member = await db.userStore.findFirst({
    where: { storeId, userId },
    select: {
      role: true,
      store: { select: { active: true, setupJson: true } },
      user: { select: { isActive: true, planStatus: true, trialEndsAt: true, createdAt: true } },
    },
  });
  const mode = member && customerWorkspace(readStoredSetup(member.store.setupJson)?.storeType);
  if (!member?.store.active || !member.user.isActive || !mode ||
      !['OWNER', 'MANAGER'].includes(member.role) || !describeBilling(member.user).access) {
    throw new WorkError(403, 'Customer tools are unavailable for this business or account.');
  }
  return { storeId, userId, projects: mode === 'projects' };
}

function present(actionId: string, item: z.infer<typeof record>) {
  const { history, ...fields } = item;
  return {
    ...fields, id: actionId, revision: history.length, updated: history[history.length - 1].at,
    ...(item._kind === 'service_work'
      ? { totalCents: item.lines.reduce((sum, line) => sum + line.cents, 0) }
      : {}),
  };
}

const inbox = (storeId: string) => ({
  storeId, type: 'UNKNOWN' as const, status: 'CONFIRMED' as const,
  AND: [
    { payloadJson: { path: ['_kind'], equals: 'record' } },
    { OR: ['quote', 'job'].map(place => ({ payloadJson: { path: ['place'], equals: place } })) },
  ],
});

export async function listWork(db: Db, { storeId, projects }: Scope) {
  const rows = await db.pendingActions.findMany({
    where: { storeId, ...service, ...(!projects && { payloadJson: { path: ['_kind'], equals: 'service_customer' } }) },
    select: { actionId: true, payloadJson: true },
    orderBy: { createdAt: 'desc' },
  });
  const items = rows.map(row => present(row.actionId, record.parse(row.payloadJson)));
  const used = new Set(items.flatMap(item => 'sourceId' in item && item.sourceId ? [item.sourceId] : []));
  const papers = projects ? await db.pendingActions.findMany({
    where: inbox(storeId), orderBy: { createdAt: 'desc' }, take: 30,
    select: { actionId: true, payloadJson: true },
  }) : [];
  const sources = papers.flatMap(row => {
    const parsed = source.safeParse(row.payloadJson);
    if (!parsed.success || used.has(row.actionId)) return [];
    const { needs_review, ...paper } = parsed.data;
    return [{ ...paper, id: row.actionId, amount: needs_review?.length ? null : paper.amount }];
  });
  return { storeId, items, sources };
}

export async function saveWork(db: Db, scope: Scope, command: Command) {
  const { storeId, userId, projects } = scope;
  const { action } = command;
  if (!projects && action !== 'customer' && action !== 'editCustomer') throw new WorkError(403, 'Projects are not enabled.');
  const event = { action, by: userId, at: new Date().toISOString() };
  const lookup = async (actionId: string) => {
    const row = await db.pendingActions.findFirst({
      where: { storeId, actionId, ...service }, select: { payloadJson: true },
    });
    if (!row) throw new WorkError(404, 'Record not found in this business.');
    return record.parse(row.payloadJson);
  };
  if (action === 'customer' || action === 'quote') {
    if (action === 'quote') {
      if ((await lookup(command.customerId))._kind !== 'service_customer') throw new WorkError(400, 'Choose a customer.');
      if (command.sourceId) {
        const paper = await db.pendingActions.findFirst({
          where: { ...inbox(storeId), actionId: command.sourceId }, select: { payloadJson: true },
        });
        if (!source.safeParse(paper?.payloadJson).success) throw new WorkError(409, 'Reload and check the source document.');
      }
    }
    // A confirmed inbox item can seed one quote even if two people import it at once.
    const key = action === 'quote' && command.sourceId ? ['inbox', command.sourceId] : [userId, command.requestId];
    const actionId = uuid(JSON.stringify([storeId, action, ...key]), '4b394d66-e37b-4007-9075-927bb6d001aa');
    const item = action === 'customer'
      ? customer.parse({ ...command, _kind: 'service_customer', history: [event] })
      : work.parse({ ...command, _kind: 'service_work', stage: 'quote', history: [event] });
    await db.pendingActions.create({
      data: { ...service, storeId, actionId, payloadJson: item, expiresAt: new Date(), confidence: 1 },
    });
    return present(actionId, item);
  }
  const old = await lookup(command.id);
  const stale = new WorkError(409, 'This record changed. Reload before continuing.');
  if (old.history.length !== command.revision) throw stale;
  let next: z.infer<typeof record>;
  if (action === 'editCustomer' && old._kind === 'service_customer') {
    next = { ...old, ...contact.parse(command), history: [...old.history, event] };
  } else if (old._kind === 'service_work' && old.stage === 'quote' && action === 'revise') {
    next = { ...old, ...terms.parse(command), history: [...old.history, { ...event, previous: terms.parse(old) }] };
  } else if (old._kind === 'service_work' && old.stage === 'quote' && action === 'accept') {
    next = { ...old, stage: 'job', date: command.date, history: [...old.history, { ...event, previous: terms.parse(old) }] };
  } else if (old._kind === 'service_work' && old.stage === 'quote' && action === 'decline') {
    next = { ...old, stage: 'declined', history: [...old.history, event] };
  } else if (old._kind === 'service_work' && old.stage === 'job' && action === 'complete') {
    next = { ...old, stage: 'complete', history: [...old.history, event] };
  } else throw stale;
  const result = await db.pendingActions.updateMany({
    where: { storeId, actionId: command.id, ...service, payloadJson: { equals: old } },
    data: { payloadJson: next },
  });
  if (result.count !== 1) throw stale;
  return present(command.id, next);
}
