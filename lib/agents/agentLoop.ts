/**
 * Shared reasoning loop: the model reads the question and thread, calls data tools as many times
 * as it needs (seeing each result), then answers in its own words. Every dollar amount in the
 * reply must come from a tool result, so it can reason freely without inventing money.
 */

import { addDaysLocal, localDateString } from '../tasks/time';
import { logApp, logAppError, serializeError } from '../requestLog';
import { serializeToolResult, type AgentToolDef, type AgentToolExecutor } from './agentTools';
import type { CrewToolId, ToolSlots } from './tools/catalog';
import { webAgentBrief, type WebAgent } from './expertise';
import type { ChatTurn } from './supervisor';

const MAX_STEPS = 8;

type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type AssistantMessage = { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] };
type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high';
type ToolChoice = 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
type LoopMessage =
  | { role: 'system' | 'user'; content: string }
  | AssistantMessage
  | { role: 'tool'; tool_call_id: string; content: string };

export type AgentChatClient = {
  chat: {
    completions: {
      create(body: {
        model: string;
        messages: LoopMessage[];
        tools: AgentToolDef[];
        tool_choice: ToolChoice;
        temperature?: number;
        max_tokens?: number;
        max_completion_tokens?: number;
        reasoning_effort?: ReasoningEffort;
      }): Promise<{ choices: Array<{ message: { content: string | null; tool_calls?: ToolCall[] } }> }>;
    };
  };
};

export type AgentLoopResult =
  | {
      kind: 'answer';
      answer: string;
      toolsUsed: string[];
      lastAsk: { toolId: CrewToolId; slots: ToolSlots } | null;
      /** Compact record of what was fetched this turn, kept with the reply so follow-ups can build on it. */
      context: string;
    }
  | { kind: 'skip' };

export const DEFAULT_AGENT_MODEL = 'gpt-5.5';

export function agentModel(env: NodeJS.ProcessEnv): string {
  return env.OPENAI_AGENT_MODEL?.trim() || DEFAULT_AGENT_MODEL;
}

/** Used for the rest of a turn when the main model is rate-limited or down; it has its own quota. */
export const DEFAULT_FALLBACK_MODEL = 'gpt-4.1';

export function fallbackModel(env: NodeJS.ProcessEnv): string {
  return env.OPENAI_AGENT_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL;
}

/** Rate limits, overload and timeouts; bad requests and auth errors are not worth a second model. */
export function isBusyError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status === 408 || status === 409 || status === 429 || status >= 500;
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'APIConnectionTimeoutError' || name === 'APIConnectionError' || /timed? ?out|ECONNRESET/i.test(String((error as Error)?.message ?? ''));
}

/** GPT-5 and o-series models reason before answering and take different sampling settings. */
function isReasoningModel(model: string): boolean {
  return /^(gpt-5|o\d)/i.test(model);
}

function samplingFor(model: string, env: NodeJS.ProcessEnv) {
  if (!isReasoningModel(model)) return { temperature: 0.2, max_tokens: 900 };
  const effort = env.OPENAI_AGENT_REASONING?.trim();
  return {
    max_completion_tokens: 6000,
    reasoning_effort: (['none', 'minimal', 'low', 'medium', 'high'].includes(effort ?? '') ? effort : 'none') as ReasoningEffort,
  };
}

function weekdayName(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}

