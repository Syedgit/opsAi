/**
 * Zar's reasoning loop: the model reads the question and thread, calls data tools as many times
 * as it needs (seeing each result), then answers in its own words. Every dollar amount in the
 * reply must come from a tool result, so it can reason freely without inventing money.
 */

import { addDaysLocal, localDateString } from '../tasks/time';
import { logApp, logAppError, serializeError } from '../requestLog';
import { serializeToolResult, type AgentToolDef, type AgentToolExecutor } from './agentTools';
import type { CrewToolId, ToolSlots } from './tools/catalog';
import type { ChatTurn } from './supervisor';

const MAX_STEPS = 8;

type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type AssistantMessage = { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] };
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
        tool_choice: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
        temperature: number;
        max_tokens: number;
      }): Promise<{ choices: Array<{ message: { content: string | null; tool_calls?: ToolCall[] } }> }>;
    };
  };
};

export type AgentLoopResult =
  | { kind: 'answer'; answer: string; toolsUsed: string[]; lastAsk: { toolId: CrewToolId; slots: ToolSlots } | null }
  | { kind: 'skip' };

export function agentModel(env: NodeJS.ProcessEnv): string | null {
  return (
    env.OPENAI_AGENT_MODEL?.trim() ||
    env.OPENAI_EXTRACTION_MODEL?.trim() ||
    env.OPENAI_TEXT_MODEL?.trim() ||
    env.OPENAI_MODEL?.trim() ||
    null
  );
}

function weekdayName(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}

export function buildAgentSystem(input: {
  storeName: string;
  timeZone: string;
  now: Date;
  channel: 'web' | 'whatsapp';
  /** What confirmed data exists for this store (from loadDataCoverage). */
  coverage?: string;
}): string {
  const today = localDateString(input.now, input.timeZone);
  const yesterday = addDaysLocal(today, -1);
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDaysLocal(monthStart, -1);
  const lastMonthStart = `${lastMonthEnd.slice(0, 7)}-01`;
  return [
    `You are Zar, the operations assistant for ${input.storeName}. You talk with the owner or a manager in a ${input.channel === 'whatsapp' ? 'WhatsApp chat' : 'web chat'}.`,
    `Today is ${weekdayName(today)} ${today} (${input.timeZone}). Yesterday was ${yesterday}. This month so far: ${monthStart} to ${today}. Last month: ${lastMonthStart} to ${lastMonthEnd}.`,
    ...(input.coverage ? ['', 'Data on file:', input.coverage] : []),
    '',
    'How to work:',
    '- First decide what the owner is really after (a number, a comparison, a reason, a to-do, a setup change) and what would fully answer it. Then fetch exactly that.',
    '- You can call several tools at once, look at the results, and call more before answering. If a result is empty or surprising, check a nearby period or a related tool before concluding.',
    '- Comparisons ("vs", "compare", "more than", "up or down"): fetch both periods, then use calculate for the difference and percent change, and say which is higher.',
    '- "Why" questions (why is standing low, why are sales down): look at the per-day rows, missing closes, buying and expenses in the result and point to the concrete driver. Say plainly when the data cannot explain it.',
    '- Averages and trends: use calculate (e.g. total sales / days with a close) and say how many days the average is based on.',
    '- If what they ask falls outside "Data on file", say what range does exist instead of reporting zeros as if they were real.',
    '- Work out dates yourself: "yesterday", "last week", "November", "since the month closed" (= last full month), "month end", a bare date like 11/30. Assume the current year unless that puts the date in the future.',
    '- Use the earlier turns. A follow-up like "how about 11/29", "and card?" or "and the week?" continues the same topic and dates.',
    '- Every question that needs a figure gets a tool call in this turn, follow-ups included. Earlier replies are context only: never answer a number from memory of the conversation.',
    '- A greeting, "anything to follow?" or "what should I check?": call get_today_followups and open with a short briefing of what needs attention.',
    '- "Expenses", "spending" or "costs": get_sales_report for the period gives buying (vendor bills) and till expenses (paid-outs from the register); give both, their total via calculate, and the top vendors. get_invoices for the same dates adds paid vs open.',
    '- For financials, a month review, or P&L: get_sales_report for the whole period and get_invoices for the same dates, then give sales, buying, till expenses and standing. Standing is not profit: rent, wages and utilities are not tracked.',
    '- When data is missing (for example no confirmed close that day), say so plainly and use what the tool returned to help: the last confirmed close, which days are missing, or the totals that do exist.',
    '- Not tracked at all: payroll and wages, rent, utilities, true profit, forecasts. Say so in one line and offer what you can show.',
    '- Ask one short question only when you truly cannot tell what they mean even after looking at the data.',
    '',
    'Rules:',
    '- Every dollar amount you write must come from a tool result or a calculate result. Never do math in your head; use calculate for any sum, difference, average or percent.',
    '- Partial data: when days are missing a close, say the totals cover only the days on file (e.g. "5 of 30 days").',
    '- Never claim data you did not get from a tool.',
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
  return new OpenAI({ apiKey }) as unknown as AgentChatClient;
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
  tools: AgentToolDef[];
  execute: AgentToolExecutor;
  now?: Date;
  coverage?: string;
  env?: NodeJS.ProcessEnv;
  client?: AgentChatClient;
}): Promise<AgentLoopResult | null> {
  const env = input.env ?? process.env;
  const model = agentModel(env);
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!model || (!input.client && !apiKey)) return null;

  const messages: LoopMessage[] = [
    {
      role: 'system',
      content: buildAgentSystem({
        storeName: input.storeName,
        timeZone: input.timeZone,
        now: input.now ?? new Date(),
        channel: input.channel,
        coverage: input.coverage,
      }),
    },
    ...input.history.slice(-10).map((t) => ({ role: t.role, content: t.text.slice(0, 1500) }) as LoopMessage),
    { role: 'user', content: input.question },
  ];

  const allowed = new Set<number>();
  // Earlier replies in this thread already passed the check, so their figures may be repeated.
  for (const turn of input.history) {
    if (turn.role === 'assistant') collectAllowedCents(turn.text, allowed);
  }
  const toolsUsed: string[] = [];
  // A bare greeting opens with today's briefing rather than "how can I help?".
  const greeting = /^(hi+|hello|hey|yo|good (morning|afternoon|evening)|gm)\b[\s!.,]*(zar|there|team)?[\s!.]*$/i.test(
    input.question.trim()
  );
  const acknowledgment = /^(thanks?|thank you|thx|ty|ok(ay)?|cool|great|got it|perfect|nice|👍|🙏)[\s!.]*$/i.test(
    input.question.trim()
  );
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
      const response = await client.chat.completions.create({
        model,
        messages,
        tools: input.tools,
        tool_choice: choice,
        temperature: 0.2,
        max_tokens: 700,
      });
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
          messages.push({ role: 'tool', tool_call_id: call.id, content: serializeToolResult(result.data) });
        }
        continue;
      }

      const answer = message.content ? trimFillerCloser(message.content) : '';
      if (!answer) return null;
      const invented = inventedAmounts(answer, allowed);
      if (invented.length === 0) {
        logApp('agent.loop', { ok: true, steps: step + 1, tools: toolsUsed.join(',') || 'none', chars: answer.length });
        return { kind: 'answer', answer, toolsUsed, lastAsk };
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
