import type { PrismaClient } from '@prisma/client';
import { connectOwner, issueLink, recordConnectionMessage } from '../whatsappConnect';

const phone = '+12025550142';
const other = '+12025550143';
const original = process.env;
beforeEach(() => {
  process.env = {
    ...original,
    WHATSAPP_APP_SECRET: 'test-only',
    WHATSAPP_PHONE_NUMBER_ID: 'test-channel',
    OPS_WHATSAPP_DISPLAY_NUMBER: '+12025550144',
  };
});
afterEach(() => {
  process.env = original;
  jest.useRealTimers();
});

function fixture() {
  const receipts = new Map<string, string>();
  const person = {
    name: 'Example',
    email: 'owner@example.invalid',
    isActive: true,
    planStatus: 'active',
    createdAt: new Date(),
  };
  const create = jest.fn();
  const member = jest.fn().mockResolvedValue({ role: 'OWNER', user: person, store: { active: true } });
  const taken = jest.fn().mockResolvedValue(null);
  const db = {
    userStore: {
      findFirst: member,
      findMany: async () => [{ role: 'OWNER', userId: 'owner', user: person }],
    },
    user: { findFirst: async () => null },
    userDirectory: { findUnique: taken, create, findMany: async () => [] },
    messageLog: {
      createMany: async ({ data }: { data: { messageId: string; phoneE164: string }[] }) => {
        for (const item of data)
          if (!receipts.has(item.messageId)) receipts.set(item.messageId, item.phoneE164);
      },
      findFirst: async ({ where }: { where: { messageId: string; phoneE164: string } }) =>
        receipts.get(where.messageId) === where.phoneE164,
      updateMany: async ({ where }: { where: { messageId: string } }) => ({
        count: Number(receipts.delete(where.messageId)),
      }),
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  } as unknown as PrismaClient;
  const link = issueLink(phone, 'owner', 'S001');
  const send = (from = phone, group: string | null = null, channel = 'test-channel') =>
    recordConnectionMessage(db, 'Connect ' + link.code, from, group, channel);
  const poll = (id = 'owner', store = 'S001', from = phone) =>
    connectOwner(db, id, store, 'finish', from, link.code);
  return { db, link, member, taken, create, receipts, send, poll };
}

it('links once after private proof, without retaining the code', async () => {
  const f = fixture();
  expect(await f.poll()).toEqual({ connected: false });
  await f.send();
  await f.send();
  expect(f.receipts.size).toBe(1);
  expect([...f.receipts.keys()][0]).not.toContain(f.link.code);
  expect(await f.poll()).toEqual({ connected: true, ending: '0142' });
  expect(f.create).toHaveBeenCalledWith({
    data: expect.objectContaining({ storeId: 'S001', phoneE164: phone, role: 'OWNER' }),
  });
  expect(await f.poll()).toEqual({ connected: false });
  expect(f.create).toHaveBeenCalledTimes(1);
});
it('ignores other senders, groups, unconfigured webhooks and unrelated commands', async () => {
  const f = fixture();
  expect(await recordConnectionMessage(f.db, 'Login', phone, null, 'test-channel')).toBe(false);
  await f.send(phone, 'group');
  await f.send(phone, null, 'another');
  delete process.env.WHATSAPP_APP_SECRET;
  await f.send();
  expect(f.receipts.size).toBe(0);
  process.env.WHATSAPP_APP_SECRET = 'test-only';
  await f.send(other);
  expect(await f.poll()).toEqual({ connected: false });
  expect(f.create).not.toHaveBeenCalled();
});
it('binds the proof to phone, account and store and expires it', async () => {
  jest.useFakeTimers();
  const f = fixture();
  await f.send();
  for (const call of [f.poll('stranger'), f.poll('owner', 'S002'), f.poll('owner', 'S001', other)]) {
    await expect(call).rejects.toMatchObject({ status: 400 });
  }
  jest.advanceTimersByTime(301000);
  await expect(f.poll()).rejects.toMatchObject({ status: 400 });
  expect(f.create).not.toHaveBeenCalled();
});
it('blocks revoked ownership and existing directory numbers', async () => {
  const f = fixture();
  await f.send();
  f.member.mockResolvedValueOnce(null);
  await expect(f.poll()).rejects.toMatchObject({ status: 403 });
  f.taken.mockResolvedValue({ storeId: 'S002' });
  await expect(f.poll()).rejects.toMatchObject({ status: 409 });
  expect(f.create).not.toHaveBeenCalled();
});

test('status scopes the membership query without comparing a legacy varchar to a database enum', async () => {
  const f = fixture();
  await expect(connectOwner(f.db, 'owner', 'S001', 'status')).resolves.toMatchObject({ connected: false });
  expect(f.member.mock.calls[0][0].where).toEqual({ userId: 'owner', storeId: 'S001' });
  expect(f.member.mock.calls[0][0].select.role).toBe(true);
});

test.each(['MANAGER', 'STAFF'])('denies %s access to owner connection status', async (role) => {
  const f = fixture();
  f.member.mockResolvedValueOnce({ role, store: { active: true }, user: { isActive: true, planStatus: 'active' } });
  await expect(connectOwner(f.db, 'owner', 'S001', 'status')).rejects.toMatchObject({ status: 403 });
});

test.each(['WHATSAPP_APP_SECRET', 'WHATSAPP_PHONE_NUMBER_ID', 'OPS_WHATSAPP_DISPLAY_NUMBER'])(
  'reports unavailable before collecting a number when missing %s', async key => {
    const f = fixture();
    delete process.env[key];
    await expect(connectOwner(f.db, 'owner', 'S001', 'status')).resolves.toEqual({ connected: false, linkingReady: false });
    await expect(connectOwner(f.db, 'owner', 'S001', 'start', phone)).rejects.toMatchObject({ status: 503 });
    expect(f.create).not.toHaveBeenCalled();
  }
);
