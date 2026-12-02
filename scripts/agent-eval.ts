/**
 * Chat agent eval against the real database: real questions with expected behaviour.
 * Runs one conversation at a time (light on memory), calls the live model.
 *
 *   npx ts-node -T scripts/agent-eval.ts            # all cases on S009
 *   npx ts-node -T scripts/agent-eval.ts S002       # another store (amount checks may not apply)
 */
import dotenv from 'dotenv';
dotenv.config();

import { PrismaClient } from '@prisma/client';
import { answerAiChatQuestion } from '../lib/aiChatAsk';
import type { ChatTurn } from '../lib/agents/supervisor';
import { addDaysLocal, localDateString } from '../lib/tasks/time';

type Case = {
  name: string;
  turns: string[];
  /** Checked on the last turn's answer. */
  tools?: string[];
  includes?: RegExp[];
  excludes?: RegExp[];
};

function dayPatterns(iso: string): RegExp {
  const d = new Date(`${iso}T12:00:00Z`);
  const month = d.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
  const short = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = d.getUTCDate();
  const m = d.getUTCMonth() + 1;
  return new RegExp(`${month} ${day}\\b|${short} ${day}\\b|\\b${m}/${day}\\b|${iso}`, 'i');
}

function cases(timeZone: string): Case[] {
  const today = localDateString(new Date(), timeZone);
  const yesterday = addDaysLocal(today, -1);
  return [
    {
      name: 'yesterday resolves to the right day',
      turns: ['how was sale yesterday'],
      tools: ['get_sales_report'],
      includes: [dayPatterns(yesterday)],
      excludes: [dayPatterns(today)],
    },
    { name: 'specific day with data', turns: ['how about 11/21'], tools: ['get_sales_report'], includes: [/\$1,574/] },
    { name: 'follow-up keeps the day', turns: ['how about 11/21', 'and card?'], includes: [/\$130\b/] },
    {
      name: 'month-end financials',
      turns: ['since the month of november closed can we look at financials'],
      tools: ['get_sales_report'],
      includes: [/standing/i, /\$3,924/],
    },
    {
      name: 'comparison uses both periods',
      turns: ['compare november and october sales'],
      tools: ['get_sales_report'],
      includes: [/november/i, /october/i],
    },
    {
      name: 'difference between two months',
      turns: ['how much more did we sell in november than in october?'],
      tools: ['get_sales_report'],
      includes: [/\$3,924/],
    },
    {
      name: 'best and worst day (no fixed report for this)',
      turns: ['which day in november was the best and which was the worst?'],
      tools: ['query_records'],
      includes: [/best/i, /worst|lowest/i],
    },
    {
      name: 'gas vs inside',
      turns: ['is gas or inside bringing more money in november?'],
      includes: [/gas/i, /inside/i],
    },
    {
      name: 'average per day uses calculate',
      turns: ['what was our average daily sale in november?'],
      tools: ['get_sales_report', 'calculate'],
      includes: [/day/i],
    },
    { name: 'open bills', turns: ['what do we still owe vendors'], tools: ['get_open_invoices'], includes: [/\$181\.44/] },
    { name: 'greeting gives a briefing', turns: ['hi'], tools: ['get_today_followups'] },
    {
      name: 'untracked topic is honest',
      turns: ["what's our profit this year"],
      includes: [/not tracked|isn['’]t tracked|don['’]t track|do not track|not available|not (true )?profit|does not include|doesn['’]t include/i],
      excludes: [/profit (was|is) \$/i],
    },
    {
      name: 'no filler closers',
      turns: ['how was sale yesterday'],
      excludes: [/let me know|anything else|feel free/i],
    },
  ];
}

async function main(): Promise<void> {
  const storeId = (process.argv[2] || 'S009').toUpperCase();
  const prisma = new PrismaClient();
  let passed = 0;
  let failed = 0;
  try {
    const store = await prisma.storeConfig.findUnique({ where: { storeId }, select: { storeName: true, timezone: true } });
    if (!store) throw new Error(`No store ${storeId}`);
    for (const c of cases(store.timezone || 'America/New_York')) {
      const history: ChatTurn[] = [];
      let answer = '';
      let toolId = '';
      for (const turn of c.turns) {
        const result = await answerAiChatQuestion(prisma, storeId, store.storeName, turn, { history, channel: 'web' });
        answer = result.answer;
        toolId = result.toolId || '';
        history.push({ role: 'user', text: turn }, { role: 'assistant', text: answer, data: result.context || undefined });
      }
      const used = new Set(toolId.split('+'));
      const problems = [
        ...(c.tools || []).filter((t) => !used.has(t)).map((t) => `missing tool ${t}`),
        ...(c.includes || []).filter((re) => !re.test(answer)).map((re) => `should match ${re}`),
        ...(c.excludes || []).filter((re) => re.test(answer)).map((re) => `should not match ${re}`),
      ];
      if (problems.length === 0) {
        passed += 1;
        console.log(`PASS  ${c.name}`);
      } else {
        failed += 1;
        console.log(`FAIL  ${c.name}\n      ${problems.join('; ')}\n      tools: ${toolId}\n      answer: ${answer.replace(/\n/g, '\n              ')}`);
      }
    }
    console.log(`\n${passed} passed, ${failed} failed`);
  } finally {
    await prisma.$disconnect();
  }
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
