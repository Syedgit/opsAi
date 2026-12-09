/**
 * What an owner sees when they open a business: today's reminders, whether the close is in,
 * bills still open, and the photos already sent. Photos are listed, not re-downloaded —
 * WhatsApp does not keep the file.
 */

export type TodayReminder = { title: string; dueAt: string };
export type TodayBill = { vendor: string; amount: number; due: string | null };
export type LibraryPhoto = { id: string; at: string; kind: string; note: string };

type Payload = Record<string, unknown> | null;

function asObj(value: unknown): Payload {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function closeFiledOn(payload: unknown, day: string): boolean {
  const data = asObj(payload);
  if (!data) return false;
  return data.report_date === day || asObj(data.report)?.reportDate === day;
}

export function openBill(payload: unknown): TodayBill | null {
  const data = asObj(payload);
  if (!data || data._kind === 'invoice_payment') return null;
  const remaining = num(data.remaining);
  const unpaid = data.paid === 'N' || remaining > 0.005;
  if (!unpaid) return null;
  const vendor = typeof data.vendor === 'string' && data.vendor.trim() ? data.vendor.trim() : 'Vendor';
  const due = typeof data.due_date === 'string' && data.due_date ? data.due_date : null;
  const amount = remaining > 0.005 ? remaining : num(data.amount);
  if (amount <= 0) return null;
  return { vendor, amount: Math.round(amount * 100) / 100, due };
}

const PHOTO_KIND: Record<string, string> = {
  STORE_SALES: 'Close',
  FUEL_SALES: 'Fuel',
  INVOICE_EXPENSE: 'Invoice',
  PAID_OUT: 'Expense',
  ORDER_REQUEST: 'Order',
  daily_close: 'Close',
  invoice: 'Invoice',
  order: 'Order',
  deposit_receipt: 'Deposit',
  work_schedule: 'Schedule',
  fuel_prices: 'Fuel prices',
  record: 'Record',
  equipment_issue: 'Equipment',
};

export function photoKind(classification: string | null | undefined): string {
  const key = (classification || '').trim();
  return PHOTO_KIND[key] || 'Photo';
}

export function photoNote(text: string | null | undefined): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Sent on WhatsApp';
  return clean.length > 90 ? clean.slice(0, 87) + '…' : clean;
}
