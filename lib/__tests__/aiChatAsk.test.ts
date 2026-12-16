import { agentToolDefs } from '../agents/agentTools';
import type { AgentChatClient } from '../agents/agentLoop';
import {
  intentFromKeywords,
  looksLikeAiChatQuestion,
  parseAiChatIntent,
  resolveWhatsAppAskStore,
  summarizeAiChatFacts,
  tryWhatsAppAiChat,
  answerAiChatQuestion,
  type AiChatFacts,
} from '../aiChatAsk';

describe('looksLikeAiChatQuestion', () => {
  it('separates dated roster uploads from questions and shift changes', () => {
    expect(looksLikeAiChatQuestion('Rockaway schedule week of 10/26. Maria Mon 9a-5p')).toBe(false);
    expect(looksLikeAiChatQuestion('Rockaway week 10/26: Ali Mon 7a-3p. Sam Tue 9 to ?')).toBe(false);
    expect(looksLikeAiChatQuestion('Who is on the schedule week of 10/26?')).toBe(true);
    expect(looksLikeAiChatQuestion('Sam will work tomorrow 8am to 2pm')).toBe(true);
  });

  it('accepts admin-style questions', () => {
    expect(looksLikeAiChatQuestion('How is the DMR looking?')).toBe(true);
    expect(looksLikeAiChatQuestion('what vendor invoices are still open')).toBe(true);
    expect(looksLikeAiChatQuestion('when is the next utility bill due')).toBe(true);
    expect(looksLikeAiChatQuestion('where do we stand on sales this month')).toBe(true);
  });

  it('accepts connector / Gmail setup on WhatsApp', () => {
    expect(looksLikeAiChatQuestion('what connectors do we have')).toBe(true);
    expect(looksLikeAiChatQuestion('is gmail connected')).toBe(true);
    expect(looksLikeAiChatQuestion('show gmail rules')).toBe(true);
    expect(looksLikeAiChatQuestion('since the month of november closed can we look at financials')).toBe(true);
    expect(looksLikeAiChatQuestion('how much cash on 11/30?')).toBe(true);
    expect(looksLikeAiChatQuestion('alert me when mail from billing@x.com contains Test-sza')).toBe(true);
  });

  it('rejects normal ops entries', () => {
    expect(looksLikeAiChatQuestion('cash 298 card 1355 gas 1440')).toBe(false);
    expect(looksLikeAiChatQuestion('Pepsi paid cash 500 remaining 400')).toBe(false);
    expect(looksLikeAiChatQuestion('order 2 cases of pepsi')).toBe(false);
    expect(looksLikeAiChatQuestion('cooler is broken')).toBe(false);
    expect(looksLikeAiChatQuestion('ok')).toBe(false);
  });
});

describe('parseAiChatIntent / intentFromKeywords', () => {
  it('parses valid intent JSON and rejects junk', () => {
    expect(parseAiChatIntent('{"topic":"standing","period":"month","vendor":null}')).toEqual({
      topic: 'standing',
      period: 'month',
      vendor: null,
    });
    expect(parseAiChatIntent('{"topic":"hack_db","amount":999}')).toBeNull();
    expect(parseAiChatIntent('not json')).toBeNull();
  });

  it('keyword fallback maps standing and invoices; vague → clarify', () => {
    expect(intentFromKeywords('How is standing this month?').topic).toBe('standing');
    expect(intentFromKeywords('what invoices are pending').topic).toBe('open_invoices');
    expect(intentFromKeywords('tell me stuff').topic).toBe('clarify');
  });
});

describe('summarizeAiChatFacts', () => {
  const base: AiChatFacts = {
    topic: 'open_invoices',
    storeId: 'S001',
    storeName: 'Rockaway',
    question: 'What is still owed?',
    facts: { store: 'Rockaway', openInvoices: [] },
    fallback: 'No open invoices on the books for Rockaway.',
  };

  it('returns the factual fallback when no model is configured', async () => {
    expect(await summarizeAiChatFacts(base, {})).toBe(base.fallback);
  });

  it('uses the AI polish when a summarizer is provided', async () => {
    const text = await summarizeAiChatFacts(base, {}, async () => 'Rockaway has no open vendor bills right now.');
    expect(text).toBe('Rockaway has no open vendor bills right now.');
  });
});