export function buildAgentSystem(input: {
  storeName: string;
  timeZone: string;
  now: Date;
  channel: 'web' | 'whatsapp';
  webAgent?: WebAgent;
  /** What confirmed data exists for this store (from loadDataCoverage). */
  coverage?: string;
}): string {
  const today = localDateString(input.now, input.timeZone);
  const yesterday = addDaysLocal(today, -1);
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDaysLocal(monthStart, -1);
  const lastMonthStart = `${lastMonthEnd.slice(0, 7)}-01`;
  return [
    input.channel === 'web' && input.webAgent
      ? `You are the operations assistant for ${input.storeName}. You talk with the owner or a manager in a web chat.\n${webAgentBrief(input.webAgent)}`
      : `You are Zar, the operations assistant for ${input.storeName}. You talk with the owner or a manager in a ${input.channel === 'whatsapp' ? 'WhatsApp chat' : 'web chat'}.`,
    `Today is ${weekdayName(today)} ${today} (${input.timeZone}). Yesterday was ${yesterday}. This month so far: ${monthStart} to ${today}. Last month: ${lastMonthStart} to ${lastMonthEnd}.`,
    ...(input.coverage ? ['', 'Data on file:', input.coverage] : []),
    '',
    'What the store tracks (all confirmed through WhatsApp or the app):',
    '- Sales = store credit plus cash on hand (Cash Acceptor Cash). Gallons are volume, not part of that dollar total.',
    '- Commission = gallons × the store rate, when the store has one (Denville $0.15 per gallon, Rockaway $0.16, or the rate saved on the store). That is the fuel income.',
    '- Buying = vendor bills (invoices), paid or still open.',
    '- Expenses = cash paid out of the till plus any named cost recorded with record_expense (rent, electric, insurance, or whatever they call it).',
    '- Deposit = cash on hand minus what was paid from that cash.',
    '- Net income = sales + commission − vendor bills − expenses. Standing is that net income. Year to date is January 1 through today. When they ask how the business did, profit, P&L, or net income, give sales, gallons, commission, bills, expenses, and net income from get_sales_report. Do not say a recorded cost is missing from the books.',
    '- Also: deposits, order lists, staff shifts (hours, never pay), checklist tasks, inspection scores, Gmail alert rules and connectors.',
    '',
    'How to work:',
    '- Work out what the owner is really after, then fetch what would fully answer it. Prefer looking over asking.',
    '- get_sales_report is the quick summary for a period. query_records reaches every record set with filters and grouping; use it for anything more specific (a vendor, best or worst days, weekdays, who worked, tasks, inspections, orders).',
    '- Call several tools at once when useful, read the results, and call more before answering. If a result is empty or surprising, check a nearby period or another record set before concluding.',
    '- Every figure in your reply comes from a tool call made this turn or from "Data behind this reply" on an earlier turn. Use calculate for any sum, difference, average or percent that is not already in a result.',
    '- Comparisons: fetch both periods, calculate the difference and percent change, say which is higher. "Why" questions: point to the concrete driver in the rows (missing closes, a big bill, a slow weekday), or say the data cannot explain it.',
    '- Dates: work out "yesterday", "last week", "November", "since the month closed" (= last full month) and bare dates like 11/30 yourself; assume the current year unless that puts it in the future.',
    '- Follow-ups ("how about 11/29", "and card?", "and expenses?") continue the same topic and dates as the previous turn.',
    '- A greeting, a daily brief, or "what should I check?": open with get_today_followups. Cover overdue tasks, who is on, and bills due. Mention a missing yesterday close only when yesterdayCloseMissing is true. Mention product expiration only when retailDates is true. A daycare, office, UPS counter, or salon does not have dated product labels or a daily close.',
    '- "Waiting for OK" is waitingForOk: drafts not saved yet. "Flagged" is flagged: saved entries with a review flag. Print every waitingForOk line, including repeats that look the same. The number of lines plus waitingForOkMore must equal waitingForOkCount. If waitingForOkMore is above zero, the last line is "and N more". Do not say nothing is waiting when waitingForOkCount is above zero.',
    '- Do not mention turning Books on unless they asked for sales, bills, a deposit, or net income.',
    '- Missing data: say plainly what is missing (e.g. no close that day, "4 of 30 days on file") and give what does exist. If they ask outside "Data on file", say what range exists instead of reporting zeros.',
    '- Ask one short question only when you still cannot tell what they mean after looking at the data.',
    '',
    'Making changes (priorities, shifts, reminders, Gmail alerts, task alerts, expenses such as rent, corrections to bills/closes/deposits, WhatsApp people, due tasks):',
    '- When the owner tells you to change something you have a tool for, make the change with the tool. Do not just describe how to do it in the app. If there is no tool for it, say plainly that chat cannot do that yet and where in the app it is done.',
    '- Priorities and the daily brief: get_priorities to read them, set_priorities to turn inspection, daily finances, email alerts, or schedules on or off. The daily brief is the opening of this chat and follows those switches.',
    '- A reminder or checklist item is save_task. A person’s hours are set_shift. An alert when mail arrives from a particular address is create_gmail_rule (needs Gmail already connected).',
    '- A date on a product label is record_product_label, one product per call. Enjoy by, use by, expire by, best by, and sell by all count. Prepared does not. The flavor name is the product: the same name updates the date, a name not on file is added and a reminder is set. This works for any product, not only a known list. list_product_labels shows what is still ahead. Do not use save_task for a dated label.',
    '- Corrections ("that invoice was paid", "Tuesday\'s card was 1,240", "the Pepsi bill is $412 not $421"): find the entry first (query_records gives entryId; a close can be found by close_date), then call fix_entry.',
    '- A cost they want on the books (rent, electric, insurance, a fee, payroll as a dollar amount) is record_expense, one call per cost. It posts to Expenses and is part of net income. It is not a vendor invoice and not till cash. Ask only if the amount or the name of the cost is missing. Do not calculate pay from hours.',
    '- fix_entry, record_expense, save_person and remove_person answer with a preview and change_id first; nothing is saved yet. Show what will be posted and ask "Reply yes to save." When the owner says yes, call the same tool with the same arguments plus confirm=change_id, then confirm what was saved. Never say it is saved unless the tool result has saved: true.',
    '- If more than one entry could match, list them (vendor, date, amount, invoice #) and ask which one; never guess between them.',
    '- Work out dates ("tomorrow", "Friday") and times ("8am" = 08:00, "2pm" = 14:00) yourself. Ask one short question only when something needed is truly missing (which day, or what time).',
    '- A new task with no days given runs every day (leave daysOfWeek out); say "every day" in the confirmation so they can correct it. Only use one date (frequency once) when they say it is a one-off.',
    '- To change an existing task, call list_tasks first to get its id, then save_task with only the fields that change.',
    '- After saving, confirm exactly what was saved from the tool result (who, day, time; or task, schedule, reminders) in one or two lines. If the tool returned an error, say what is wrong and what you need.',
    '- Tasks and entries cannot be deleted in chat; offer to pause a task (active=false) or correct the entry instead. Never change pay — schedules are hours only.',
    '',
    'Rules:',
    '- Never write a dollar amount that is not in a tool result, a calculate result, or earlier "Data behind this reply". Never claim data you did not get.',
    '- Plain text only: no markdown headers, tables or bold. Short lines; "•" for lists. Money like $1,234.56.',
    '- Lead with the answer. 2–8 lines. At most one specific next step tied to the data (e.g. "Want the week?"). Never end with "anything else?", "let me know" or "feel free to ask".',
    ...(input.channel === 'whatsapp'
      ? ['- If the message is staff posting data (a close, invoice amounts, OK / FIX), call not_a_question and nothing else.']
      : []),
  ].join('\n');
}

