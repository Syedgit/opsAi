/**
 * One read-only query over a store's own confirmed records, so the agent can answer questions no
 * fixed report was written for. Rows are parsed with the same helpers as the store report, so the
 * figures always match it. Scoped to one store; never returns pay, phone numbers or message text.
 */

import type { PrismaClient } from '@prisma/client';
import { businessDayOfRow, loadStoreReport } from '../storeReport';
import { CUSTOMER_WORK_SENDER } from '../businessProfile';
import { reportFromClosePayload } from '../understanding/depositDue';
import { invoiceFromPayload, paidOf, paymentDueOn, remainingOf } from '../understanding/invoiceBalance';
import { pickDaySalesRows } from '../understanding/salesPick';
import { summarizeSchedule } from '../understanding/schedule';
import { OrderSchema, WorkScheduleSchema } from '../understanding/schema';
import { addDaysLocal, daysBetween, localDateString, localToUtc, weekdayOf } from '../tasks/time';

export const RECORD_SETS = [
  'closes',
  'bills',
  'paid_outs',
  'deposits',
  'orders',
  'shifts',
  'tasks',
  'inspections',
] as const;
export type RecordSet = (typeof RECORD_SETS)[number];

/** Sets that hold money from the books; hidden when Books is not enrolled. */
export const BOOKS_SETS: ReadonlySet<RecordSet> = new Set(['closes', 'bills', 'paid_outs', 'deposits']);

export const GROUP_KEYS = ['none', 'day', 'week', 'month', 'weekday', 'vendor', 'employee', 'status', 'category'] as const;
type GroupKey = (typeof GROUP_KEYS)[number];

type Row = Record<string, string | number | boolean | null>;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 366;
const REPORT_CHUNK_DAYS = 90;
const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 100;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function payloadOf(json: unknown): Record<string, unknown> {
  return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

type RawRow = { actionId: string; type: string; createdAt: Date; payloadJson: unknown };

async function rawRows(prisma: PrismaClient, storeId: string, from: string, to: string, timeZone: string) {
  const rows: RawRow[] = await prisma.pendingActions.findMany({
    where: {
      storeId,
      status: 'CONFIRMED',
      phoneE164: { not: CUSTOMER_WORK_SENDER },
      createdAt: { gte: localToUtc(addDaysLocal(from, -14), 0, timeZone), lt: localToUtc(addDaysLocal(to, 2), 0, timeZone) },
    },
    select: { actionId: true, type: true, createdAt: true, payloadJson: true },
    orderBy: { createdAt: 'asc' },
    take: 8000,
  });
  return rows
    .map((row) => ({ ...row, day: businessDayOfRow(row, timeZone), payload: payloadOf(row.payloadJson) }))
    .filter((row) => row.day >= from && row.day <= to);
}

async function closeRows(prisma: PrismaClient, storeId: string, from: string, to: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let start = from; start <= to; start = addDaysLocal(start, REPORT_CHUNK_DAYS)) {
    const end = [addDaysLocal(start, REPORT_CHUNK_DAYS - 1), to].sort()[0];
    const report = await loadStoreReport(prisma, storeId, { period: 'custom', from: start, to: end });
    if ('error' in report) throw new Error(report.error);
    for (const d of report.days) {
      if (d.closes === 0) continue;
      out.push({
        date: d.day,
        sales: d.sales,
        inside: round2(d.sales - d.fuel),
        cash: d.cash,
        card: d.card,
        gas: d.fuel,
        gallons: d.gallons,
        deposit: d.deposits,
        paidOuts: d.expenses,
        buying: d.buying,
      });
    }
  }
  return out;
}

