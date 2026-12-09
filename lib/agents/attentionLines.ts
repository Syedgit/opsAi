/**
 * One line for a draft waiting on OK, or a saved entry with a review flag.
 * No phone numbers and no message text.
 */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const KIND: Record<string, string> = {
  daily_close: 'Sale',
  STORE_SALES: 'Sale',
  invoice: 'Invoice',
  invoice_payment: 'Invoice payment',
  INVOICE_EXPENSE: 'Invoice',
  PAID_OUT: 'Paid out',
  paid_out: 'Paid out',
  ORDER_REQUEST: 'Order',
  order: 'Order',
  FUEL_SALES: 'Fuel',
  deposit_receipt: 'Deposit',
  UNKNOWN: 'Note',
};

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function attentionLine(input: { type: string; payloadJson: unknown; note?: string | null }): string {
  const payload = asRecord(input.payloadJson);
  const invoice = asRecord(payload.invoice);
  const kindKey = text(payload._kind) || input.type;
  const kind = KIND[kindKey] || 'Item';
  const who =
    text(payload.vendor) ||
    text(payload.vendorName) ||
    text(invoice.vendorName) ||
    text(payload.description);
  const amount =
    num(payload.amount) ??
    num(payload.total) ??
    num(invoice.total) ??
    num(payload.total_inside);
  const when =
    text(payload.report_date) ||
    text(payload.reportDate) ||
    text(payload.invoice_date) ||
    text(payload.due_date);
  const parts = [kind, who, amount != null ? money(amount) : null, when].filter(Boolean);
  const line = parts.join(' · ');
  const note = text(input.note);
  return note ? `${line} — ${note}` : line;
}
