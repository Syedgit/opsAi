import type { PrismaClient } from '@prisma/client';
import { answerChatClose, looksLikeTypedClose, typedCloseReport } from '../chatClose';
import { createPendingAction } from '../../pendingActionService';
import type { Understanding } from '../schema';

jest.mock('../../pendingActionService', () => ({
  createPendingAction: jest.fn().mockResolvedValue('action-1'),
}));

const close: Understanding = {
  kind: 'daily_close',
  confidence: 0.9,
  needsReview: [],
  reports: [
    {
      storeHint: 'Test-Store',
      reportDate: '2026-12-08',
      cashSales: 113,
      cardSales: 130,
      fuelSales: null,
      fuelGallons: 2706.55,
      payouts: [],
      reportedDeposit: 995,
    },
  ],
};

const prisma = {
  messageLog: {
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
  },
  userStore: { findMany: jest.fn().mockResolvedValue([]) },
  storeConfig: {
    findMany: jest.fn().mockResolvedValue([
      { storeId: 'S002', storeName: 'Test-Store', timezone: 'America/New_York', profileJson: { gallonCommission: 0.16 } },
    ]),
    findUnique: jest.fn().mockResolvedValue({
      storeName: 'Test-Store',
      profileJson: { gallonCommission: 0.16 },
    }),
  },
  pendingActions: { findMany: jest.fn().mockResolvedValue([]) },
} as unknown as PrismaClient;

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.messageLog.count as jest.Mock).mockResolvedValue(0);
  (prisma.messageLog.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.pendingActions.findMany as jest.Mock).mockResolvedValue([]);
});

describe('typed close in the app', () => {
  it('treats a number line as a close and a question as a question', () => {
    expect(looksLikeTypedClose('cash 298 card 1355 gas 1440')).toBe(true);
    expect(looksLikeTypedClose('what is expiring')).toBe(false);
    expect(looksLikeTypedClose('how much cash on 11/30')).toBe(false);
    expect(looksLikeTypedClose('ok')).toBe(false);
  });

  it('keeps gas as gallons', () => {
    const report = typedCloseReport('store credit 130 store cash 113 gas 2706.55 deposit 995');
    expect(report).toMatchObject({
      cardSales: 130,
      cashSales: 113,
      fuelSales: null,
      fuelGallons: 2706.55,
      reportedDeposit: 995,
    });
  });

  it('replies with the sales receipt and waits for save', async () => {
    const reply = await answerChatClose(prisma, {
      userId: 'user-1',
      storeId: 'S002',
      text: 'cash 113 card 130 gas 2706.55',
      understander: { understand: async () => close },
    });
    expect(reply.handled).toBe(true);
    expect(reply.needsConfirmation).toBe(true);
    expect(reply.answer).toContain('Gallons: 2,706.55');
    expect(reply.answer).toContain('Commission: $433.05');
    expect(reply.answer).toContain('Credit: $130');
    expect(reply.answer).toContain('Cash: $113');
    expect(reply.answer).toContain('Store cash: $113');
    expect(reply.answer).toContain('Store credit: $130');
    expect(reply.answer).toContain('Deposit: $995');
    expect(reply.answer).toContain('Reply OK to save');
    expect(reply.answer).not.toMatch(/Card:/);
    expect(createPendingAction).toHaveBeenCalledWith(
      prisma,
      'web:user-1',
      'S002',
      'STORE_SALES',
      expect.objectContaining({ _kind: 'daily_close', gallons: 2706.55 }),
      0.9,
      expect.stringMatching(/^web-close:/)
    );
  });

  it('files the same receipt when picture reading is off', async () => {
    const reply = await answerChatClose(prisma, {
      userId: 'user-1',
      storeId: 'S002',
      text: 'cash 113 card 130 gas 2706.55 deposit 995',
      understander: null,
    });
    expect(reply.answer).toContain('Gallons: 2,706.55');
    expect(reply.answer).toContain('Commission: $433.05');
    expect(reply.needsConfirmation).toBe(true);
  });

  it('leaves a question on the chat path', async () => {
    const reply = await answerChatClose(prisma, {
      userId: 'user-1',
      storeId: 'S002',
      text: 'what is expiring',
      understander: { understand: async () => close },
    });
    expect(reply.handled).toBe(false);
    expect(createPendingAction).not.toHaveBeenCalled();
  });
});
