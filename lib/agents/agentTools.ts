/**
 * Tools the chat agent can call. Each one reads confirmed data through code — the model never
 * touches the database — and returns compact JSON the model reasons over.
 */

import type { PrismaClient } from '@prisma/client';
import { loadStoreReport, type StoreReport } from '../storeReport';
import { addDaysLocal, localDateString } from '../tasks/time';
import { evaluateArithmetic } from './calc';
import { GROUP_KEYS, RECORD_SETS, queryRecords } from './records';
import { TASK_CATEGORY_IDS, getPriorities, listTasks, saveTask, setPriorities, setShift, setTaskAlerts } from './setupTools';
import { answerLabelMessage } from '../tasks/productLabels';
import {
  changeIdOf,
  listPeople,
  planFixEntry,
  planRecordExpense,
  planRemovePerson,
  planSavePerson,
  settleTaskRun,
  type ChatActor,
  type PlannedChange,
} from './changeTools';
import { logApp } from '../requestLog';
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
  | 'set_shift'
  | 'list_tasks'
  | 'save_task'
  | 'record_product_label'
  | 'list_product_labels'
  | 'set_task_alerts'
  | 'get_priorities'
  | 'set_priorities'
  | 'fix_entry'
  | 'record_expense'
  | 'list_people'
  | 'save_person'
  | 'remove_person'
  | 'settle_task'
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
  set_shift: null,
  list_tasks: null,
  save_task: null,
  record_product_label: null,
  list_product_labels: null,
  set_task_alerts: null,
  get_priorities: null,
  set_priorities: null,
  fix_entry: 'standing_report',
  record_expense: 'standing_report',
  list_people: null,
  save_person: null,
  remove_person: null,
  settle_task: null,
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
        'Confirmed books for a date range, including year to date (from January 1): sales (credit + cash on hand), gallons, commission, buying (vendor bills), expenses, deposits, and net income (sales + commission − bills − expenses). Use for how the business did, profit, commission, or net income.',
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
        'What needs attention now: overdue tasks, bills due soon, who is on today, a missing close for yesterday, drafts waiting for OK (waitingForOk), and saved entries flagged for review (flagged). List waitingForOk when they ask what is waiting for OK. List flagged when they ask what is flagged. An empty checklist is not “nothing waiting”.',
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
      name: 'set_shift',
      description:
        'Add, change or remove one person\'s shift on one day in the staff schedule (hours only). Other shifts that week are kept. Use the name as the owner wrote it; check query_records shifts first if the name may already exist with a different spelling. Saves immediately; only posts the updated week to the store WhatsApp when the owner asked for that.',
      parameters: {
        type: 'object',
        properties: {
          employee: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD (store local date).' },
          start: { type: 'string', description: '24h HH:MM, e.g. 08:00.' },
          end: { type: 'string', description: '24h HH:MM, e.g. 14:00. Past midnight is fine (e.g. 22:00 to 06:00).' },
          remove: { type: 'boolean', description: 'true to delete that day\'s shift.' },
          post_to_whatsapp: { type: 'boolean', description: 'Send the updated week to the store WhatsApp. Default false.' },
        },
        required: ['employee', 'date'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_tasks',
      description:
        'The store\'s checklist tasks with their id, schedule, proof type, escalation settings, whether each is active, and whether WhatsApp task alerts are on. Each scheduled occurrence alerts once. Call before changing a task so you have its id.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_task',
      description: [
        'Create a checklist task, or change an existing one (pass its id from list_tasks and only the fields to change). Pause or resume a task with active=false/true. Saves immediately.',
        'Times are 24h HH:MM in store time. Days of week: 0=Sunday … 6=Saturday.',
        'frequency: weekly (daysOfWeek, default every day) | interval (every intervalDays days) | monthly (monthDays) | once (anchorDate).',
        'Alert once per scheduled occurrence. Missing proof does not trigger reminders. Only set repeatEveryMinutes with startTime and endTime when the user explicitly asks for multiple scheduled occurrences during the day.',
        'evidence = proof staff send: photo | text | either | none. escalateAfterMinutes = escalation threshold (10–1440 minutes); only critical 7-Eleven tasks and label checks notify managers.',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing task id to change. Leave out to create a new task.' },
          title: { type: 'string' },
          instructions: { type: 'string' },
          category: { type: 'string', enum: [...TASK_CATEGORY_IDS] },
          startTime: { type: 'string' },
          endTime: { type: 'string' },
          repeatEveryMinutes: { type: 'number' },
          frequency: { type: 'string', enum: ['weekly', 'interval', 'monthly', 'once'] },
          daysOfWeek: { type: 'array', items: { type: 'number' } },
          intervalDays: { type: 'number' },
          monthDays: { type: 'array', items: { type: 'number' } },
          anchorDate: { type: 'string', description: 'YYYY-MM-DD' },
          evidence: { type: 'string', enum: ['photo', 'text', 'either', 'none'] },
          photoCheck: { type: 'string', description: 'What a proof photo must show; AI checks it.' },
          escalateAfterMinutes: { type: 'number' },
          lateAfterMinutes: { type: 'number' },
          active: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'record_product_label',
      description:
        'Save a product date label. Enjoy by, use by, expire by, best by, and sell by all count; the Prepared time does not. The flavor name is the product: the same name updates that date, and a new name is added. The reminder is 9:00pm the night before, so the date can be updated. Works for any product, known or not.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Flavor or product name printed on the sticker, such as Franke gallon milk or Chili bag.' },
          expires_on: { type: 'string', description: 'Enjoy by, use by, or expire by date. YYYY-MM-DD or a date like 12/18. Not the Prepared time.' },
        },
        required: ['name', 'expires_on'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_product_labels',
      description: 'Dated product labels still ahead, and which ones expire today.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_priorities',
      description:
        'Read what this business uses: inspection, daily finances, email alerts, schedules, and how the daily brief follows them. Call this for “what’s set up”, “priorities”, or “daily brief”.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_priorities',
      description:
        'Turn inspection, daily finances (closes and invoices), email alerts, or schedules on or off. Pass only the switches to change. Inspection’s checklist applies only to a 7-Eleven; other businesses keep their tasks. The daily brief in chat follows these switches. Saves immediately.',
      parameters: {
        type: 'object',
        properties: {
          inspection: { type: 'boolean' },
          finances: { type: 'boolean' },
          emailAlerts: { type: 'boolean' },
          schedules: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_task_alerts',
      description: 'Turn WhatsApp task alerts (due tasks and reminders sent to staff) on or off for the whole business.',
      parameters: {
        type: 'object',
        properties: { enabled: { type: 'boolean' } },
        required: ['enabled'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'record_expense',
      description: [
        'Post one named cost onto Expenses so it reduces net income. Use the name they said as category (rent, electric, insurance, trash, payroll, or anything else). This is not a vendor invoice and not till cash from the daily close.',
        'Pass category, amount, optional description, and optional date YYYY-MM-DD (defaults to today). One cost per call. Do not turn hours into pay; only post a dollar amount they stated.',
        'The first call returns a preview and change_id and saves nothing. After the owner says yes or presses Save, call again with the same arguments plus confirm=<change_id>. Never say it is posted unless saved is true.',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', description: 'The cost name they said, such as Rent or Electric.' },
          amount: { type: 'number' },
          description: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD. Defaults to today in the store timezone.' },
          confirm: { type: 'string', description: 'change_id from the preview, only after the owner said yes.' },
        },
        required: ['category', 'amount'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fix_entry',
      description: [
        'Correct a confirmed entry — a vendor bill/invoice, a day\'s close, or a deposit slip — with the same fields as WhatsApp FIX. Find the entry first: query_records rows carry entryId; for a close you can pass close_date instead.',
        'Bill fields: paid (amount paid so far; the full total marks it paid), remaining (still owed), total, vendor, date (the date printed on the invoice, MM/DD), due (MM/DD), method (how the remaining will be paid). Pass paid_by with paid: cash (from the till), check or other — ask if they did not say.',
        'When a payment was made is not stored: never change date or due because of a payment date; change only what the owner says is wrong.',
        'Close fields: cash, card, total (day total), total_inside, gas, gallons, deposit, date. Deposit slip fields: total, date.',
        'The first call returns a preview and change_id and saves nothing. Show the owner the before → after and ask them to reply yes. Only after they say yes, call again with the same arguments plus confirm=<change_id>.',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          entry_id: { type: 'string', description: 'entryId from query_records.' },
          close_date: { type: 'string', description: 'YYYY-MM-DD, to correct that day\'s close without an entryId.' },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              properties: { field: { type: 'string' }, value: { type: 'string' } },
              required: ['field', 'value'],
              additionalProperties: false,
            },
          },
          paid_by: { type: 'string', enum: ['cash', 'check', 'other'] },
          confirm: { type: 'string', description: 'change_id from the preview, only after the owner said yes.' },
        },
        required: ['changes'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_people',
      description: 'People on the store\'s WhatsApp (id, name, role OWNER/MANAGER/STAFF, last four digits of the phone). Call before changing or removing someone.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_person',
      description:
        'Add a person to the store\'s WhatsApp (phone required, role defaults to STAFF; they get a welcome message), or change an existing person\'s name, phone or role (pass id from list_people). Returns a preview and change_id first; call again with confirm=<change_id> only after the owner says yes.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          phone: { type: 'string', description: 'With area code, e.g. 732-555-0100 or +17325550100.' },
          role: { type: 'string', enum: ['OWNER', 'MANAGER', 'STAFF'] },
          confirm: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_person',
      description: 'Remove a person from the store\'s WhatsApp (id from list_people). Preview first; confirm=<change_id> only after the owner says yes.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' }, confirm: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'settle_task',
      description:
        'For one task on the Due list (runId from query_records record=tasks): dismiss = clear it without counting it as missed; accept_photo = mark it done with the photo staff sent. Saves immediately.',
      parameters: {
        type: 'object',
        properties: { run_id: { type: 'string' }, action: { type: 'string', enum: ['dismiss', 'accept_photo'] } },
        required: ['run_id', 'action'],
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
      gallons: d.gallons,
      commission: d.commission,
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

/** change_ids the owner was shown in the previous reply; their "yes" can only approve one of these. */
export function previewedChangeIds(history: Array<{ role: string; data?: string }>): Set<string> {
  const last = [...history].reverse().find((t) => t.role === 'assistant');
  return new Set([...(last?.data ?? '').matchAll(/"change_id":"([0-9a-f]{10})"/g)].map((m) => m[1]));
}

const YES = /^(y|yes|yeah|yep|yup|ya|ok|okay|sure|confirm(ed)?|do it|go ahead|correct|right|save( it)?|please do|approved?|that'?s right)\b/i;

export function saysYes(question: string): boolean {
  return YES.test(question.trim());
}

/**
 * Money and access changes are previewed first. Saving needs the change_id from that preview, shown
 * in the previous reply, and a "yes" from the owner in this message — the model cannot approve itself.
 */
async function confirmGate(
  tool: string,
  plan: PlannedChange,
  args: Record<string, unknown>,
  approval: { previewed: Set<string>; userSaidYes: boolean },
  audit: Record<string, unknown>
): Promise<unknown> {
  if ('error' in plan) return plan;
  const changeId = changeIdOf(tool, plan.key);
  const confirm = str(args.confirm);
  if (confirm === changeId && approval.previewed.has(changeId) && approval.userSaidYes) {
    const result = await plan.apply();
    logApp('chat.change', { tool, changeId, ok: !('error' in result), ...audit });
    return result;
  }
  return {
    change_id: changeId,
    needs_confirmation: true,
    preview: plan.preview,
    ...(confirm
      ? { note: 'Not saved: the owner has not said yes to this exact change yet. Show this preview and ask again.' }
      : {}),
  };
}

export function createToolExecutor(
  prisma: PrismaClient,
  store: {
    storeId: string;
    storeName: string;
    timeZone?: string;
    booksEnrolled?: boolean;
    /** Who is chatting; team changes are refused without one. */
    actor?: ChatActor | null;
    /** The previous reply's data, to check a "yes" against what was previewed. */
    history?: Array<{ role: string; data?: string }>;
  },
  question: string
): AgentToolExecutor {
  const { storeId, storeName } = store;
  const timeZone = store.timeZone || 'America/New_York';
  const booksEnrolled = store.booksEnrolled !== false;
  const actor = store.actor ?? null;
  const approval = { previewed: previewedChangeIds(store.history ?? []), userSaidYes: saysYes(question) };
  const audit = { storeId, by: actor?.userId ?? null, role: actor?.role ?? null, via: actor?.via ?? null };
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
      case 'record_product_label': {
        const name = str(args.name);
        const expiresOn = str(args.expires_on);
        if (!name || !expiresOn) return { data: { error: 'Need the product name and the date on the label.' } };
        const answer = await answerLabelMessage(prisma, storeId, `${name} expire ${expiresOn}`);
        return { data: { saved: true, answer: answer || 'Send the product and the date on the label.' } };
      }
      case 'list_product_labels': {
        const answer = await answerLabelMessage(prisma, storeId, 'what is expiring');
        return { data: { answer: answer || 'No dated labels are on file.' } };
      }
      case 'set_shift':
      case 'list_tasks':
      case 'save_task':
      case 'set_task_alerts':
      case 'get_priorities':
      case 'set_priorities': {
        const target = { storeId, storeName, timeZone };
        const run = {
          set_shift: setShift,
          list_tasks: listTasks,
          save_task: saveTask,
          set_task_alerts: setTaskAlerts,
          get_priorities: getPriorities,
          set_priorities: setPriorities,
        }[name as 'set_shift' | 'list_tasks' | 'save_task' | 'set_task_alerts' | 'get_priorities' | 'set_priorities'];
        try {
          const result = await run(prisma, target, args);
          if (result && typeof result === 'object' && 'saved' in result) logApp('chat.change', { tool: name, ok: true, ...audit });
          return { data: result };
        } catch (error) {
          return { data: { error: error instanceof Error ? error.message : 'Could not save that' } };
        }
      }
      case 'fix_entry':
      case 'record_expense':
      case 'save_person':
      case 'remove_person': {
        const target = { storeId, storeName, timeZone };
        try {
          const plan =
            name === 'fix_entry'
              ? await planFixEntry(prisma, target, args)
              : name === 'record_expense'
                ? await planRecordExpense(prisma, target, args)
                : name === 'save_person'
                  ? await planSavePerson(prisma, target, actor, args)
                  : await planRemovePerson(prisma, target, actor, args);
          return { data: await confirmGate(name, plan, args, approval, audit) };
        } catch (error) {
          return { data: { error: error instanceof Error ? error.message : 'Could not save that' } };
        }
      }
      case 'list_people':
        return { data: await listPeople(prisma, { storeId, storeName, timeZone }) };
      case 'settle_task':
        try {
          const result = await settleTaskRun(prisma, { storeId, storeName, timeZone }, args);
          if ('saved' in result) logApp('chat.change', { tool: name, ok: true, ...audit });
          return { data: result };
        } catch (error) {
          return { data: { error: error instanceof Error ? error.message : 'Could not save that' } };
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
