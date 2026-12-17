import type { PrismaClient } from '@prisma/client';
import { runGmailActionDigests } from '../digestJob';
import { postToStoreGroups, sendWhatsAppTextOrTemplate } from '../../whatsappMessaging';

jest.mock('../../requestLog', () => ({ logApp: jest.fn(), logAppError: jest.fn() }));
jest.mock('../connection', () => ({
  loadActiveGmailRefreshToken: async () => ({
    email: 'test@example.invalid', rules: [{ label: 'overdue', mode: 'alert', route: 'group' }],
  }),
  touchGmailSync: jest.fn(),
}));
jest.mock('../oauth', () => ({ gmailClientFromRefreshToken: async () => ({}) }));
jest.mock('../../whatsappMessaging', () => ({
  isSendableWhatsAppPhone: () => true,
  postToStoreGroups: jest.fn().mockResolvedValue(1),
  sendWhatsAppTextOrTemplate: jest.fn().mockResolvedValue(true),
}));
jest.mock('googleapis', () => ({
  google: { gmail: () => ({ users: { messages: {
    list: async () => ({ data: { messages: ['999','1000','1500','2000'].map(id => ({ id })) } }),
    get: async ({ id }: { id: string }) => ({ data: {
      internalDate: id, payload: { headers: [{ name: 'Subject', value: id === '1000' ? 'Overdue group' : 'Final notice ' + id }] },
    } }),
  } } }) },
}));

test('claims one scan window and separates private and group alerts', async () => {
  const row = { storeId: 'S001', lastSyncAt: new Date(1000), updatedAt: new Date(500) };
  const updateMany = jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
  const db = {
    gmailConnection: { findMany: async () => [row], updateMany },
    userDirectory: { findMany: async () => [{ storeId: 'S001', role: 'OWNER', phoneE164: '+12025550142' }] },
    storeConfig: { findUnique: async () => ({ storeName: 'Example' }) },
  } as unknown as PrismaClient;
  const now = new Date(2000);
  expect((await runGmailActionDigests(db, now)).sent).toBe(2);
  expect(updateMany).toHaveBeenCalledWith({ where: { ...row, status: 'active' }, data: { lastSyncAt: now, lastError: null } });
  expect((await runGmailActionDigests(db, now)).sent).toBe(0);
  expect(postToStoreGroups).toHaveBeenCalledTimes(1);
  expect(sendWhatsAppTextOrTemplate).toHaveBeenCalledTimes(1);
  const group = jest.mocked(postToStoreGroups).mock.calls[0][2];
  const dm = jest.mocked(sendWhatsAppTextOrTemplate).mock.calls[0][2];
  expect(group).toContain('Overdue group');
  expect(group).not.toContain('Final notice');
  expect(dm).toContain('Final notice 1500');
  expect(dm).not.toMatch(/Overdue group|999|2000/);
});
