/**
 * Changes an owner or manager can make by asking the chat agent: shifts, tasks and task alerts.
 * Each one saves through the same code the app uses (publishDashboardSchedule, TaskTemplateInputSchema,
 * withChannelPrefs), so a change made in chat is identical to one made in the app.
 */

import type { PrismaClient } from '@prisma/client';
import { dashboardModules } from '../businessProfile';
import { publishDashboardSchedule } from '../publishSchedule';
import { taskAlertsEnabled, withChannelPrefs } from '../notify/channels';
import { CATEGORY_LABEL, TASK_CATEGORIES, TaskTemplateInputSchema, describeSchedule } from '../tasks/schedule';
import {
  StoreSetupSchema,
  defaultPriorities,
  readStoredSetup,
  type BusinessPriorities,
} from '../tasks/storeSetup';
import { localDateString } from '../tasks/time';
import { storeTypeOf } from '../understanding/daySummary';
import { scheduleWeekStartOf, resolveShiftDate } from '../understanding/schedule';
import { WorkScheduleSchema } from '../understanding/schema';
import { managerPhonesForStore } from '../whatsappMessaging';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEMPLATES_PER_STORE = 100;

type Store = { storeId: string; storeName: string; timeZone: string };
type Shift = { date: string | null; day: string | null; start: string; end: string };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function weekStartsOn(prisma: PrismaClient, storeId: string): Promise<number> {
  const store = await prisma.storeConfig.findUnique({ where: { storeId }, select: { setupJson: true } });
  return storeTypeOf(store?.setupJson) === 'seven_eleven' ? 5 : 0;
}

/** Everyone's shifts for the week that contains `date`, from the saved sheet (or empty). */
async function loadWeek(prisma: PrismaClient, storeId: string, weekStart: string) {
  const rows = await prisma.pendingActions.findMany({
    where: { storeId, type: 'UNKNOWN', status: 'CONFIRMED', payloadJson: { path: ['_kind'], equals: 'work_schedule' } },
    orderBy: { createdAt: 'desc' },
    select: { actionId: true, payloadJson: true },
    take: 80,
  });
  for (const row of rows) {
    const p = row.payloadJson as { _kind?: string; week_start?: string; schedule?: unknown } | null;
    if (p?._kind !== 'work_schedule' || p.week_start !== weekStart) continue;
    const parsed = WorkScheduleSchema.safeParse(p.schedule);
    if (!parsed.success) continue;
    return {
      actionId: row.actionId as string | null,
      employees: parsed.data.employees.map((e) => ({
        name: e.name,
        shifts: e.shifts
          .filter((s) => s.start && s.end)
          .map((s) => ({ date: resolveShiftDate(s, weekStart), day: s.day, start: s.start as string, end: s.end as string })),
      })),
    };
  }
  return { actionId: null, employees: [] as Array<{ name: string; shifts: Shift[] }> };
}

/**
 * Add, change or remove one person's shift on one day. Other shifts that week stay as they are.
 * Posts the updated week to the store's WhatsApp only when asked.
 */
export async function setShift(prisma: PrismaClient, store: Store, args: Record<string, unknown>) {
  const employee = text(args.employee);
  const date = text(args.date);
  const remove = args.remove === true;
  const start = text(args.start);
  const end = text(args.end);
  if (!employee) return { error: 'Who is the shift for?' };
  if (!date || !ISO.test(date)) return { error: 'date must be YYYY-MM-DD' };
  if (!remove && (!start || !end)) return { error: 'Give a start and end time, e.g. 08:00 and 14:00.' };

  const weekStart = scheduleWeekStartOf(date, await weekStartsOn(prisma, store.storeId));
  const { actionId, employees: week } = await loadWeek(prisma, store.storeId, weekStart);
  const key = employee.toLowerCase();
  let person = week.find((e) => e.name.toLowerCase() === key);
  const hadShift = Boolean(person?.shifts.some((s) => s.date === date));
  if (remove && !hadShift) return { error: `${employee} has no shift on ${date}.`, weekStart };
  if (!person) {
    person = { name: employee, shifts: [] };
    week.push(person);
  }
  person.shifts = person.shifts.filter((s) => s.date !== date);
  if (!remove) person.shifts.push({ date, day: null, start: start as string, end: end as string });
  const employees = week.filter((e) => e.shifts.length > 0);
  if (employees.length === 0 && actionId) {
    // Last shift of the week removed: retire the week's sheet rather than save an empty one.
    await prisma.pendingActions.update({ where: { actionId }, data: { status: 'CANCELLED' } });
    return { saved: true, change: 'removed', employee: person.name, date, weekStart, weekNow: [] };
  }

  const phones = await managerPhonesForStore(prisma, store.storeId);
  const published = await publishDashboardSchedule(prisma, {
    storeId: store.storeId,
    storeName: store.storeName,
    phoneE164: phones[0] || 'chat',
    weekStart,
    employees,
    postToGroup: args.post_to_whatsapp === true,
  });
  if (!published.ok) return { error: published.error };
  return {
    saved: true,
    change: remove ? 'removed' : hadShift ? 'changed' : 'added',
    employee: person.name,
    date,
    start: remove ? null : start,
    end: remove ? null : end,
    weekStart,
    postedToWhatsApp: published.posted > 0,
    weekNow: employees.map((e) => ({ employee: e.name, shifts: e.shifts.map((s) => `${s.date} ${s.start}-${s.end}`) })),
  };
}

