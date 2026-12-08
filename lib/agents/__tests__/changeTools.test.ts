import type { PrismaClient } from '@prisma/client';
import { planFixEntry, planRecordExpense } from '../changeTools';
import { createToolExecutor, saysYes } from '../agentTools';
import { looksLikeAiChatQuestion } from '../../aiChatAsk';

jest.mock('../../whatsappMessaging', () => ({ sendWelcomeTemplate: jest.fn(async () => true) }));

const store = { storeId: 'S1', storeName: 'Test', timeZone: 'America/New_York' };

function invoiceRow() {
  return {
    actionId: 'inv1',
    storeId: 'S1',
    status: 'CONFIRMED',
    type: 'INVOICE_EXPENSE',
    payloadJson: {
      _kind: 'invoice',
      vendor: 'Pepsi',
      invoice: { vendorName: 'Pepsi', invoiceNumber: '4471', invoiceDate: '2026-11-20', total: 812.4, paymentStatus: 'unpaid', payments: [], lineItems: [] },
    },
  };
}

function fakePrisma(row = invoiceRow()) {
  const update = jest.fn(async () => ({}));
  const prisma = {
    pendingActions: { findFirst: async ({ where }: { where: { actionId: string } }) => (where.actionId === row.actionId ? row : null), update },
  } as unknown as PrismaClient;
  return { prisma, update };
}

describe('planFixEntry', () => {
  it('previews an unpaid invoice becoming paid by check, and only writes on apply', async () => {
    const { prisma, update } = fakePrisma();
    const plan = await planFixEntry(prisma, store, { entry_id: 'inv1', changes: [{ field: 'paid', value: '$812.40' }], paid_by: 'check' });
    if ('error' in plan) throw new Error(plan.error);
    expect(plan.preview.changes).toEqual({
      paid: { from: 0, to: 812.4 },
      paidHow: { from: null, to: 'check' },
      open: { from: 812.4, to: 0 },
    });
    expect(update).not.toHaveBeenCalled();
    const saved = await plan.apply();
    expect(saved).toMatchObject({ saved: true, entry_id: 'inv1' });
    const written = (update.mock.calls[0] as unknown as [{ data: { payloadJson: { invoice: { paymentStatus: string } } } }])[0];
    expect(written.data.payloadJson.invoice.paymentStatus).toBe('paid_other');
  });

  it('paying in full clears a stored "still owed" instead of growing the total', async () => {
    const row = invoiceRow();
    (row.payloadJson.invoice as Record<string, unknown>).remainingDue = 812.4;
    const plan = await planFixEntry(fakePrisma(row).prisma, store, { entry_id: 'inv1', changes: [{ field: 'paid', value: '812.40' }], paid_by: 'check' });
    if ('error' in plan) throw new Error(plan.error);
    expect(plan.preview.changes).not.toHaveProperty('total');
    expect(plan.preview.changes).toMatchObject({ open: { from: 812.4, to: 0 } });
  });

  it('refuses entries that are not confirmed, unknown fields, and no-op changes', async () => {
    expect(await planFixEntry(fakePrisma({ ...invoiceRow(), status: 'PENDING' }).prisma, store, { entry_id: 'inv1', changes: [{ field: 'paid', value: '1' }] })).toHaveProperty('error');
    expect(await planFixEntry(fakePrisma().prisma, store, { entry_id: 'inv1', changes: [{ field: 'color', value: 'red' }] })).toHaveProperty('error');
    expect(await planFixEntry(fakePrisma().prisma, store, { entry_id: 'inv1', changes: [{ field: 'total', value: '812.40' }] })).toHaveProperty('error');
    expect(await planFixEntry(fakePrisma().prisma, store, { entry_id: 'nope', changes: [{ field: 'paid', value: '1' }] })).toHaveProperty('error');
  });
});

