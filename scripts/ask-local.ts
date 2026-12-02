/**
 * Ask Zar a short conversation from the terminal against the real database.
 *   npx ts-node -T scripts/ask-local.ts S001 "how was sale yesterday" "how about 11/30/26"
 *   npx ts-node -T scripts/ask-local.ts --stores
 */
import dotenv from 'dotenv';
dotenv.config();

import { PrismaClient } from '@prisma/client';
import { answerAiChatQuestion } from '../lib/aiChatAsk';
import type { ChatTurn } from '../lib/agents/supervisor';

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const [storeArg, ...questions] = process.argv.slice(2);
  try {
    if (!storeArg || storeArg === '--stores') {
      const stores = await prisma.storeConfig.findMany({ select: { storeId: true, storeName: true, timezone: true } });
      for (const s of stores) {
        const closes = await prisma.pendingActions.count({ where: { storeId: s.storeId, status: 'CONFIRMED', type: 'STORE_SALES' } });
        const last = await prisma.pendingActions.findFirst({
          where: { storeId: s.storeId, status: 'CONFIRMED', type: 'STORE_SALES' },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        });
        console.log(`${s.storeId}  ${s.storeName}  closes=${closes}  last=${last?.createdAt.toISOString().slice(0, 10) ?? '-'}`);
      }
      return;
    }
    const store = await prisma.storeConfig.findUnique({ where: { storeId: storeArg }, select: { storeName: true } });
    if (!store) throw new Error(`No store ${storeArg}`);
    const history: ChatTurn[] = [];
    for (const question of questions) {
      const started = Date.now();
      const result = await answerAiChatQuestion(prisma, storeArg, store.storeName, question, {
        history,
        channel: 'web',
        actor: { userId: 'local-script', role: 'OWNER', via: 'web' },
      });
      console.log(`\n> ${question}\n[${result.agent} · ${result.toolId} · ${Date.now() - started}ms]\n${result.answer}`);
      history.push({ role: 'user', text: question }, { role: 'assistant', text: result.answer, data: result.context || undefined });
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
