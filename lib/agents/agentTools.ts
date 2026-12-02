/**
 * Tools the chat agent can call. Each one reads confirmed data through code — the model never
 * touches the database — and returns compact JSON the model reasons over.
 */

import type { PrismaClient } from '@prisma/client';
import { loadStoreReport, type StoreReport } from '../storeReport';
import { addDaysLocal, localDateString } from '../tasks/time';
import { evaluateArithmetic } from './calc';
import { GROUP_KEYS, RECORD_SETS, queryRecords } from './records';
import { loadToolFacts } from './tools/loaders';
import { toolsForSupervisor, type CrewToolId, type ToolSlots } from './tools/catalog';
import type { VerticalPack } from './packs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RESULT_CHARS = 7000;

export type AgentToolName =
  | 'get_sales_report'
  | 'query_records'
  | 'get_open_invoices'
  | 'get_today_followups'
  | 'list_connectors'
  | 'list_gmail_rules'
  | 'create_gmail_rule'
  | 'calculate'
  | 'not_a_question';

export type AgentToolDef = {
  type: 'function';
  function: { name: AgentToolName; description: string; parameters: Record<string, unknown> };
};

/** Which catalog tool gates each agent tool (packs and Books enrollment still apply). */
const GATE: Record<AgentToolName, CrewToolId | null> = {
  get_sales_report: 'standing_report',
  query_records: null,
  get_open_invoices: 'open_invoices',
  get_today_followups: 'ops_today',
  list_connectors: 'list_connectors',
  list_gmail_rules: 'list_gmail_rules',
  create_gmail_rule: 'create_gmail_rule',
  calculate: null,
  not_a_question: null,
};

const dateRange = {
  from: { type: 'string', description: 'First day, YYYY-MM-DD (store local date).' },
  to: { type: 'string', description: 'Last day, YYYY-MM-DD (inclusive). Same as from for a single day.' },
};