describe('answerAiChatQuestion guardrails', () => {
  function prismaStub() {
    return {
      storeConfig: {
        findUnique: jest.fn().mockResolvedValue({
          storeName: 'Rockaway',
          timezone: 'America/New_York',
          setupJson: null,
        }),
      },
      pendingActions: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    } as any;
  }

  it.each([true, false])('keeps the same plan tools for each specialist (Books %s)', async (booksEnrolled) => {
    const expected = agentToolDefs({ booksEnrolled, channel: 'web', pack: 'c_store_gas' });
    for (const id of ['supervisor', 'close', 'finance', 'staff', 'books', 'followup'] as const) {
      const requests: Parameters<AgentChatClient['chat']['completions']['create']>[0][] = [];
      const result = await answerAiChatQuestion(prismaStub(), 'S001', 'Rockaway', 'Which tasks need review?', {
        booksEnrolled, channel: 'web', pack: 'c_store_gas',
        webAgent: { id, pack: 'c_store_gas', leadName: 'River' },
        env: { OPENAI_AGENT_MODEL: 'test-model' } as NodeJS.ProcessEnv,
        agentClient: { chat: { completions: { create: async (request) => {
          requests.push(request);
          return { choices: [{ message: { content: 'Which day?' } }] };
        } } } },
      });
      expect(requests).toHaveLength(1);
      expect(requests[0].tools).toEqual(expected);
      expect(result.agentId).toBe(id);
      expect(requests[0].messages[0].content).toContain('display name is "' + result.agent + '"');
    }
  });

  it('clarifies without loading inventing numbers when entry AI asks to clarify', async () => {
    const prisma = prismaStub();
    const result = await answerAiChatQuestion(prisma, 'S001', 'Rockaway', 'stuff?', {
      classify: async () => ({
        topic: 'clarify',
        period: null,
        vendor: null,
        clarifyPrompt: 'Ask about standing or open invoices.',
      }),
      summarize: async () => {
        throw new Error('exit AI must not run on clarify');
      },
    });
    expect(result.skipped).toBeUndefined();
    expect(result.agentId).toBe('books');
    expect(result.answer).toContain('standing or open invoices');
    expect(prisma.pendingActions.findMany).not.toHaveBeenCalled();
  });

  it('loads DB from intent then exit-summarizes (entry AI never sees DB rows)', async () => {
    const prisma = prismaStub();
    const result = await answerAiChatQuestion(prisma, 'S001', 'Rockaway', 'What is still owed?', {
      classify: async () => ({
        topic: 'open_invoices',
        period: null,
        vendor: null,
        clarifyPrompt: null,
      }),
      summarize: async ({ facts }) =>
        `Summary for ${(facts as { store?: string }).store}: none open.`,
    });
    expect(prisma.pendingActions.findMany).toHaveBeenCalled();
    expect(result.agentId).toBe('books');
    expect(result.answer).toContain('Summary for Rockaway');
  });

  it('skips when entry AI marks not_ai_chat', async () => {
    const prisma = prismaStub();
    const result = await answerAiChatQuestion(prisma, 'S001', 'Rockaway', 'please confirm', {
      classify: async () => ({ topic: 'not_ai_chat', period: null, vendor: null, clarifyPrompt: null }),
    });
    expect(result.skipped).toBe(true);
    expect(result.agentId).toBe('books');
    expect(prisma.pendingActions.findMany).not.toHaveBeenCalled();
  });
});

