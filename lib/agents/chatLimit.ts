/**
 * Per-store cap on chat questions per minute, shared across every server instance through Upstash
 * Redis (REST). One busy store or a runaway script cannot use up the OpenAI quota everyone shares.
 * Fails open: if Redis is missing or slow, chat is allowed.
 */

import { logAppError, serializeError } from '../requestLog';

const DEFAULT_PER_MINUTE = 30;
const REDIS_TIMEOUT_MS = 800;

export function chatPerStorePerMinute(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number.parseInt(env.MAX_CHAT_PER_STORE_PER_MINUTE ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PER_MINUTE;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

export async function allowChat(
  storeId: string,
  opts: { env?: NodeJS.ProcessEnv; now?: Date; fetch?: Fetch } = {}
): Promise<{ allowed: boolean; count: number | null; limit: number }> {
  const env = opts.env ?? process.env;
  const limit = chatPerStorePerMinute(env);
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token || (!opts.fetch && env.NODE_ENV === 'test')) return { allowed: true, count: null, limit };

  const minute = Math.floor((opts.now ?? new Date()).getTime() / 60000);
  const key = `chat:rate:${storeId}:${minute}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REDIS_TIMEOUT_MS);
  try {
    const res = await (opts.fetch ?? (fetch as unknown as Fetch))(`${url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([
        ['INCR', key],
        ['EXPIRE', key, '120'],
      ]),
      signal: controller.signal,
    });
    if (!res.ok) return { allowed: true, count: null, limit };
    const body = (await res.json()) as Array<{ result?: unknown }>;
    const count = Number(body?.[0]?.result);
    if (!Number.isFinite(count)) return { allowed: true, count: null, limit };
    return { allowed: count <= limit, count, limit };
  } catch (error) {
    logAppError('chat.rate', { storeId, ...serializeError(error) });
    return { allowed: true, count: null, limit };
  } finally {
    clearTimeout(timer);
  }
}
