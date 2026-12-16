import type { PrismaClient } from '@prisma/client';
import { storeTypeOf } from './understanding/daySummary';
import { CUSTOMER_WORK_SENDER } from './businessProfile';
import { reportFromClosePayload } from './understanding/depositDue';
import { invoiceFromPayload } from './understanding/invoiceBalance';
import { fuelFigures } from './understanding/fuelSalesRows';
import { pickDaySalesRows } from './understanding/salesPick';
import { gallonRateForStore } from './understanding/dealerBooks';
import { parseStoredProfile } from './understanding/profileStore';
import { addDaysLocal, daysBetween, localDateString, localToUtc, weekdayOf } from './tasks/time';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 92;
const YEAR_SPAN_DAYS = 366;
const LOOKBACK_DAYS = 14;

export type ReportPeriod = 'week' | 'month' | 'year' | 'custom';

export type ReportDay = {
  day: string;
  sales: number;
  cash: number;
  card: number;
  fuel: number;
  gallons: number;
  /** Fuel commission for this day (gallons × the store rate). */
  commission: number;
  buying: number;
  expenses: number;
  /** Named costs recorded in chat (rent, electric, and the rest). Already included in expenses. */
  overhead: number;
  deposits: number;
  closes: number;
};

export type ReportVendor = { vendor: string; amount: number; count: number };