function billRows(rows: Awaited<ReturnType<typeof rawRows>>): Row[] {
  const out: Row[] = [];
  for (const row of rows) {
    const p = row.payload;
    if (row.type !== 'INVOICE_EXPENSE' && p._kind !== 'invoice') continue;
    if (p._kind === 'invoice_payment') continue;
    const inv = invoiceFromPayload(p);
    const total = inv?.total ?? num(p.amount);
    if (!total || total <= 0) continue;
    const open = inv ? remainingOf(inv) : p.paid === 'N' ? total : 0;
    out.push({
      entryId: row.actionId,
      date: row.day,
      vendor: inv?.vendorName || text(p.vendor) || 'Vendor',
      invoiceNumber: inv?.invoiceNumber ?? null,
      printedDate: inv?.invoiceDate ?? null,
      total: round2(total),
      paid: round2(inv ? paidOf(inv) : total - open),
      open: round2(open),
      dueDate: inv ? paymentDueOn(inv) : null,
      status: open > 0.005 ? 'open' : 'paid',
    });
  }
  return out;
}

function pickedCloses(rows: Awaited<ReturnType<typeof rawRows>>) {
  const byDay = new Map<string, typeof rows>();
  for (const row of rows) {
    if (row.type !== 'STORE_SALES' && row.payload._kind !== 'daily_close') continue;
    byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);
  }
  return [...byDay.values()].flatMap((list) => pickDaySalesRows(list));
}

function paidOutRows(rows: Awaited<ReturnType<typeof rawRows>>): Row[] {
  const out: Row[] = [];
  for (const row of pickedCloses(rows)) {
    for (const payout of reportFromClosePayload(row.payload)?.payouts ?? []) {
      if (num(payout.amount) == null) continue;
      out.push({ date: row.day, label: payout.label, vendor: payout.vendorHint ?? null, amount: round2(payout.amount), source: 'close' });
    }
  }
  for (const row of rows) {
    if (row.type !== 'PAID_OUT') continue;
    const amount = num(row.payload.amount);
    if (amount == null) continue;
    out.push({
      entryId: row.actionId,
      date: row.day,
      label: text(row.payload.description) ?? text(row.payload.label) ?? 'paid out',
      vendor: text(row.payload.vendor),
      amount: round2(amount),
      source: row.payload._kind === 'expense' ? 'expense' : 'entry',
    });
  }
  return out;
}

function depositRows(rows: Awaited<ReturnType<typeof rawRows>>): Row[] {
  const out: Row[] = [];
  for (const row of pickedCloses(rows)) {
    const nested = payloadOf(row.payload.report);
    const amount =
      reportFromClosePayload(row.payload)?.reportedDeposit ?? num(row.payload.deposit) ?? num(nested.reportedDeposit);
    if (amount != null) out.push({ entryId: row.actionId, date: row.day, amount: round2(amount), source: 'written on close', bank: null });
  }
  for (const row of rows) {
    if (row.payload._kind !== 'deposit_receipt') continue;
    const amount = num(row.payload.amount);
    if (amount == null) continue;
    const receipt = payloadOf(row.payload.receipt);
    out.push({ entryId: row.actionId, date: row.day, amount: round2(amount), source: 'deposit slip', bank: text(receipt.bank) });
  }
  return out;
}

function orderRows(rows: Awaited<ReturnType<typeof rawRows>>): Row[] {
  const out: Row[] = [];
  for (const row of rows) {
    if (row.type !== 'ORDER_REQUEST' && row.payload._kind !== 'order') continue;
    const parsed = OrderSchema.safeParse(row.payload.order);
    if (!parsed.success) continue;
    out.push({
      date: row.day,
      vendor: text(row.payload.vendor) ?? parsed.data.vendorHint ?? null,
      lines: parsed.data.items.length,
      items: parsed.data.items
        .slice(0, 15)
        .map((i) => [i.quantity, i.unit, i.description].filter((x) => x != null && x !== '').join(' '))
        .join('; '),
    });
  }
  return out;
}

