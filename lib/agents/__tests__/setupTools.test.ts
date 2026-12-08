import type { PrismaClient } from '@prisma/client';
import { describePriorities, interpretPriorityAsk, saveTask, setPriorities, setShift } from '../setupTools';
import { defaultSetup } from '../../tasks/storeSetup';
import { looksLikeAiChatQuestion } from '../../aiChatAsk';

jest.mock('../../publishSchedule', () => ({
  publishDashboardSchedule: jest.fn(async () => ({ ok: true, actionId: 'a1', posted: 0, via: 'none' })),
}));
jest.mock('../../whatsappMessaging', () => ({ managerPhonesForStore: jest.fn(async () => ['+15550001111']) }));

import { publishDashboardSchedule } from '../../publishSchedule';

const store = { storeId: 'S1', storeName: 'Test', timeZone: 'America/New_York' };

function weekRow(weekStart: string, employees: Array<{ name: string; shifts: Array<{ date: string; start: string; end: string }> }>) {
  return {
    actionId: 'w1',
    payloadJson: {
      _kind: 'work_schedule',
      week_start: weekStart,
      schedule: {
        storeHint: null,
        weekStart,
        employees: employees.map((e) => ({
          name: e.name,
          statedTotalHours: null,
          adjustedHours: null,
          shifts: e.shifts.map((s) => ({ ...s, day: null, breakMinutes: null })),
        })),
      },
    },
  };
}

function fakePrisma(rows: unknown[]) {
  return {
    storeConfig: { findUnique: async () => ({ setupJson: null }) },
    pendingActions: { findMany: async () => rows, update: jest.fn(async () => ({})) },
  } as unknown as PrismaClient;
}

describe('setShift', () => {
  beforeEach(() => (publishDashboardSchedule as jest.Mock).mockClear());

  it('adds a shift to the right week and keeps everyone else', async () => {
    const prisma = fakePrisma([weekRow('2026-11-29', [{ name: 'Sam', shifts: [{ date: '2026-11-30', start: '9a', end: '5p' }] }])]);
    const out = await setShift(prisma, store, { employee: 'abc', date: '2026-12-02', start: '08:00', end: '14:00' });
    expect(out).toMatchObject({ saved: true, change: 'added', weekStart: '2026-11-29' });
    const sent = (publishDashboardSchedule as jest.Mock).mock.calls[0][1];
    expect(sent.postToGroup).toBe(false);
    expect(sent.employees).toEqual([
      { name: 'Sam', shifts: [expect.objectContaining({ date: '2026-11-30', start: '9a', end: '5p' })] },
      { name: 'abc', shifts: [expect.objectContaining({ date: '2026-12-02', start: '08:00', end: '14:00' })] },
    ]);
  });

  it('replaces that day for the same person instead of adding a second shift', async () => {
    const prisma = fakePrisma([weekRow('2026-11-29', [{ name: 'ABC', shifts: [{ date: '2026-12-02', start: '9a', end: '5p' }] }])]);
    const out = await setShift(prisma, store, { employee: 'abc', date: '2026-12-02', start: '08:00', end: '14:00' });
    expect(out).toMatchObject({ change: 'changed', employee: 'ABC' });
    expect((publishDashboardSchedule as jest.Mock).mock.calls[0][1].employees[0].shifts).toHaveLength(1);
  });

  it('retires the week when its last shift is removed', async () => {
    const prisma = fakePrisma([weekRow('2026-11-29', [{ name: 'abc', shifts: [{ date: '2026-12-02', start: '8a', end: '2p' }] }])]);
    const out = await setShift(prisma, store, { employee: 'abc', date: '2026-12-02', remove: true });
    expect(out).toMatchObject({ saved: true, change: 'removed' });
    expect(publishDashboardSchedule).not.toHaveBeenCalled();
    expect((prisma.pendingActions.update as jest.Mock).mock.calls[0][0]).toEqual({ where: { actionId: 'w1' }, data: { status: 'CANCELLED' } });
  });

  it('asks for what is missing', async () => {
    const prisma = fakePrisma([]);
    expect(await setShift(prisma, store, { employee: 'abc', date: '2026-12-02' })).toHaveProperty('error');
    expect(await setShift(prisma, store, { employee: 'abc', date: 'tomorrow', start: '08:00', end: '14:00' })).toHaveProperty('error');
  });
});