describe('confirm gate', () => {
  const args = { entry_id: 'inv1', changes: [{ field: 'paid', value: '812.40' }], paid_by: 'check' };

  async function preview() {
    const { prisma } = fakePrisma();
    const run = createToolExecutor(prisma, store, 'the pepsi invoice was paid by check');
    return (await run('fix_entry', args)).data as { change_id: string; needs_confirmation: boolean };
  }

  it('first call only previews', async () => {
    const { prisma, update } = fakePrisma();
    const out = (await createToolExecutor(prisma, store, 'pepsi was paid').call(null, 'fix_entry', args)).data;
    expect(out).toMatchObject({ needs_confirmation: true, change_id: expect.stringMatching(/^[0-9a-f]{10}$/) });
    expect(update).not.toHaveBeenCalled();
  });

  it('saves only after the owner says yes to the change shown in the previous reply', async () => {
    const { change_id } = await preview();
    const history = [
      { role: 'user', text: 'the pepsi invoice was paid by check' },
      { role: 'assistant', text: 'Mark Pepsi #4471 paid? Reply yes to save.', data: `fix_entry(...) → {"change_id":"${change_id}","needs_confirmation":true}` },
    ];

    const noYes = fakePrisma();
    const ran = await createToolExecutor(noYes.prisma, { ...store, history }, 'actually wait').call(null, 'fix_entry', { ...args, confirm: change_id });
    expect(ran.data).toMatchObject({ needs_confirmation: true });
    expect(noYes.update).not.toHaveBeenCalled();

    const notShown = fakePrisma();
    await createToolExecutor(notShown.prisma, store, 'yes').call(null, 'fix_entry', { ...args, confirm: change_id });
    expect(notShown.update).not.toHaveBeenCalled();

    const otherChange = fakePrisma();
    await createToolExecutor(otherChange.prisma, { ...store, history }, 'yes').call(null, 'fix_entry', {
      ...args,
      changes: [{ field: 'paid', value: '800' }],
      confirm: change_id,
    });
    expect(otherChange.update).not.toHaveBeenCalled();

    const ok = fakePrisma();
    const saved = await createToolExecutor(ok.prisma, { ...store, history }, 'yes').call(null, 'fix_entry', { ...args, confirm: change_id });
    expect(saved.data).toMatchObject({ saved: true });
    expect(ok.update).toHaveBeenCalledTimes(1);
  });

  it('team changes need a known person chatting', async () => {
    const { prisma } = fakePrisma();
    const out = await createToolExecutor(prisma, store, 'add 7325550100 as staff').call(null, 'save_person', { phone: '7325550100' });
    expect(out.data).toHaveProperty('error');
  });
});

describe('planRecordExpense', () => {
  it('previews rent onto expenses and writes a confirmed expense only on apply', async () => {
    const create = jest.fn(async ({ data }: { data: { actionId?: string } }) => ({ actionId: 'exp1', ...data }));
    const prisma = { pendingActions: { create } } as unknown as PrismaClient;
    const plan = await planRecordExpense(prisma, store, {
      category: 'rent',
      amount: 2500,
      description: 'December rent',
      date: '2026-12-01',
    });
    if ('error' in plan) throw new Error(plan.error);
    expect(plan.preview).toMatchObject({ table: 'expenses', category: 'Rent', amount: 2500, date: '2026-12-01' });
    expect(create).not.toHaveBeenCalled();
    const saved = await plan.apply();
    expect(saved).toMatchObject({ saved: true, table: 'expenses', entry_id: 'exp1' });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'PAID_OUT',
        status: 'CONFIRMED',
        storeId: 'S1',
        payloadJson: expect.objectContaining({
          _kind: 'expense',
          category: 'Rent',
          amount: 2500,
          report_date: '2026-12-01',
          description: 'December rent',
        }),
      }),
      select: { actionId: true },
    });
  });

  it('accepts any named cost and still requires an amount', async () => {
    const prisma = { pendingActions: { create: jest.fn() } } as unknown as PrismaClient;
    const electric = await planRecordExpense(prisma, store, { category: 'electric bill', amount: 300 });
    if ('error' in electric) throw new Error(electric.error);
    expect(electric.preview).toMatchObject({ category: 'Electric Bill', amount: 300 });
    expect(await planRecordExpense(prisma, store, { category: 'rent', amount: 0 })).toHaveProperty('error');
    expect(await planRecordExpense(prisma, store, { amount: 40 })).toHaveProperty('error');
  });
});

describe('yes detection and WhatsApp routing', () => {
  it.each(['yes', 'Yes please', 'ok', 'go ahead', 'confirm'])('"%s" approves', (t) => expect(saysYes(t)).toBe(true));
  it.each(['no', 'wait', 'make it 800 instead'])('"%s" does not', (t) => expect(saysYes(t)).toBe(false));

  it.each([
    'the pepsi invoice was paid',
    'mark the coke bill paid',
    "tuesday's card should be 1240",
    'make sam a manager',
    'remove maria from whatsapp',
    'clear the restroom task',
    'record rent of $2500',
  ])('"%s" reaches the agent', (t) => expect(looksLikeAiChatQuestion(t)).toBe(true));

  it.each(['FIX paid 500', 'cash 500 card 1200', 'paid out 40 ice'])('"%s" stays on the entry path', (t) =>
    expect(looksLikeAiChatQuestion(t)).toBe(false)
  );
});