export type StoreReport = {
  storeId: string;
  storeName: string;
  from: string;
  to: string;
  label: string;
  period: ReportPeriod;
  totals: {
    sales: number;
    cash: number;
    card: number;
    fuel: number;
    gallons: number;
    commission: number;
    buying: number;
    expenses: number;
    overhead: number;
    deposits: number;
    standing: number;
    closes: number;
    invoices: number;
    missingCloses: number;
  };
  days: ReportDay[];
  vendors: ReportVendor[];
  /** Dollars per gallon when this store earns a fuel commission. */
  gallonRate: number | null;
  note: string;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function payloadOf(row: { payloadJson?: unknown }): Record<string, unknown> {
  const json = row.payloadJson;
  return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
}

export function isIsoDay(value: string | null | undefined): value is string {
  return typeof value === 'string' && ISO_DAY.test(value);
}

/** Monday, or Friday for 7-Eleven (same week the schedule uses). */
export function reportWeekStart(today: string, storeType: string | null | undefined): string {
  const startsOn = storeType === 'seven_eleven' ? 5 : 1;
  const diff = (weekdayOf(today) - startsOn + 7) % 7;
  return addDaysLocal(today, -diff);
}

export function monthStart(today: string): string {
  return `${today.slice(0, 7)}-01`;
}

function prettyDay(iso: string): string {
  return new Date(`${iso}T12:00:00.000Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function resolveReportRange(
  period: ReportPeriod,
  today: string,
  fromRaw?: string | null,
  toRaw?: string | null,
  storeType?: string | null,
): { from: string; to: string; label: string; period: ReportPeriod } {
  let from = isIsoDay(fromRaw) ? fromRaw : '';
  let to = isIsoDay(toRaw) ? toRaw : '';
  let used: ReportPeriod = period;

  if (period === 'custom' && from && to) {
    if (from > to) {
      const swap = from;
      from = to;
      to = swap;
    }
  } else if (period === 'month') {
    from = monthStart(today);
    to = today;
    used = 'month';
  } else if (period === 'year') {
    from = `${today.slice(0, 4)}-01-01`;
    to = today;
    used = 'year';
  } else {
    from = reportWeekStart(today, storeType);
    to = today;
    used = 'week';
  }

  const startsYear = from === `${to.slice(0, 4)}-01-01`;
  const spanCap = used === 'year' || startsYear ? YEAR_SPAN_DAYS : MAX_SPAN_DAYS;
  if (daysBetween(from, to) > spanCap) {
    from = addDaysLocal(to, -spanCap);
  }

  const label =
    used === 'year'
      ? `${from.slice(0, 4)} year to date`
      : used === 'month'
      ? new Date(`${from}T12:00:00.000Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
      : `${prettyDay(from)} – ${prettyDay(to)}`;
  return { from, to, label, period: used };
}

function emptyDay(day: string): ReportDay {
  return { day, sales: 0, cash: 0, card: 0, fuel: 0, gallons: 0, commission: 0, buying: 0, expenses: 0, overhead: 0, deposits: 0, closes: 0 };
}

function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  let cursor = from;
  while (cursor <= to) {
    out.push(cursor);
    cursor = addDaysLocal(cursor, 1);
  }
  return out;
}

/** Bills are often posted weeks after the printed date; file them on the day they were posted so they are counted. */
export function businessDayOfRow(
  row: { type?: string; createdAt: Date; payloadJson?: unknown },
  timeZone: string,
): string {
  const p = payloadOf(row);
  if (row.type === 'INVOICE_EXPENSE' || p._kind === 'invoice' || p._kind === 'invoice_payment') {
    return localDateString(row.createdAt, timeZone);
  }
  const report = reportFromClosePayload(p);
  if (isIsoDay(report?.reportDate)) return report.reportDate;
  const receipt = p.receipt && typeof p.receipt === 'object' ? (p.receipt as { depositDate?: unknown }) : null;
  for (const value of [p.report_date, p.deposit_date, receipt?.depositDate]) {
    if (isIsoDay(typeof value === 'string' ? value : null)) return value as string;
  }
  const fuel = fuelFigures(p);
  if (isIsoDay(fuel?.reportDate)) return fuel.reportDate;
  return localDateString(row.createdAt, timeZone);
}

function addClose(day: ReportDay, payload: Record<string, unknown>): void {
  const report = reportFromClosePayload(payload);
  const cash = report?.cashSales ?? num(payload.cash) ?? 0;
  const card = report?.cardSales ?? num(payload.card) ?? 0;
  const store = report?.storeSalesTotal ?? num(payload.total_inside) ?? round2(cash + card);
  const fuel = report?.fuelSales ?? num(payload.fuel_sales) ?? 0;
  const gallons = report?.fuelGallons ?? num(payload.gallons) ?? 0;
  const total = report?.reportedDayTotal ?? round2(store + fuel);
  day.cash = round2(day.cash + cash);
  day.card = round2(day.card + card);
  day.fuel = round2(day.fuel + fuel);
  day.gallons = round2(day.gallons + gallons);
  day.sales = round2(day.sales + total);
  day.closes += 1;
  const nested = payload.report && typeof payload.report === 'object' ? (payload.report as Record<string, unknown>) : null;
  const deposit = report?.reportedDeposit ?? num(payload.deposit) ?? num(nested?.reportedDeposit);
  if (deposit != null) day.deposits = round2(day.deposits + deposit);
  for (const payout of report?.payouts ?? []) {
    if (typeof payout.amount === 'number' && Number.isFinite(payout.amount)) {
      day.expenses = round2(day.expenses + payout.amount);
    }
  }
}

function addFuelOnly(day: ReportDay, payload: Record<string, unknown>): void {
  if (day.fuel > 0) return;
  const figures = fuelFigures(payload);
  if (!figures) return;
  day.fuel = round2(day.fuel + figures.sales);
  if (figures.gallons != null) day.gallons = round2(day.gallons + figures.gallons);
  if (day.sales <= 0 && figures.sales > 0) day.sales = round2(day.sales + figures.sales);
}

export function buildStoreReport(
  rows: Array<{ type: string; createdAt: Date; payloadJson?: unknown }>,
  range: { from: string; to: string; label: string; period: ReportPeriod },
  meta: { storeId: string; storeName: string; timeZone: string; gallonRate?: number | null },
): StoreReport {
  const byDay = new Map(eachDay(range.from, range.to).map((day) => [day, emptyDay(day)]));
  const vendors = new Map<string, ReportVendor>();
  let invoiceCount = 0;

  const inRange = rows.filter((row) => {
    const day = businessDayOfRow(row, meta.timeZone);
    return day >= range.from && day <= range.to && byDay.has(day);
  });

  const salesByDay = new Map<string, typeof inRange>();
  for (const row of inRange) {
    const payload = payloadOf(row);
    if (row.type !== 'STORE_SALES' && payload._kind !== 'daily_close') continue;
    const key = businessDayOfRow(row, meta.timeZone);
    const list = salesByDay.get(key) ?? [];
    list.push(row);
    salesByDay.set(key, list);
  }
  for (const [key, list] of salesByDay) {
    const day = byDay.get(key);
    if (!day) continue;
    for (const row of pickDaySalesRows(list.map((item) => ({ ...item, payload: payloadOf(item) })))) {
      addClose(day, payloadOf(row));
    }
  }

  for (const row of inRange) {
    const day = byDay.get(businessDayOfRow(row, meta.timeZone));
    if (!day) continue;
    const payload = payloadOf(row);
    if (row.type === 'FUEL_SALES' && payload._kind !== 'daily_close') {
      addFuelOnly(day, payload);
      continue;
    }
    if (row.type === 'PAID_OUT') {
      const amount = num(payload.amount) ?? 0;
      if (amount > 0) {
        day.expenses = round2(day.expenses + amount);
        if (payload._kind === 'expense') day.overhead = round2(day.overhead + amount);
      }
      continue;
    }
    if ((row.type === 'INVOICE_EXPENSE' || payload._kind === 'invoice') && payload._kind !== 'invoice_payment') {
      const invoice = invoiceFromPayload(payload);
      const amount = invoice?.total ?? num(payload.amount) ?? 0;
      if (amount <= 0) continue;
      day.buying = round2(day.buying + amount);
      invoiceCount += 1;
      const vendor = (invoice?.vendorName ?? String(payload.vendor ?? 'vendor')).trim() || 'vendor';
      const current = vendors.get(vendor) ?? { vendor, amount: 0, count: 0 };
      current.amount = round2(current.amount + amount);
      current.count += 1;
      vendors.set(vendor, current);
      continue;
    }
    if (payload._kind === 'deposit_receipt' && day.deposits === 0) {
      const amount = num(payload.amount);
      if (amount != null) day.deposits = round2(day.deposits + amount);
    }
  }

  const days = [...byDay.values()];
  const rate = meta.gallonRate != null && meta.gallonRate > 0 ? meta.gallonRate : null;
  if (rate) {
    for (const day of days) {
      if (day.gallons > 0) {
        day.commission = round2(day.gallons * rate);
        day.sales = round2(day.card + day.cash);
      }
    }
  }
  const totals = days.reduce(
    (sum, day) => ({
      sales: round2(sum.sales + day.sales),
      cash: round2(sum.cash + day.cash),
      card: round2(sum.card + day.card),
      fuel: round2(sum.fuel + day.fuel),
      gallons: round2(sum.gallons + day.gallons),
      commission: round2(sum.commission + day.commission),
      buying: round2(sum.buying + day.buying),
      expenses: round2(sum.expenses + day.expenses),
      overhead: round2(sum.overhead + day.overhead),
      deposits: round2(sum.deposits + day.deposits),
      standing: 0,
      closes: sum.closes + day.closes,
      invoices: invoiceCount,
      missingCloses: sum.missingCloses + (day.closes === 0 ? 1 : 0),
    }),
    {
      sales: 0,
      cash: 0,
      card: 0,
      fuel: 0,
      gallons: 0,
      commission: 0,
      buying: 0,
      expenses: 0,
      overhead: 0,
      deposits: 0,
      standing: 0,
      closes: 0,
      invoices: 0,
      missingCloses: 0,
    },
  );
  totals.standing = round2(totals.sales + totals.commission - totals.buying - totals.expenses);
  totals.invoices = invoiceCount;

  const rateText = rate ? ` Fuel commission is ${rate.toFixed(2)} dollars per gallon.` : '';
  return {
    storeId: meta.storeId,
    storeName: meta.storeName,
    from: range.from,
    to: range.to,
    label: range.label,
    period: range.period,
    totals,
    days,
    vendors: [...vendors.values()].sort((a, b) => b.amount - a.amount).slice(0, 8),
    gallonRate: rate,
    note:
      'Sales are store credit plus cash on hand. Gallons stay separate from the dollars.' +
      rateText +
      ' Net income is sales plus commission, minus vendor bills and expenses. Expenses are cash paid from the drawer and any cost recorded in chat. Only posted amounts are included.',
  };
}

export async function loadStoreReport(
  prisma: PrismaClient,
  storeId: string,
  input: { period?: string; from?: string | null; to?: string | null; now?: Date },
): Promise<StoreReport | { error: string; status: number }> {
  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { storeName: true, timezone: true, setupJson: true, profileJson: true },
  });
  if (!store) return { error: 'Store not found', status: 404 };

  const timeZone = store.timezone || 'America/New_York';
  const now = input.now ?? new Date();
  const today = localDateString(now, timeZone);
  const period: ReportPeriod =
    input.period === 'month' || input.period === 'year' || input.period === 'custom' ? input.period : 'week';
  const range = resolveReportRange(period, today, input.from, input.to, storeTypeOf(store.setupJson));
  const createdFrom = localToUtc(addDaysLocal(range.from, -LOOKBACK_DAYS), 0, timeZone);
  const createdTo = localToUtc(addDaysLocal(range.to, 2), 0, timeZone);

  const rows = await prisma.pendingActions.findMany({
    where: {
      storeId,
      status: 'CONFIRMED',
      phoneE164: { not: CUSTOMER_WORK_SENDER },
      createdAt: { gte: createdFrom, lt: createdTo },
    },
    select: { type: true, createdAt: true, payloadJson: true },
    orderBy: { createdAt: 'asc' },
    take: 8000,
  });

  return buildStoreReport(rows, range, {
    storeId,
    storeName: store.storeName,
    timeZone,
    gallonRate: gallonRateForStore(store.storeName, parseStoredProfile(store.profileJson).gallonCommission),
  });
}