describe('saveTask', () => {
  it('validates like the app form and reports what was saved', async () => {
    const create = jest.fn(async ({ data }) => ({ id: 't1', ...data }));
    const prisma = { taskTemplate: { count: async () => 3, create } } as unknown as PrismaClient;
    const out = await saveTask(prisma, store, { title: 'Wipe coffee station', startTime: '07:00', evidence: 'photo' });
    expect(out).toMatchObject({ saved: true, change: 'created', title: 'Wipe coffee station', proof: 'photo' });
    expect(create.mock.calls[0][0].data).toMatchObject({ startTime: '07:00', daysOfWeek: [0, 1, 2, 3, 4, 5, 6], storeId: 'S1' });
    expect(await saveTask(prisma, store, { title: 'Bad', startTime: 'soon' })).toHaveProperty('error');
  });

  it('changes only the given fields of an existing task', async () => {
    const existing = {
      id: 't1', storeId: 'S1', title: 'Restroom', instructions: null, category: 'cleanliness', standardId: null, criticality: null,
      minValue: null, maxValue: null, unit: null, fallback: null, shift: null, startTime: '08:00', endTime: '14:00', repeatEveryMinutes: 120,
      frequency: 'weekly', intervalDays: null, monthDays: [], anchorDate: null, daysOfWeek: [0, 1, 2, 3, 4, 5, 6], evidence: 'photo',
      photoCheck: null, points: 1, remindEveryMinutes: 15, escalateAfterMinutes: 60, lateAfterMinutes: 60, active: true,
      createdAt: new Date(), updatedAt: new Date(),
    };
    const update = jest.fn(async ({ data }) => ({ ...existing, ...data }));
    const prisma = { taskTemplate: { findFirst: async () => existing, update } } as unknown as PrismaClient;
    const out = await saveTask(prisma, store, { id: 't1', active: false });
    expect(out).toMatchObject({ change: 'updated', active: false, title: 'Restroom' });
    expect(update.mock.calls[0][0].data).toMatchObject({ active: false, repeatEveryMinutes: 120, endTime: '14:00' });
  });
});

describe('WhatsApp gate sends setup requests to the agent', () => {
  it.each([
    'employee abc will work tomorrow 8am to 2pm',
    'sam works friday 3p-11p',
    'add a task to clean the pumps at 7am',
    'pause the bank deposit reminder',
    'turn off task alerts',
  ])('%s', (text) => expect(looksLikeAiChatQuestion(text)).toBe(true));

  it('still leaves staff data entries alone', () => {
    expect(looksLikeAiChatQuestion('cash 500 card 1200')).toBe(false);
  });
});

describe('priorities from chat', () => {
  it('reads a direct ask and leaves Gmail rules alone', () => {
    expect(interpretPriorityAsk('turn on inspection')).toEqual({ kind: 'set', patch: { inspection: true } });
    expect(interpretPriorityAsk('turn off daily finances')).toEqual({ kind: 'set', patch: { finances: false } });
    expect(interpretPriorityAsk('what is the daily brief')).toEqual({ kind: 'show' });
    expect(interpretPriorityAsk('alert me when mail from billing@x.com contains invoice')).toBeNull();
    expect(interpretPriorityAsk('who worked yesterday')).toBeNull();
  });

  it('saves the switch on the same setup the app uses', async () => {
    const setup = defaultSetup('gas_station');
    const update = jest.fn(async () => ({}));
    const prisma = {
      storeConfig: {
        findUnique: async () => ({ setupJson: setup }),
        update,
      },
    } as unknown as PrismaClient;
    const out = await setPriorities(prisma, store, { inspection: true });
    expect(out).toMatchObject({ saved: true, priorities: { inspection: true, finances: true } });
    expect(describePriorities(out)).toContain('inspector list is only for 7-Eleven');
    expect(update).toHaveBeenCalledWith({
      where: { storeId: 'S1' },
      data: expect.objectContaining({
        setupJson: expect.objectContaining({
          storeType: 'gas_station',
          priorities: expect.objectContaining({ inspection: true, finances: true }),
        }),
      }),
    });
  });
});