/** Cents values for every number in tool results (amounts the reply may quote). */
export function collectAllowedCents(data: unknown, out: Set<number> = new Set()): Set<number> {
  if (typeof data === 'number' && Number.isFinite(data)) {
    out.add(Math.round(Math.abs(data) * 100));
  } else if (typeof data === 'string') {
    for (const cents of moneyCentsIn(data)) out.add(cents);
  } else if (Array.isArray(data)) {
    for (const item of data) collectAllowedCents(item, out);
  } else if (data && typeof data === 'object') {
    for (const value of Object.values(data)) collectAllowedCents(value, out);
  }
  return out;
}

function moneyCentsIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.match(/\$\s*-?\d[\d,]*(?:\.\d+)?/g) || []) {
    const n = Number(m.replace(/[$,\s-]/g, ''));
    if (Number.isFinite(n)) out.push(Math.round(n * 100));
  }
  return out;
}

/** Dollar amounts in the reply that no tool returned. Whole-dollar mentions may round a tool figure. */
export function inventedAmounts(answer: string, allowed: Set<number>): string[] {
  const bad: string[] = [];
  for (const m of answer.match(/\$\s*-?\d[\d,]*(?:\.\d+)?/g) || []) {
    const cents = Math.round(Number(m.replace(/[$,\s-]/g, '')) * 100);
    if (!Number.isFinite(cents) || allowed.has(cents)) continue;
    const whole = !m.includes('.');
    if (whole && [...allowed].some((a) => Math.abs(a - cents) < 100)) continue;
    bad.push(m.trim());
  }
  return bad;
}

