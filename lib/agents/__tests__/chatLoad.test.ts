import { runAgentLoop, type AgentChatClient } from '../agentLoop';
import { agentToolDefs } from '../agentTools';
import { allowChat } from '../chatLimit';

const env = { OPENAI_AGENT_MODEL: 'main-model', OPENAI_AGENT_FALLBACK_MODEL: 'backup-model' } as NodeJS.ProcessEnv;

const base = {
  history: [],
  storeName: 'Rockaway',
  timeZone: 'America/New_York',
  channel: 'web' as const,
  tools: agentToolDefs({ booksEnrolled: true, channel: 'web' }),
  now: new Date('2026-12-01T23:38:00Z'),
  env,
  question: 'how many open tasks today',
};

function failingFirst(error: unknown) {
  const models: string[] = [];
  let failed = false;
  const client: AgentChatClient = {
    chat: {
      completions: {
        create: async (body) => {
          models.push(body.model);
          if (!failed && body.model === 'main-model') {
            failed = true;
            throw error;
          }
          return body.tool_choice === 'required'
            ? { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'query_records', arguments: '{"record":"tasks"}' } }] } }] }
            : { choices: [{ message: { content: '3 tasks are open today.' } }] };
        },
      },
    },
  };
  return { client, models };
}

describe('busy OpenAI', () => {
  it('switches to the backup model for the rest of the turn on a rate limit', async () => {
    const { client, models } = failingFirst(Object.assign(new Error('Rate limit reached'), { status: 429 }));
    const result = await runAgentLoop({ ...base, client, execute: async () => ({ data: { count: 3 } }) });
    expect(result).toMatchObject({ kind: 'answer', answer: '3 tasks are open today.' });
    expect(models).toEqual(['main-model', 'backup-model', 'backup-model']);
  });

  it('does not hide a bad request behind the backup model', async () => {
    const { client, models } = failingFirst(Object.assign(new Error('Invalid tool schema'), { status: 400 }));
    expect(await runAgentLoop({ ...base, client, execute: async () => ({ data: {} }) })).toBeNull();
    expect(models).toEqual(['main-model']);
  });
});

describe('per-store chat cap', () => {
  const redisEnv = { UPSTASH_REDIS_REST_URL: 'https://redis.test', UPSTASH_REDIS_REST_TOKEN: 't', MAX_CHAT_PER_STORE_PER_MINUTE: '2' } as NodeJS.ProcessEnv;
  const counter = () => {
    const counts = new Map<string, number>();
    const keys: string[] = [];
    const fetch = async (_url: string, init: { body: string }) => {
      const key = JSON.parse(init.body)[0][1] as string;
      keys.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { ok: true, json: async () => [{ result: counts.get(key) }, { result: 1 }] };
    };
    return { fetch, keys };
  };

  it('allows up to the limit per store per minute, then refuses', async () => {
    const { fetch } = counter();
    const now = new Date('2026-12-01T23:38:10Z');
    const run = (storeId: string, at = now) => allowChat(storeId, { env: redisEnv, now: at, fetch });
    expect((await run('S1')).allowed).toBe(true);
    expect((await run('S1')).allowed).toBe(true);
    expect(await run('S1')).toMatchObject({ allowed: false, count: 3, limit: 2 });
    expect((await run('S2')).allowed).toBe(true);
    expect((await run('S1', new Date('2026-12-01T23:39:01Z'))).allowed).toBe(true);
  });

  it('lets chat through when Redis is missing or failing', async () => {
    expect((await allowChat('S1', { env: {} as NodeJS.ProcessEnv })).allowed).toBe(true);
    const broken = async () => {
      throw new Error('ECONNRESET');
    };
    expect((await allowChat('S1', { env: redisEnv, fetch: broken })).allowed).toBe(true);
  });
});