export function fallbackReportInsights(report: StoreReport): { insights: string[]; recommendations: string[] } {
  const t = report.totals;
  const insights: string[] = [];
  const recommendations: string[] = [];
  const money = (n: number) => `$${n.toFixed(2)}`;

  if (t.sales === 0 && t.buying === 0 && t.expenses === 0) {
    insights.push(`No confirmed closes, invoices, or paid-outs between ${report.from} and ${report.to}.`);
    recommendations.push('Ask the shift to send the daily close on WhatsApp so this report has numbers to stand on.');
    return { insights, recommendations };
  }

  insights.push(
    `Sales ${money(t.sales)}, vendor bills ${money(t.buying)}, expenses ${money(t.expenses)}${t.overhead ? ` (recorded costs ${money(t.overhead)})` : ''}. Net income ${money(t.standing)}.`,
  );
  if (t.deposits > 0) insights.push(`Deposit on the close: ${money(t.deposits)}.`);
  if (t.gallons > 0) insights.push(`${t.gallons.toFixed(0)} gallons${t.commission ? `, commission ${money(t.commission)}` : ''}.`);
  else if (t.fuel > 0) insights.push(`Fuel on the close: ${money(t.fuel)}.`);
  if (report.vendors[0]) {
    insights.push(`Largest invoice vendor is ${report.vendors[0].vendor} at ${money(report.vendors[0].amount)}.`);
  }
  if (t.missingCloses > 0) {
    insights.push(`${t.missingCloses} day${t.missingCloses === 1 ? '' : 's'} in this window have no close.`);
    recommendations.push('Get the missing closes posted so the week is complete.');
  }
  if (t.buying > t.sales && t.sales > 0) {
    recommendations.push('Buying ran ahead of posted sales — check invoices against the close photos.');
  } else if (t.standing > 0) {
    recommendations.push('Keep sending the same close, invoices, and paid-outs; the graph follows those confirmed rows.');
  }
  if (recommendations.length === 0) {
    recommendations.push('Net income uses only amounts already posted: closes, vendor bills, till cash, and recorded costs.');
  }
  return { insights, recommendations };
}