const DEFS: AgentToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'get_sales_report',
      description:
        'Confirmed books for any date range up to 92 days: sales, cash, card, gas, buying (vendor invoices), till expenses, deposits, standing (sales − buying − expenses), per-day rows, days missing a close, and the most recent confirmed close. Use for one day (from = to), a week, a whole month (e.g. November = 11/01–11/30), month-end financials, or comparisons (call once per period).',
      parameters: { type: 'object', properties: dateRange, required: ['from', 'to'], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_records',
      description: [
        "Read any of the store's confirmed records for a date range (up to 366 days), filter them, and group them. Returns totals and per-group sums computed in code, plus the rows. Use it for anything the summary report does not answer directly: a vendor's history, best/worst days, weekday patterns, who worked when, overdue tasks, inspection scores, what was ordered.",
        'Record sets (fields):',
        '• closes — one row per day with a confirmed close (date, sales, inside, cash, card, gas, gallons, deposit, paidOuts, buying).',
        '• bills — vendor invoices, filed on the day they were sent (date, vendor, invoiceNumber, printedDate, total, paid, open, dueDate, status open|paid).',
        '• paid_outs — cash paid out of the till (date, label, vendor, amount, source).',
        '• deposits — bank deposits written on closes or from deposit slips (date, amount, source, bank).',
        '• orders — restock / order lists (date, vendor, lines, items).',
        '• shifts — scheduled shifts, hours only, never pay (date, employee, start, end, hours).',
        '• tasks — checklist tasks (date, title, category, status open|done|missed, dueTime, doneLate, outcome, reading, issue).',
        '• inspections — inspection visits (date, percent, earned, possible, findings, topFindings).',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          record: { type: 'string', enum: [...RECORD_SETS] },
          ...dateRange,
          vendor: { type: 'string', description: 'Vendor (or paid-out label) contains this.' },
          contains: { type: 'string', description: 'Any text field contains this (task title, employee, item, …).' },
          status: { type: 'string', description: 'bills: open | paid. tasks: open | done | missed.' },
          group_by: { type: 'string', enum: [...GROUP_KEYS], description: 'Sum and count per group.' },
          sort: { type: 'string', description: 'Field and direction, e.g. "sales desc" or "date asc".' },
          limit: { type: 'number', description: 'Rows to return (default 40, max 100). Totals and groups always cover every row.' },
        },
        required: ['record', 'from', 'to'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_open_invoices',
      description: 'Vendor bills still owed right now (remaining balance and due date), optionally for one vendor.',
      parameters: {
        type: 'object',
        properties: { vendor: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_today_followups',
      description:
        'What needs attention now: open or overdue tasks, bills due soon, who is on today, a missing close for yesterday.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_connectors',
      description: 'Which connectors are set up for this business (Gmail, WhatsApp group, task alerts) and what is missing.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_gmail_rules',
      description: 'The Gmail alert rules: who it is from, what it contains, and where alerts go (DM, group, or both).',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_gmail_rule',
      description:
        'Add a Gmail alert rule. Needs a sender (address or domain) and/or words the email contains. Only call when the owner clearly asked to add one and gave at least one of them; otherwise ask first. Connecting Gmail itself happens in the app.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Sender address or domain.' },
          contains: { type: 'string', description: 'Words the subject or body contains.' },
          label: { type: 'string', description: 'Short name for the rule.' },
          route: { type: 'string', enum: ['dm', 'group', 'both'], description: 'Where alerts go. Default dm.' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculate',
      description:
        'Do arithmetic on figures from tool results: differences, totals across periods, averages per day, percent change ((new - old) / old * 100). Numbers, + - * / and parentheses only. Use this for every derived amount instead of doing math yourself; call it once per figure you need.',
      parameters: {
        type: 'object',
        properties: {
          expression: { type: 'string', description: 'e.g. "3924.40 - 2350.00" or "(3924.40 - 2350) / 2350 * 100"' },
          label: { type: 'string', description: 'What the result means, e.g. "November minus October sales".' },
        },
        required: ['expression'],
        additionalProperties: false,
      },
    },
  },
];

const NOT_A_QUESTION: AgentToolDef = {
  type: 'function',
  function: {
    name: 'not_a_question',
    description:
      'The message is staff posting data (a close, invoice amounts, OK / FIX / CANCEL), not a question to you. Call this alone and write nothing else.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

export function agentToolDefs(opts: {
  booksEnrolled: boolean;
  pack?: VerticalPack | null;
  channel: 'web' | 'whatsapp';
}): AgentToolDef[] {
  const allowed = new Set(toolsForSupervisor({ booksEnrolled: opts.booksEnrolled, pack: opts.pack }).map((t) => t.id));
  allowed.add('ops_today');
  const defs = DEFS.filter((d) => {
    const gate = GATE[d.function.name];
    return gate === null || allowed.has(gate);
  });
  return opts.channel === 'whatsapp' ? [...defs, NOT_A_QUESTION] : defs;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isoArg(value: unknown): string | null {
  const s = str(value);
  return s && ISO.test(s) ? s : null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Most recent day with a confirmed close, looking back up to ~3 months from `to`. */
async function lastCloseOnOrBefore(prisma: PrismaClient, storeId: string, report: StoreReport): Promise<string | null> {
  const inRange = report.days.filter((d) => d.closes > 0).map((d) => d.day).sort();
  if (inRange.length) return inRange[inRange.length - 1];
  const back = await loadStoreReport(prisma, storeId, {
    period: 'custom',
    from: addDaysLocal(report.from, -90),
    to: addDaysLocal(report.from, -1),
  });
  if ('error' in back) return null;
  const earlier = back.days.filter((d) => d.closes > 0).map((d) => d.day).sort();
  return earlier.length ? earlier[earlier.length - 1] : null;
}

async function salesReport(prisma: PrismaClient, storeId: string, args: Record<string, unknown>) {
  const from = isoArg(args.from);
  const to = isoArg(args.to) ?? from;
  if (!from || !to) return { error: 'from and to must be YYYY-MM-DD' };
  const report = await loadStoreReport(prisma, storeId, { period: 'custom', from, to });
  if ('error' in report) return { error: report.error };
  const withClose = report.days.filter((d) => d.closes > 0);
  const missing = report.days.filter((d) => d.closes === 0).map((d) => d.day);
  return {
    store: report.storeName,
    from: report.from,
    to: report.to,
    daysInRange: report.days.length,
    daysWithClose: withClose.length,
    totals: { ...report.totals, closeReports: report.totals.closes, closes: undefined },
    days: withClose.slice(-31).map((d) => ({
      day: d.day,
      sales: d.sales,
      cash: d.cash,
      card: d.card,
      gas: d.fuel,
      buying: d.buying,
      expenses: d.expenses,
      deposits: d.deposits,
    })),
    daysMissingClose: missing.length > 31 ? { count: missing.length, first: missing[0], last: missing[missing.length - 1] } : missing,
    lastConfirmedClose: await lastCloseOnOrBefore(prisma, storeId, report),
    topVendors: report.vendors.slice(0, 5).map((v) => ({ vendor: v.vendor, amount: round2(v.amount), invoices: v.count })),
    note: report.note,
  };
}

export type ToolRunResult = {
  /** JSON-able data handed back to the model. */
  data: unknown;
  /** Catalog id + slots, so a later short follow-up can reuse it on the legacy path. */
  lastAsk?: { toolId: CrewToolId; slots: ToolSlots } | null;
  skip?: boolean;
};

/** Figures already seen this turn (cents), so derived math can only start from real data. */
export type ToolContext = { allowedCents: Set<number> };

export type AgentToolExecutor = (
  name: string,
  args: Record<string, unknown>,
  context?: ToolContext
) => Promise<ToolRunResult>;

/** Operands that are not tool figures; small whole numbers (day counts, 100 for percent) are fine. */
export function untrustedOperands(expression: string, allowedCents: Set<number>): string[] {
  const cleaned = expression.replace(/\$/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const bad: string[] = [];
  for (const raw of cleaned.match(/\d+(?:\.\d+)?%?/g) || []) {
    const n = Number(raw.replace('%', ''));
    if (Number.isInteger(n) && n <= 366) continue;
    if (allowedCents.has(Math.round(n * 100))) continue;
    bad.push(raw);
  }
  return bad;
}

export function createToolExecutor(
  prisma: PrismaClient,
  store: { storeId: string; storeName: string; timeZone?: string; booksEnrolled?: boolean },
  question: string
): AgentToolExecutor {
  const { storeId, storeName } = store;
  const timeZone = store.timeZone || 'America/New_York';
  const booksEnrolled = store.booksEnrolled !== false;
  const facts = async (toolId: CrewToolId, slots: ToolSlots = {}) => {
    const loaded = await loadToolFacts(prisma, storeId, storeName, question, toolId, slots);
    if ('kind' in loaded) return loaded.kind === 'clarify' ? { note: loaded.message } : {};
    return loaded.facts;
  };

  return async (name, args, context) => {
    switch (name as AgentToolName) {
      case 'get_sales_report': {
        const from = isoArg(args.from);
        const to = isoArg(args.to) ?? from;
        return {
          data: await salesReport(prisma, storeId, args),
          lastAsk: from && to ? { toolId: 'standing_report', slots: { period: 'custom', from, to } } : null,
        };
      }
      case 'query_records':
        try {
          return { data: await queryRecords(prisma, { storeId, timeZone, booksEnrolled }, args) };
        } catch (error) {
          return { data: { error: error instanceof Error ? error.message : 'Could not read records' } };
        }
      case 'get_open_invoices': {
        const slots: ToolSlots = { vendor: str(args.vendor) };
        return { data: await facts('open_invoices', slots), lastAsk: { toolId: 'open_invoices', slots } };
      }
      case 'get_today_followups':
        return { data: await facts('ops_today') };
      case 'list_connectors':
        return { data: await facts('list_connectors') };
      case 'list_gmail_rules':
        return { data: await facts('list_gmail_rules') };
      case 'create_gmail_rule': {
        const route = args.route === 'group' || args.route === 'both' ? args.route : 'dm';
        return {
          data: await facts('create_gmail_rule', {
            ruleFrom: str(args.from),
            ruleContains: str(args.contains),
            ruleLabel: str(args.label),
            route,
          }),
        };
      }
      case 'calculate': {
        const expression = str(args.expression);
        if (!expression) return { data: { error: 'expression is required' } };
        const untrusted = context ? untrustedOperands(expression, context.allowedCents) : [];
        if (untrusted.length) {
          return {
            data: {
              error: `These numbers are not in any tool result: ${untrusted.join(', ')}. Fetch the figures with a data tool first.`,
              expression,
            },
          };
        }
        try {
          return { data: { label: str(args.label), expression, result: round2(evaluateArithmetic(expression)) } };
        } catch (error) {
          return { data: { error: error instanceof Error ? error.message : 'Could not calculate', expression } };
        }
      }
      case 'not_a_question':
        return { data: { ok: true }, skip: true };
      default:
        return { data: { error: `Unknown tool ${name}` } };
    }
  };
}

/** One line per data source: how much confirmed data exists and for which dates. Never throws. */
export async function loadDataCoverage(prisma: PrismaClient, storeId: string, timeZone: string): Promise<string> {
  const span = async (type: 'STORE_SALES' | 'INVOICE_EXPENSE', label: string) => {
    const agg = await prisma.pendingActions.aggregate({
      where: { storeId, status: 'CONFIRMED', type },
      _count: { _all: true },
      _min: { createdAt: true },
      _max: { createdAt: true },
    });
    const count = agg._count._all;
    if (!count || !agg._min.createdAt || !agg._max.createdAt) return `${label}: none on file yet.`;
    return `${label}: ${count} on file, first ${localDateString(agg._min.createdAt, timeZone)}, latest ${localDateString(agg._max.createdAt, timeZone)} (dates they were sent).`;
  };
  try {
    return [await span('STORE_SALES', 'Confirmed closes'), await span('INVOICE_EXPENSE', 'Vendor invoices')].join('\n');
  } catch {
    return '';
  }
}

export function serializeToolResult(data: unknown): string {
  const text = JSON.stringify(data ?? null);
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}…(truncated)` : text;
}
