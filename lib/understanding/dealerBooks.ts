/**
 * Dealer books for a fuel store.
 *
 * Money taken in is store credit plus the cash on hand (Cash Acceptor Cash).
 * Gallons are volume, not dollars. Commission is gallons times the store's rate.
 * Cash Acceptor Cash is the cash sale. The inside store sale (non-fuel paid in cash)
 * is taken off it, and what remains is the fuel cash deposit, after any payout.
 * Net income is the inside sale plus commission, minus bills and expenses.
 * Fuel pump dollars are not the dealer's income.
 */

export interface DealerCloseInput {
  /** Notebook / POS store credit (inside card). */
  credit: number;
  /** Cash Acceptor Cash when the tender page is present, otherwise notebook store cash. */
  cashOnHand: number;
  /** Notebook store-cash column when it is separate from the acceptor. */
  insideCash?: number | null;
  gallons: number;
  /** Salary, vendor, or other cash that left the drawer. */
  paidFromCash: number;
  /** Dollars per gallon. Denville 0.15, Rockaway 0.16 unless the store saved its own rate. */
  perGallon: number | null;
}

export interface DealerDay {
  credit: number;
  cashOnHand: number;
  insideCash: number;
  /** Credit + cash on hand. */
  sales: number;
  gallons: number;
  commission: number;
  paidFromCash: number;
  /** Cash Acceptor Cash minus the inside store cash sale, then minus payouts. */
  deposit: number;
  /** Inside merchandise (credit + inside cash) plus commission. */
  income: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function numOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Inside-shop cash. A typed close stores it on cash. When a tender page is filed
 * beside it, cash is the acceptor and inside_cash is the shop cash.
 */
export function storeCashFromPayload(payload: Record<string, unknown>): number | null {
  const inside = numOrNull(payload.inside_cash);
  if (inside != null) return round2(inside);
  const text = asRecord(payload.text_report);
  const typed = text ? numOrNull(text.cashSales) : null;
  if (typed != null) return round2(typed);
  const cash = numOrNull(payload.cash);
  return cash == null ? null : round2(cash);
}

/** Inside-shop card. A typed close stores it on card. */
export function storeCreditFromPayload(payload: Record<string, unknown>): number | null {
  const marked = numOrNull(payload.inside_credit);
  if (marked != null) return round2(marked);
  const text = asRecord(payload.text_report);
  const typed = text ? numOrNull(text.cardSales) : null;
  if (typed != null) return round2(typed);
  const card = numOrNull(payload.card);
  return card == null ? null : round2(card);
}

function payoutTotal(payload: Record<string, unknown>): number {
  const report = asRecord(payload.report);
  const raw = report?.payouts;
  if (!Array.isArray(raw)) return 0;
  return round2(
    raw.reduce((sum, item) => {
      const row = asRecord(item);
      return sum + (row ? numOrNull(row.amount) ?? 0 : 0);
    }, 0),
  );
}

export interface ListedSale {
  gallons: number | null;
  credit: number | null;
  cash: number | null;
  storeCash: number | null;
  storeCredit: number | null;
  /** Acceptor minus store cash minus payouts, when those are separate. Otherwise the deposit on the sale. */
  deposit: number | null;
}

/** The sales row: gallons, credit, cash, store cash, store credit, and the deposit. */
export function listedSale(payload: Record<string, unknown>): ListedSale {
  const storeCash = storeCashFromPayload(payload);
  const cash = numOrNull(payload.cash);
  const credit = numOrNull(payload.card);
  const report = asRecord(payload.report);
  const gallonsRaw = numOrNull(payload.gallons) ?? (report ? numOrNull(report.fuelGallons) : null);
  const separateCash = cash != null && storeCash != null && Math.abs(cash - storeCash) > 0.009;
  const savedDeposit = numOrNull(payload.deposit);
  const deposit = separateCash
    ? round2(cash - storeCash - payoutTotal(payload))
    : savedDeposit == null
      ? null
      : round2(savedDeposit);
  return {
    gallons: gallonsRaw != null && gallonsRaw > 0 ? round2(gallonsRaw) : null,
    credit: credit == null ? null : round2(credit),
    cash: cash == null ? null : round2(cash),
    storeCash,
    storeCredit: storeCreditFromPayload(payload),
    deposit,
  };
}

/** Commission is gallons times the store rate. Days with no volume have none. */
export function commissionForClose(payload: Record<string, unknown>, perGallon: number | null): number | null {
  if (perGallon == null || !(perGallon > 0)) return null;
  const report = asRecord(payload.report);
  const gallons = numOrNull(payload.gallons) ?? (report ? numOrNull(report.fuelGallons) : null);
  if (gallons == null || gallons <= 0) return null;
  return round2(gallons * perGallon);
}

function money(n: number): number {
  return Number.isFinite(n) ? n : 0;
}

/** Dollars per gallon saved on the store. Blank means no commission. The name is not a rate. */
export function gallonRateForStore(_storeName: string, configured: number | null | undefined): number | null {
  if (configured != null && Number.isFinite(configured) && configured > 0 && configured <= 5) return configured;
  return null;
}

export function bookDealerClose(input: DealerCloseInput): DealerDay {
  const credit = money(input.credit);
  const cashOnHand = money(input.cashOnHand);
  const insideKnown = input.insideCash != null && Number.isFinite(input.insideCash);
  const insideCash = insideKnown ? input.insideCash! : 0;
  const gallons = money(input.gallons);
  const paidFromCash = money(input.paidFromCash);
  const perGallon = input.perGallon != null && input.perGallon > 0 ? input.perGallon : 0;
  const sales = round2(credit + cashOnHand);
  const commission = round2(gallons * perGallon);
  return {
    credit: round2(credit),
    cashOnHand: round2(cashOnHand),
    insideCash: round2(insideCash),
    sales,
    gallons: round2(gallons),
    commission,
    paidFromCash: round2(paidFromCash),
    deposit: round2(cashOnHand - insideCash - paidFromCash),
    income: round2(credit + insideCash + commission),
  };
}

/** Net income for a stretch of days: inside sales + commission − vendor bills − expenses. */
export function dealerNetIncome(input: {
  credit: number;
  insideCash: number;
  commission: number;
  buying: number;
  expenses: number;
}): number {
  return round2(money(input.credit) + money(input.insideCash) + money(input.commission) - money(input.buying) - money(input.expenses));
}