export async function aiReportInsights(
  report: StoreReport,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ insights: string[]; recommendations: string[] }> {
  const fallback = fallbackReportInsights(report);
  const apiKey = env.OPENAI_API_KEY?.trim();
  const model = env.OPENAI_MODEL?.trim() || env.OPENAI_TEXT_MODEL?.trim();
  if (!apiKey || !model) return fallback;

  try {
    const OpenAI = (await import('openai')).default;
    const openai = new OpenAI({ apiKey });
    const t = report.totals;
    const response = await openai.chat.completions.create({
      model,
      temperature: 0.3,
      max_tokens: 500,
      messages: [
        {
          role: 'system',
          content:
            'You are looking at a small-business P&L from posted numbers. Net income is sales minus vendor bills minus expenses. Use only the numbers given. Do not invent sales, bills, or costs. Return JSON only: {"insights":[string],"recommendations":[string]} with 2-3 of each.',
        },
        {
          role: 'user',
          content: JSON.stringify({
            store: report.storeName,
            period: report.label,
            from: report.from,
            to: report.to,
            totals: t,
            topVendors: report.vendors.slice(0, 5),
            busiestDays: [...report.days].sort((a, b) => b.sales - a.sales).slice(0, 3).map((d) => ({ day: d.day, sales: d.sales, buying: d.buying })),
            note: report.note,
          }),
        },
      ],
    });
    const text = response.choices[0]?.message?.content || '';
    const match = text.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : text) as { insights?: unknown; recommendations?: unknown };
    const insights = Array.isArray(parsed.insights) ? parsed.insights.filter((x) => typeof x === 'string') : [];
    const recommendations = Array.isArray(parsed.recommendations)
      ? parsed.recommendations.filter((x) => typeof x === 'string')
      : [];
    if (insights.length === 0) return fallback;
    return {
      insights: insights.slice(0, 4),
      recommendations: (recommendations.length ? recommendations : fallback.recommendations).slice(0, 4),
    };
  } catch {
    return fallback;
  }
}
