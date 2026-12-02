import type { PrismaClient } from '@prisma/client';
import { queryRecords } from '../records';

const tz = 'America/New_York';
const now = new Date('2026-12-01T23:00:00Z');

function fakePrisma(rows: Array<{ type: string; createdAt: Date; payloadJson: unknown }>) {
  return { pendingActions: { findMany: async () => rows } } as unknown as PrismaClient;
}

const bill = (iso: string, vendor: string, total: number, paid: boolean) => ({
  type: 'INVOICE_EXPENSE',
  createdAt: new Date(`${iso}T15:00:00Z`),
  payloadJson: {
    _kind: 'invoice',
    vendor,
    invoice: {
      vendorName: vendor,
      invoiceNumber: null,
      invoiceDate: null,
      total,
      lineItems: [],
      paymentStatus: paid ? 'paid_cash' : 'unpaid',
      payments: paid ? [{ amount: total, method: 'cash' }] : [],
    },
  },
});

describe('queryRecords', () => {
  const prisma = fakePrisma([
    bill('2026-11-08', 'LA PROVEEDORA', 1061.53, true),
    bill('2026-11-21', 'Empire Snacks', 181.44, false),
    bill('2026-11-22', 'Empire Snacks', 50, true),
    { type: 'INVOICE_EXPENSE', createdAt: new Date('2026-11-22T15:00:00Z'), payloadJson: { vendor: 'Emporium', amount: 120 } },
    bill('2026-10-02', 'Old Vendor', 999, true),
  ]);
  const store = { storeId: 'S1', timeZone: tz, booksEnrolled: true };

  it('totals and groups bills by vendor for the range only', async () => {
    const out = await queryRecords(prisma, store, { record: 'bills', from: '2026-11-01', to: '2026-11-30', group_by: 'vendor' }, now);
    expect(out.count).toBe(4);
    expect(out.totals).toMatchObject({ total: 1412.97, open: 181.44 });
    expect(out.groups).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'Empire Snacks', count: 2, total: 231.44, open: 181.44 })])
    );
  });

  it('filters by vendor and status', async () => {
    const out = await queryRecords(prisma, store, { record: 'bills', from: '2026-11-01', to: '2026-11-30', vendor: 'empire', status: 'open' }, now);
    expect(out.count).toBe(1);
    expect(out.rows).toEqual([expect.objectContaining({ vendor: 'Empire Snacks', open: 181.44, status: 'open' })]);
  });

  it('keeps Books money behind enrollment and rejects unknown sets', async () => {
    expect(await queryRecords(prisma, { ...store, booksEnrolled: false }, { record: 'bills' }, now)).toHaveProperty('error');
    expect(await queryRecords(prisma, store, { record: 'payroll' }, now)).toHaveProperty('error');
  });
});