describe('resolveWhatsAppAskStore', () => {
  function multiStorePrisma() {
    return {
      userStore: {
        findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.storeId === 'S002') return [{ userId: 'u1', role: 'OWNER' }];
          if (where.userId) {
            return [
              { storeId: 'S002', role: 'OWNER' },
              { storeId: 'S009', role: 'OWNER' },
            ];
          }
          return [];
        }),
      },
      storeConfig: {
        findMany: jest.fn().mockResolvedValue([
          { storeId: 'S002', storeName: 'Test-Store', timezone: 'America/New_York', profileJson: null },
          { storeId: 'S009', storeName: 'Rockaway', timezone: 'America/New_York', profileJson: null },
        ]),
      },
    } as any;
  }

  it('keeps home store when no name is given', async () => {
    const r = await resolveWhatsAppAskStore(multiStorePrisma(), 'S002', 'what connectors do we have');
    expect(r).toEqual({ storeId: 'S002', clarify: null });
  });

  it('picks a named sibling store or code', async () => {
    const prisma = multiStorePrisma();
    expect(await resolveWhatsAppAskStore(prisma, 'S002', 'show gmail rules for Rockaway')).toEqual({
      storeId: 'S009',
      clarify: null,
    });
    expect(await resolveWhatsAppAskStore(prisma, 'S002', 'connectors for S009')).toEqual({
      storeId: 'S009',
      clarify: null,
    });
  });
});

describe('tryWhatsAppAiChat', () => {
  function prismaStub(opts: { role?: string; enrolled?: boolean; storeName?: string }) {
    return {
      userDirectory: {
        findUnique: jest.fn().mockResolvedValue(
          opts.role ? { role: opts.role, isActive: true, storeId: 'S001' } : null
        ),
      },
      userStore: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ user: { plan: 'pro' } }),
      },
      storeConfig: {
        findUnique: jest.fn().mockResolvedValue({
          storeName: opts.storeName || 'Rockaway',
          profileJson: opts.enrolled ? { aiChat: { enrolled: true, enrolledAt: '2026-11-14' } } : {},
          timezone: 'America/New_York',
          setupJson: null,
        }),
        findMany: jest.fn().mockResolvedValue([
          { storeId: 'S001', storeName: opts.storeName || 'Rockaway', timezone: 'America/New_York', profileJson: null },
        ]),
        update: jest.fn().mockResolvedValue({}),
      },
      pendingActions: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    } as any;
  }

  it('answers an owner question in the store group, and skips media and staff', async () => {
    const prisma = prismaStub({ role: 'OWNER', enrolled: true });
    const group = await tryWhatsAppAiChat(prisma, {
      phoneE164: '+15551111111',
      storeId: 'S001',
      text: 'How is standing?',
      groupId: 'g1',
      classify: async () => ({ topic: 'standing', period: 'month', vendor: null, clarifyPrompt: null }),
      summarize: async () => 'Standing for the month.',
    });
    expect(group.handled).toBe(true);

    expect(
      await tryWhatsAppAiChat(prisma, {
        phoneE164: '+15551111111',
        storeId: 'S001',
        text: 'How is standing?',
        hasMedia: true,
      })
    ).toEqual({ handled: false });

    const staff = prismaStub({ role: 'STAFF', enrolled: true });
    expect(
      await tryWhatsAppAiChat(staff, {
        phoneE164: '+15551111111',
        storeId: 'S001',
        text: 'How is standing?',
      })
    ).toEqual({ handled: false });
  });

  it('answers enrolled owner questions with entry→DB→exit', async () => {
    const prisma = prismaStub({ role: 'OWNER', enrolled: true });
    const result = await tryWhatsAppAiChat(prisma, {
      phoneE164: '+15551111111',
      storeId: 'S001',
      text: 'What invoices are still pending?',
      classify: async () => ({
        topic: 'open_invoices',
        period: null,
        vendor: null,
        clarifyPrompt: null,
      }),
      summarize: async ({ facts }) =>
        `Professional note for ${(facts as { store?: string }).store}: no open bills on file.`,
    });
    expect(result.handled).toBe(true);
    if (result.handled) {
      expect(result.agentId).toBe('books');
      expect(result.answer).toContain('Rockaway');
      expect(result.answer).toContain('Professional note');
    }
  });
});
