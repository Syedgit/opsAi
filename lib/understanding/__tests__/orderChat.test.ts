import type { PrismaClient } from '@prisma/client';
import { parseOrderChat, tryOrderChatCorrection } from '../orderChat';

const PHONE = '+15550001111';

function orderPayload(vendor = 'ABC') {
  return {
    _kind: 'order',
    vendor,
    vendor_category: vendor === 'ABC' ? 'drinks' : null,
    vendors_catalog: [{ name: 'ABC', category: 'drinks' }],
    order: {
      storeHint: null,
      vendorHint: vendor === 'Unknown' ? null : vendor,
      items: [{ description: 'Pepsi', quantity: 1, unit: 'case' }],
    },
    checks: [{ id: 'store_not_named', status: 'warn', message: 'No store name found' }],
    needs_review: [],
    order_batch_id: 'abc',
    vendor_groups: [{ vendor, items: [{ name: 'Pepsi', qty: 1, unit: 'case' }] }],
  };
}

function prismaFor(row: Record<string, unknown> | null, pending: Record<string, unknown>[] = []) {
  const update = jest.fn().mockResolvedValue({});
  const prisma = {
    userDirectory: {
      findUnique: jest.fn().mockResolvedValue({ role: 'OWNER', isActive: true }),
    },
    userStore: {
      findMany: jest
        .fn()
        .mockResolvedValueOnce([{ userId: 'u1', role: 'OWNER' }])
        .mockResolvedValueOnce([
          { storeId: 'S002', role: 'OWNER' },
          { storeId: 'S009', role: 'OWNER' },
        ]),
    },
    storeConfig: {
      findMany: jest.fn().mockResolvedValue([
        {
          storeId: 'S002',
          storeName: 'Test-Store',
          timezone: 'America/New_York',
          profileJson: { vendors: [{ name: 'ABC', category: 'drinks' }] },
        },
        {
          storeId: 'S009',
          storeName: 'Rockaway',
          timezone: 'America/New_York',
          profileJson: {
            vendors: [
              { name: 'ABC', category: 'drinks' },
              { name: 'HLA', category: 'cigarettes' },
            ],
          },
        },
      ]),
    },
    pendingActions: {
      findMany: jest.fn().mockResolvedValue(pending),
      findFirst: jest.fn().mockResolvedValue(row),
      update,
    },
  };
  return { prisma: prisma as unknown as PrismaClient, update };
}

describe('parseOrderChat', () => {
  it('reads a store, a vendor, or both', () => {
    expect(parseOrderChat('save it to Rockaway')).toMatchObject({ storeName: 'Rockaway' });
    expect(parseOrderChat('store Rockaway')).toMatchObject({ storeName: 'Rockaway' });
    expect(parseOrderChat('vendor ABC')).toMatchObject({ vendorName: 'ABC' });
    expect(parseOrderChat('vendor is HLA')).toMatchObject({ vendorName: 'HLA' });
    expect(parseOrderChat('save it to Rockaway vendor ABC')).toMatchObject({
      storeName: 'Rockaway',
      vendorName: 'ABC',
    });
    expect(parseOrderChat('Rockaway')).toMatchObject({ storeName: 'Rockaway', bare: true });
  });

  it('keeps a quoted confirmation as a correction, and a fresh list as a new order', () => {
    const quoted = [
      'Order · Test-Store',
      'Vendor: ABC (Drinks)',
      '1 case Pepsi',
      '2 case Coke',
      'Please confirm this list so we can send this order to ABC.',
      'Reply OK',
      'save it to Rockaway',
    ].join('\n');
    expect(parseOrderChat(quoted)).toMatchObject({ storeName: 'Rockaway', quoted: true });
    expect(parseOrderChat('1 case Pepsi\n2 case Coke\nsave it to Rockaway')).toBeNull();
    expect(parseOrderChat('thanks')).toBeNull();
  });
});

describe('tryOrderChatCorrection', () => {
  it('moves a saved order when they say the store', async () => {
    const { prisma, update } = prismaFor({
      actionId: 'a1',
      storeId: 'S002',
      type: 'ORDER_REQUEST',
      status: 'CONFIRMED',
      payloadJson: orderPayload(),
    });
    const result = await tryOrderChatCorrection(prisma, PHONE, 'S002', 'save it to Rockaway');
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { actionId: 'a1' },
        data: expect.objectContaining({ storeId: 'S009' }),
      })
    );
    expect(result?.message).toContain('Rockaway');
    expect(result?.message).toContain('Sales → Orders');
    expect(result?.storeId).toBe('S009');
  });

  it('sets a missing vendor on the order that is still waiting', async () => {
    const pending = {
      actionId: 'a2',
      phoneE164: PHONE,
      storeId: 'S002',
      type: 'ORDER_REQUEST',
      status: 'PENDING',
      payloadJson: orderPayload('Unknown'),
      messageIdInbound: 'm1',
      expiresAt: new Date(Date.now() + 60_000),
    };
    const { prisma, update } = prismaFor(null, [pending]);
    const result = await tryOrderChatCorrection(prisma, PHONE, 'S002', 'vendor ABC');
    expect(update).toHaveBeenCalled();
    const saved = update.mock.calls[0][0].data.payloadJson as { vendor: string };
    expect(saved.vendor).toBe('ABC');
    expect(result?.message).toContain('Reply OK');
    expect(result?.message).toContain('ABC');
  });

  it('says so when there is no order to change', async () => {
    const { prisma, update } = prismaFor(null);
    const result = await tryOrderChatCorrection(prisma, PHONE, 'S002', 'save it to Rockaway');
    expect(update).not.toHaveBeenCalled();
    expect(result?.message).toContain("don't have a recent order");
  });

  it('leaves a bare word alone when nothing is waiting', async () => {
    const { prisma } = prismaFor(null);
    expect(await tryOrderChatCorrection(prisma, PHONE, 'S002', 'Rockaway')).toBeNull();
  });
});