async function shiftRows(prisma: PrismaClient, storeId: string, from: string, to: string): Promise<Row[]> {
  const rows = await prisma.pendingActions.findMany({
    where: { storeId, type: 'UNKNOWN', status: 'CONFIRMED', payloadJson: { path: ['_kind'], equals: 'work_schedule' } },
    orderBy: { createdAt: 'desc' },
    select: { payloadJson: true },
    take: 200,
  });
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const row of rows) {
    const p = payloadOf(row.payloadJson);
    if (p._kind !== 'work_schedule') continue;
    const parsed = WorkScheduleSchema.safeParse(p.schedule);
    if (!parsed.success) continue;
    for (const employee of summarizeSchedule(parsed.data).employees) {
      for (const shift of employee.shifts) {
        if (!shift.date || shift.date < from || shift.date > to) continue;
        // Newest sheet wins when two sheets cover the same person and day.
        const key = `${employee.name.toLowerCase()}|${shift.date}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ date: shift.date, employee: employee.name, start: shift.start, end: shift.end, hours: round2(shift.minutes / 60) });
      }
    }
  }
  return out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

async function taskRows(prisma: PrismaClient, storeId: string, from: string, to: string, timeZone: string): Promise<Row[]> {
  const runs = await prisma.taskRun.findMany({
    where: { storeId, localDate: { gte: from, lte: to } },
    orderBy: { dueAt: 'asc' },
    take: 3000,
  });
  return runs.map((r) => {
    const late = r.completedAt ? r.completedAt.getTime() - r.dueAt.getTime() > r.lateAfterMinutes * 60000 : null;
    return {
      runId: r.id,
      date: r.localDate,
      title: r.title,
      category: r.category,
      status: r.status.toLowerCase(),
      dueTime: r.dueAt.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }),
      doneLate: late,
      outcome: r.outcome,
      reading: r.resultValue,
      issue: r.issueText,
      points: r.points,
    };
  });
}

async function inspectionRows(prisma: PrismaClient, storeId: string, from: string, to: string): Promise<Row[]> {
  const reports = await prisma.inspectionReport.findMany({
    where: { storeId, inspectedOn: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T23:59:59Z`) } },
    orderBy: { inspectedOn: 'asc' },
    take: 200,
  });
  return reports.map((r) => {
    const findings = Array.isArray(r.findings) ? (r.findings as Array<Record<string, unknown>>) : [];
    return {
      date: r.inspectedOn.toISOString().slice(0, 10),
      percent: r.percent,
      earned: r.earned,
      possible: r.possible,
      findings: findings.length,
      topFindings: findings
        .slice(0, 5)
        .map((f) => [text(f.standardId), text(f.question)].filter(Boolean).join(' '))
        .join('; '),
    };
  });
}

function groupKey(row: Row, by: GroupKey): string {
  const date = String(row.date ?? '');
  switch (by) {
    case 'day':
      return date;
    case 'week':
      return ISO.test(date) ? `week of ${addDaysLocal(date, -((weekdayOf(date) + 6) % 7))}` : 'unknown';
    case 'month':
      return date.slice(0, 7);
    case 'weekday':
      return ISO.test(date) ? WEEKDAYS[weekdayOf(date)] : 'unknown';
    case 'vendor':
      return String(row.vendor ?? row.label ?? 'unknown');
    case 'employee':
      return String(row.employee ?? 'unknown');
    case 'status':
      return String(row.status ?? 'unknown');
    case 'category':
      return String(row.category ?? row.label ?? 'unknown');
    default:
      return 'all';
  }
}

const NOT_SUMMED = new Set(['percent', 'reading', 'points', 'earned', 'possible', 'lines', 'findings']);

function sums(rows: Row[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === 'number' && !NOT_SUMMED.has(k)) out[k] = round2((out[k] ?? 0) + v);
    }
  }
  return out;
}