export async function listTasks(prisma: PrismaClient, store: Store, _args?: Record<string, unknown>) {
  const [templates, config] = await Promise.all([
    prisma.taskTemplate.findMany({ where: { storeId: store.storeId }, orderBy: [{ active: 'desc' }, { startTime: 'asc' }], take: MAX_TEMPLATES_PER_STORE }),
    prisma.storeConfig.findUnique({ where: { storeId: store.storeId }, select: { profileJson: true } }),
  ]);
  return {
    taskAlertsOn: taskAlertsEnabled(config?.profileJson),
    count: templates.length,
    tasks: templates.map((t) => ({
      id: t.id,
      title: t.title,
      when: describeSchedule(t),
      active: t.active,
      category: CATEGORY_LABEL[t.category as keyof typeof CATEGORY_LABEL] ?? t.category,
      proof: t.evidence,
      remindEveryMinutes: t.remindEveryMinutes,
      escalateAfterMinutes: t.escalateAfterMinutes,
      instructions: t.instructions,
    })),
  };
}

const TASK_FIELDS = [
  'title',
  'instructions',
  'category',
  'startTime',
  'endTime',
  'repeatEveryMinutes',
  'frequency',
  'daysOfWeek',
  'intervalDays',
  'monthDays',
  'anchorDate',
  'evidence',
  'photoCheck',
  'remindEveryMinutes',
  'escalateAfterMinutes',
  'lateAfterMinutes',
  'active',
] as const;

/** Create a task, or change some fields of an existing one (by id). Validated like the app's task form. */
export async function saveTask(prisma: PrismaClient, store: Store, args: Record<string, unknown>) {
  const id = text(args.id);
  const patch: Record<string, unknown> = {};
  for (const field of TASK_FIELDS) if (args[field] !== undefined && args[field] !== null) patch[field] = args[field];

  let base: Record<string, unknown> = {};
  if (id) {
    const found = await prisma.taskTemplate.findFirst({ where: { id, storeId: store.storeId } });
    if (!found) return { error: 'No task with that id. Call list_tasks first.' };
    const { id: _id, storeId: _s, createdAt: _c, updatedAt: _u, ...rest } = found;
    base = rest;
  } else if ((await prisma.taskTemplate.count({ where: { storeId: store.storeId } })) >= MAX_TEMPLATES_PER_STORE) {
    return { error: `A business can have up to ${MAX_TEMPLATES_PER_STORE} tasks.` };
  }

  const parsed = TaskTemplateInputSchema.safeParse({ ...base, ...patch });
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join('; ') };
  const today = localDateString(new Date(), store.timeZone);
  const data =
    parsed.data.frequency === 'interval' && !parsed.data.anchorDate ? { ...parsed.data, anchorDate: today } : parsed.data;

  const saved = id
    ? await prisma.taskTemplate.update({ where: { id }, data })
    : await prisma.taskTemplate.create({ data: { ...data, storeId: store.storeId } });
  return {
    saved: true,
    change: id ? 'updated' : 'created',
    id: saved.id,
    title: saved.title,
    when: describeSchedule(saved),
    active: saved.active,
    proof: saved.evidence,
    remindEveryMinutes: saved.remindEveryMinutes,
    escalateAfterMinutes: saved.escalateAfterMinutes,
  };
}

const PRIORITY_TOPICS: Array<{ key: keyof BusinessPriorities; re: RegExp; label: string }> = [
  { key: 'inspection', re: /\binspections?\b/, label: 'Inspection' },
  { key: 'finances', re: /\b(daily\s+)?financ\w*\b|\bdaily\s+closes?\b/, label: 'Daily finances' },
  { key: 'emailAlerts', re: /\bemail\s+alerts?\b/, label: 'Email alerts' },
  { key: 'schedules', re: /\bschedules?\b|\bshift reminders?\b/, label: 'Schedules' },
];

/**
 * A direct ask to read or flip priorities. Gmail rules ("from someone@…") stay with the mail tool.
 * Null means the question is something else.
 */