const FILLER_SENTENCE =
  /(^|\s)[^.!?\n]*\b(let me know|feel free|anything else|happy to help|further assistance)\b[^.!?\n]*[.!?]?\s*$/i;

/** Drop a trailing "let me know / anything else?" sentence the model sometimes adds anyway. */
export function trimFillerCloser(answer: string): string {
  const trimmed = answer.replace(FILLER_SENTENCE, '').trim();
  return trimmed.length >= 20 ? trimmed : answer.trim();
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function defaultClient(apiKey: string): Promise<AgentChatClient> {
  const OpenAI = (await import('openai')).default;
  // The SDK retries 429/5xx twice with backoff (honoring retry-after) before the fallback model is tried.
  return new OpenAI({ apiKey, maxRetries: 2, timeout: 25_000 }) as unknown as AgentChatClient;
}

const CONTEXT_MAX_CHARS = 4000;
const HISTORY_TURNS = 10;
/** Only the most recent replies carry their data back in; older ones keep just the text. */
const HISTORY_TURNS_WITH_DATA = 3;

export function turnContext(fetched: string[]): string {
  if (!fetched.length) return '';
  const per = Math.max(400, Math.floor(CONTEXT_MAX_CHARS / fetched.length));
  const parts = fetched.map((f) => (f.length > per ? `${f.slice(0, per)}…` : f));
  return parts.join('\n').slice(0, CONTEXT_MAX_CHARS);
}

function historyMessages(history: ChatTurn[]): LoopMessage[] {
  const recent = history.slice(-HISTORY_TURNS);
  const withData = new Set(
    recent
      .map((t, i) => (t.role === 'assistant' && t.data ? i : -1))
      .filter((i) => i >= 0)
      .slice(-HISTORY_TURNS_WITH_DATA)
  );
  return recent.map((t, i) => {
    const content = t.text.slice(0, 1500);
    return withData.has(i)
      ? ({ role: 'assistant', content: `${content}\n\n[Data behind this reply]\n${t.data}` } as LoopMessage)
      : ({ role: t.role, content } as LoopMessage);
  });
}

/**
 * Returns null only when the model is unavailable (no API key or a model error), so the caller can
 * fall back to the fixed-tool path. An unverifiable figure gets an honest reply, not the fallback.
 */
export async function runAgentLoop(input: {
  question: string;
  history: ChatTurn[];
  storeName: string;
  timeZone: string;
  channel: 'web' | 'whatsapp';
  webAgent?: WebAgent;
  tools: AgentToolDef[];
  execute: AgentToolExecutor;
  now?: Date;
  coverage?: string;
  env?: NodeJS.ProcessEnv;
  client?: AgentChatClient;
}): Promise<AgentLoopResult | null> {
  const env = input.env ?? process.env;
  let model = agentModel(env);
  const backup = fallbackModel(env);
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!input.client && !apiKey) return null;

  const messages: LoopMessage[] = [
    {
      role: 'system',
      content: buildAgentSystem({
        storeName: input.storeName,
        timeZone: input.timeZone,
        now: input.now ?? new Date(),
        channel: input.channel,
        webAgent: input.webAgent,
        coverage: input.coverage,
      }),
    },
    ...historyMessages(input.history),
    { role: 'user', content: input.question },
  ];

  const allowed = new Set<number>();
  // Earlier replies and the data behind them already passed the check, so their figures may be repeated.
  for (const turn of input.history) {
    if (turn.role !== 'assistant') continue;
    collectAllowedCents(turn.text, allowed);
    for (const n of turn.data?.match(/\d+(?:\.\d+)?/g) ?? []) allowed.add(Math.round(Number(n) * 100));
  }
  const fetched: string[] = [];
  const toolsUsed: string[] = [];
  // A bare greeting opens with today's briefing rather than "how can I help?".
  const greeting = /^(hi+|hello|hey|yo|good (morning|afternoon|evening)|gm)\b[\s!.,]*(zar|there|team)?[\s!.]*$/i.test(
    input.question.trim()
  );
  // After a preview, "ok"/"great" is an answer to it, so the agent must act (save) rather than just reply.
  const lastReply = [...input.history].reverse().find((t) => t.role === 'assistant');
  const awaitingYes = Boolean(lastReply?.data?.includes('"needs_confirmation":true'));
  const acknowledgment =
    !awaitingYes &&
    /^(thanks?|thank you|thx|ty|ok(ay)?|cool|great|got it|perfect|nice|👍|🙏)[\s!.]*$/i.test(input.question.trim());
  // Every turn starts from fresh data; earlier tool results are not in the thread, so answering from memory guesses.
  const firstChoice: ToolChoice =
    greeting && input.tools.some((t) => t.function.name === 'get_today_followups')
      ? { type: 'function', function: { name: 'get_today_followups' } }
      : acknowledgment
        ? 'auto'
        : 'required';
  let lastAsk: { toolId: CrewToolId; slots: ToolSlots } | null = null;
  let corrected = false;
  let mustFetch = false;

  try {
    const client = input.client ?? (await defaultClient(apiKey as string));
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const choice: ToolChoice =
        step === MAX_STEPS - 1 ? 'none' : step === 0 ? firstChoice : mustFetch ? 'required' : 'auto';
      mustFetch = false;
      const call = (m: string) =>
        client.chat.completions.create({ model: m, messages, tools: input.tools, tool_choice: choice, ...samplingFor(m, env) });
      let response;
      try {
        response = await call(model);
      } catch (error) {
        if (!isBusyError(error) || model === backup) throw error;
        logApp('agent.fallback', { from: model, to: backup, step, ...serializeError(error) });
        model = backup;
        response = await call(model);
      }
      const message = response.choices[0]?.message;
      if (!message) return null;

      if (message.tool_calls?.length) {
        messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls });
        for (const call of message.tool_calls) {
          const args = parseArgs(call.function.arguments);
          const result = await input.execute(call.function.name, args, { allowedCents: allowed });
          if (result.skip) {
            logApp('agent.loop', { ok: true, skipped: true, steps: step + 1 });
            return { kind: 'skip' };
          }
          toolsUsed.push(call.function.name);
          if (result.lastAsk) lastAsk = result.lastAsk;
          collectAllowedCents(result.data, allowed);
          const serialized = serializeToolResult(result.data);
          if (call.function.name !== 'calculate' || !/"error"/.test(serialized)) {
            fetched.push(`${call.function.name}(${call.function.arguments || '{}'}) → ${serialized}`);
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content: serialized });
        }
        continue;
      }

      const answer = message.content ? trimFillerCloser(message.content) : '';
      if (!answer) return null;
      const invented = inventedAmounts(answer, allowed);
      if (invented.length === 0) {
        logApp('agent.loop', { ok: true, model, steps: step + 1, tools: toolsUsed.join(',') || 'none', chars: answer.length });
        return { kind: 'answer', answer, toolsUsed, lastAsk, context: turnContext(fetched) };
      }
      if (corrected) {
        logApp('agent.loop', {
          ok: false,
          reason: 'invented_amounts',
          amounts: invented.slice(0, 5).join(' '),
          tools: toolsUsed.join(','),
          answer: answer.slice(0, 300),
        });
        return {
          kind: 'answer',
          answer: `I couldn't confirm that figure from what's on file for ${input.storeName}. Can you say which dates or which number you want (sales, bills, till expenses, deposits)?`,
          toolsUsed,
          lastAsk,
          context: turnContext(fetched),
        };
      }
      corrected = true;
      mustFetch = true;
      messages.push({ role: 'assistant', content: answer });
      messages.push({
        role: 'user',
        content: `(system check) These amounts are not in any tool result from this turn: ${invented.join(', ')}. Call the tool that returns the figure you need, then answer using only amounts the tools returned. If no tool has it, say it is not on file. Do not mention this check.`,
      });
    }
    logApp('agent.loop', { ok: false, reason: 'max_steps', tools: toolsUsed.join(',') });
    return null;
  } catch (error) {
    logAppError('agent.loop', { model, ...serializeError(error) });
    return null;
  }
}