function matches(row: Row, needle: string | null, vendor: string | null): boolean {
  if (vendor) {
    const v = String(row.vendor ?? row.label ?? '').toLowerCase();
    if (!v.includes(vendor)) return false;
  }
  if (needle) {
    const hay = Object.values(row)
      .filter((v) => typeof v === 'string')
      .join(' ')
      .toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

export type QueryArgs = {
  record?: unknown;
  from?: unknown;
  to?: unknown;
  vendor?: unknown;
  contains?: unknown;
  status?: unknown;
  group_by?: unknown;
  sort?: unknown;
  limit?: unknown;
};

export async function queryRecords(
  prisma: PrismaClient,
  store: { storeId: string; timeZone: string; booksEnrolled: boolean },
  args: QueryArgs,
  now: Date = new Date()
): Promise<Record<string, unknown>> {
  const record = RECORD_SETS.find((r) => r === args.record);
  if (!record) return { error: `record must be one of: ${RECORD_SETS.join(', ')}` };
  if (!store.booksEnrolled && BOOKS_SETS.has(record)) return { error: 'Books is not turned on for this store.' };

  const today = localDateString(now, store.timeZone);
  const to = typeof args.to === 'string' && ISO.test(args.to) ? args.to : today;
  const from = typeof args.from === 'string' && ISO.test(args.from) ? args.from : addDaysLocal(to, -29);
  if (from > to) return { error: 'from is after to' };
  const span = daysBetween(from, to) + 1;
  if (span > MAX_SPAN_DAYS) return { error: `At most ${MAX_SPAN_DAYS} days per query; split the range.` };

  const needsRaw = record === 'bills' || record === 'paid_outs' || record === 'deposits' || record === 'orders';
  const raw = needsRaw ? await rawRows(prisma, store.storeId, from, to, store.timeZone) : [];
  let rows: Row[] =
    record === 'closes'
      ? await closeRows(prisma, store.storeId, from, to)
      : record === 'bills'
        ? billRows(raw)
        : record === 'paid_outs'
          ? paidOutRows(raw)
          : record === 'deposits'
            ? depositRows(raw)
            : record === 'orders'
              ? orderRows(raw)
              : record === 'shifts'
                ? await shiftRows(prisma, store.storeId, from, to)
                : record === 'tasks'
                  ? await taskRows(prisma, store.storeId, from, to, store.timeZone)
                  : await inspectionRows(prisma, store.storeId, from, to);

  const vendor = text(args.vendor)?.toLowerCase() ?? null;
  const contains = text(args.contains)?.toLowerCase() ?? null;
  const status = text(args.status)?.toLowerCase() ?? null;
  rows = rows.filter((r) => matches(r, contains, vendor) && (!status || String(r.status ?? '') === status));

  const groupBy = (GROUP_KEYS as readonly string[]).includes(String(args.group_by)) ? (args.group_by as GroupKey) : 'none';
  const groups =
    groupBy === 'none'
      ? undefined
      : [...rows.reduce((m, r) => m.set(groupKey(r, groupBy), [...(m.get(groupKey(r, groupBy)) ?? []), r]), new Map<string, Row[]>())]
          .map(([key, list]) => ({ key, count: list.length, ...sums(list) }))
          .sort((a, b) => a.key.localeCompare(b.key));

  const sortField = text(args.sort);
  if (sortField) {
    const [field, dir] = sortField.split(/\s+/);
    rows = [...rows].sort((a, b) => {
      const x = a[field];
      const y = b[field];
      const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''));
      return dir === 'desc' ? -cmp : cmp;
    });
  }
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(args.limit) || DEFAULT_LIMIT));

  return {
    record,
    from,
    to,
    daysInRange: span,
    count: rows.length,
    totals: sums(rows),
    ...(record === 'closes' ? { daysWithClose: rows.length, daysMissingClose: span - rows.length } : {}),
    ...(groups ? { groups } : {}),
    rows: rows.slice(0, limit),
    ...(rows.length > limit ? { rowsNote: `Showing ${limit} of ${rows.length}; totals and groups cover all of them.` } : {}),
  };
}