export function interpretPriorityAsk(
  question: string
): { kind: 'show' } | { kind: 'set'; patch: Partial<BusinessPriorities> } | null {
  const q = question.toLowerCase().trim();
  if (/\bfrom\s+\S+@/.test(q) || /\bcontains\b/.test(q)) return null;
  if (
    /\bdaily brief\b/.test(q) ||
    /\bwhat are (my|our|the) priorities\b/.test(q) ||
    /\b(show|list) (my |our |the )?priorities\b/.test(q) ||
    /\bwhat('?s| is) (set up|turned on)\b/.test(q)
  ) {
    return { kind: 'show' };
  }
  const on = /\b(turn on|switch on|enable|set up)\b/.test(q);
  const off = /\b(turn off|switch off|disable)\b/.test(q);
  if (on === off) return null;
  const patch: Partial<BusinessPriorities> = {};
  for (const topic of PRIORITY_TOPICS) {
    if (topic.re.test(q)) patch[topic.key] = on;
  }
  return Object.keys(patch).length ? { kind: 'set', patch } : null;
}

function priorityLines(
  priorities: BusinessPriorities,
  storeType: string
): string[] {
  const inspectionOn = priorities.inspection && storeType === 'seven_eleven';
  return [
    `Inspection: ${inspectionOn ? 'on' : 'off'}${priorities.inspection && storeType !== 'seven_eleven' ? ' (the inspector list is only for 7-Eleven)' : ''}`,
    `Daily finances: ${priorities.finances ? 'on' : 'off'}`,
    `Email alerts: ${priorities.emailAlerts ? 'on' : 'off'}`,
    `Schedules: ${priorities.schedules ? 'on' : 'off'}`,
  ];
}

export function describePriorities(result: {
  error?: string;
  saved?: boolean;
  storeType?: string;
  priorities?: BusinessPriorities;
  inspectionApplies?: boolean;
}): string {
  if (result.error) return result.error;
  if (!result.priorities || !result.storeType) return 'I could not read the priorities.';
  const lines = priorityLines(result.priorities, result.storeType);
  const head = result.saved ? 'Priorities saved.' : 'Here is what this business uses.';
  const brief =
    'The daily brief is the first thing in this chat. It follows these switches: finances, email alerts, and schedules.';
  return [head, ...lines.map((line) => `• ${line}`), brief].join('\n');
}

async function loadSetup(prisma: PrismaClient, storeId: string) {
  const row = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { setupJson: true },
  });
  return readStoredSetup(row?.setupJson);
}

export async function getPriorities(prisma: PrismaClient, store: Store, _args?: Record<string, unknown>) {
  const setup = await loadSetup(prisma, store.storeId);
  if (!setup) return { error: 'Set the business type before choosing priorities.' };
  const priorities = setup.priorities ?? defaultPriorities(setup.storeType);
  return {
    storeType: setup.storeType,
    priorities,
    inspectionApplies: setup.storeType === 'seven_eleven' && priorities.inspection,
    modules: dashboardModules(setup.storeType, setup.fuel, priorities),
  };
}

/** Turn inspection, daily finances, email alerts, or schedules on or off. Same save as the priorities card. */
export async function setPriorities(prisma: PrismaClient, store: Store, args: Record<string, unknown>) {
  const setup = await loadSetup(prisma, store.storeId);
  if (!setup) return { error: 'Set the business type before choosing priorities.' };
  const current = setup.priorities ?? defaultPriorities(setup.storeType);
  const next: BusinessPriorities = { ...current };
  let changed = false;
  for (const topic of PRIORITY_TOPICS) {
    if (typeof args[topic.key] === 'boolean' && args[topic.key] !== current[topic.key]) {
      next[topic.key] = args[topic.key] as boolean;
      changed = true;
    } else if (typeof args[topic.key] === 'boolean') {
      next[topic.key] = args[topic.key] as boolean;
    }
  }
  const touched = PRIORITY_TOPICS.some((topic) => typeof args[topic.key] === 'boolean');
  if (!touched) return { error: 'Say which to change: inspection, daily finances, email alerts, or schedules.' };
  const parsed = StoreSetupSchema.safeParse({ ...setup, priorities: next });
  if (!parsed.success) return { error: parsed.error.issues.map((issue) => issue.message).join('; ') };
  await prisma.storeConfig.update({
    where: { storeId: store.storeId },
    data: { setupJson: parsed.data as object },
  });
  return {
    saved: true,
    changed,
    storeType: parsed.data.storeType,
    priorities: parsed.data.priorities,
    inspectionApplies: parsed.data.storeType === 'seven_eleven' && parsed.data.priorities.inspection,
    modules: dashboardModules(parsed.data.storeType, parsed.data.fuel, parsed.data.priorities),
  };
}

/** Turn WhatsApp task alerts on or off for the whole business. */
export async function setTaskAlerts(prisma: PrismaClient, store: Store, args: Record<string, unknown>) {
  if (typeof args.enabled !== 'boolean') return { error: 'enabled must be true or false' };
  const config = await prisma.storeConfig.findUnique({ where: { storeId: store.storeId }, select: { profileJson: true } });
  const profileJson = withChannelPrefs(config?.profileJson, { taskAlerts: { enabled: args.enabled } });
  await prisma.storeConfig.update({ where: { storeId: store.storeId }, data: { profileJson: profileJson as object } });
  return { saved: true, taskAlertsOn: args.enabled };
}

export const TASK_CATEGORY_IDS = TASK_CATEGORIES;
