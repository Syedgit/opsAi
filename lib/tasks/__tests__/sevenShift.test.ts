import { tryTaskEvidence } from '../evidence';
import { defaultSetup } from '../storeSetup';
import { answerLabelMessage } from '../productLabels';
import { shiftRoster } from '../sevenShift';

const setupJson = defaultSetup('seven_eleven');
const now = new Date('2026-12-15T17:00:00Z');
const members = [{ role: 'STAFF', name: 'Casey', phoneE164: 'one' }, { role: 'STAFF', name: 'Lee', phoneE164: 'two' }];
const schedule = { weekStart: '2026-12-13', employees: [
  { name: 'Casey', shifts: [{ day: 'Tuesday', start: '22:00', end: '06:00' }] },
  { name: 'Lee', shifts: [{ day: 'Wednesday', start: '06:00', end: '14:00' }] },
] };
it('assigns overnight shifts, handles handoff and rejects ambiguous names', async () => {
  const db = {
    userDirectory: { findMany: jest.fn().mockResolvedValue(members) },
    pendingActions: { findMany: jest.fn().mockResolvedValue([{ payloadJson: { schedule } }]) },
  };
  const load = () => shiftRoster(db as never, 'A', 'America/New_York');
  const roster = await load();
  expect(roster.at(new Date('2026-12-16T07:00Z'))).toEqual([members[0]]);
  expect(roster.at(new Date('2026-12-16T11:00Z'))).toEqual([members[1]]);
  expect(roster.at(new Date('2026-12-23T07:00Z'))).toEqual([]);
  expect(roster.completedBy('two')).toBe('Lee');
  expect(db.userDirectory.findMany.mock.calls[0][0].where).toEqual({ storeId: 'A', isActive: true });
  expect(db.pendingActions.findMany.mock.calls[0][0].where).toMatchObject({ storeId: 'A', status: 'CONFIRMED' });
  db.userDirectory.findMany.mockResolvedValue([...members, { ...members[0], phoneE164: 'three' }]);
  expect((await load()).at(new Date('2026-12-16T07:00Z'))).toEqual([]);
});

function inventory(setup = setupJson) {
  const rows: Record<string, unknown>[] = [];
  const db = {
    storeConfig: { findUnique: async () => ({ setupJson: setup, timezone: 'America/New_York' }) },
    taskTemplate: {
      findMany: async () => rows.map(r => ({ ...r })),
      create: async ({ data }: { data: object }) => { const row = { ...data, id: String(rows.length) }; rows.push(row); return row; },
      update: jest.fn(),
    },
    taskRun: { updateMany: jest.fn() },
  };
  return { rows, update: db.taskTemplate.update, ask: (text: string) => answerLabelMessage(db as never, 'A', text, now) };
}
it('keeps two containers and requires an explicit replacement', async () => {
  const { ask, rows, update } = inventory();
  await ask('Creamer 1 expires 2026-12-16\nCreamer 2 expires 2026-12-17');
  expect(rows.map(r => r.anchorDate)).toEqual(['2026-12-16', '2026-12-17']);
  expect(rows[0]).toMatchObject({ storeId: 'A', startTime: '21:00', shift: 'Night' });
  expect(await ask('Creamer 1 expires 12/20')).toMatch(/already has/);
  expect(update).not.toHaveBeenCalled();
  await ask('replace label Creamer 1 expires 2026-12-20');
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: '0' } }));
});
it('rejects silent date rollover, duplicate names and incomplete batches', async () => {
  const { ask, rows } = inventory();
  expect(await ask('Milk expires 12/14')).toMatch(/year/);
  expect(await ask('Milk expires 12/16\nMilk expires 12/18')).toMatch(/distinct/);
  expect(await ask('Milk expires 12/16\nChili expires ???')).toMatch(/Nothing saved/);
  expect(rows).toHaveLength(0);
});
it('leaves convenience store updates unchanged', async () => {
  const { ask, update } = inventory(defaultSetup('convenience'));
  await ask('Milk expires 12/16');
  await ask('Milk expires 12/18');
  expect(update).toHaveBeenCalledTimes(1);
});

jest.mock('../../whatsappMessaging', () => ({ sendWhatsAppMessage: jest.fn(async () => true) }));

it('records who confirmed the check, and retires only explicitly pulled stock', async () => {
  const run = { id: 'r', code: 2, title: 'Nightly label check', evidence: 'text', templateId: 'night-labels-A',
    dueAt: now, alertedAt: now, lateAfterMinutes: 60, fallback: '' };
  const db = {
    storeConfig: { findUnique: async () => ({ setupJson, timezone: 'America/New_York' }) },
    taskRun: { findMany: async () => [run], update: jest.fn() },
    messageLog: { findFirst: jest.fn(), update: jest.fn() },
    taskTemplate: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const reply = (text: string) => tryTaskEvidence(db as never, { now, messageId: 'msg', phoneE164: 'staff', storeId: 'A', text });
  await reply('2 not yet');
  expect(db.taskRun.update).not.toHaveBeenCalled();
  await reply('2 done');
  expect(db.taskRun.update.mock.calls[0][0].data).toMatchObject({ status: 'DONE', completedByPhone: 'staff' });
  Object.assign(run, { templateId: 'milk', fallback: 'label-exp:milk|milk', evidence: 'either' });
  await reply('2 done');
  expect(db.taskRun.update).toHaveBeenCalledTimes(1);
  await reply('2 removed');
  expect(db.taskTemplate.updateMany.mock.calls[0][0]).toMatchObject({ where: { storeId: 'A', id: 'milk' }, data: { active: false } });
  expect(db.taskRun.update).toHaveBeenCalledTimes(2);
});
