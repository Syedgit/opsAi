import type { PrismaClient } from '@prisma/client';
import {
  sendWelcomeTemplate,
  sendWhatsAppMessage,
  sendWhatsAppTextOrTemplate,
  type TemplateFallback,
} from '../whatsappMessaging';
import { addDaysLocal, formatLocalTime } from './time';
import { maybeMorningDepositText } from '../understanding/depositDue';
import { releaseAwaitingCloses } from '../understanding/awaitingText';
import { maybeThursdayHoursText } from '../understanding/hoursDigest';
import { briefTitle, taskBrief, type MessageRun } from './messages';
import { dueSoFar } from './schedule';
import { shiftRoster } from './sevenShift';
import { clockOfKey, isLabelKey, labelDueToday } from './productLabels';
import { readStoredSetup, shiftReminderTimes, usesShiftMiddle } from './storeSetup';
import { localDateString, localToUtc, parseHHMM } from './time';
import { logApp, logAppError, serializeError } from '../requestLog';
import { taskAlertsEnabled } from '../notify/channels';
import {
  adminDailySummaryMessageId,
  adminSummaryWindow,
  adminWeeklySummaryMessageId,
  filterRunsForCadence,
  formatAdminTaskSummary,
  shouldSendDailyAdminSummary,
  shouldSendWeeklyAdminSummary,
  weekDatesInclusive,
  type SummaryRun,
  type SummaryTemplate,
} from './adminSummary';

/**
 * The heartbeat of the task system. Called every few minutes by a scheduler (see README).
 * Each call, for every store with active tasks:
 *   1. creates a run for each task that has come due,
 *   2. closes runs that were replaced by a newer one (or are over a day old),
 *   3. announces newly due tasks and reminds staff about open ones,
 *   4. sends brief daily / weekly summaries and applicable critical escalations.
 * It is safe to call twice in a row: runs are unique per task and due time, and each message is
 * only sent once its own timer has elapsed.
 */

const MAX_REMINDERS = 2;
const HARD_CAP_MS = 24 * 60 * 60 * 1000;
/** A task that only comes round every few days or once a month gets longer to be finished before it counts as missed. */
const RARE_TASK_CAP_MS = 72 * 60 * 60 * 1000;
const DEFAULT_REMIND_MINUTES = 15;
const DEFAULT_ESCALATE_MINUTES = 60;

export interface TickResult {
  stores: number;
  created: number;
  alerted: number;
  reminded: number;
  escalated: number;
  closed: number;
  errors: number;
  depositNudges: number;
  hoursDigests: number;
  dailySummaries: number;
  weeklySummaries: number;
}

interface TemplateRow {
  id: string;
  storeId: string;
  title: string;
  instructions: string | null;
  category: string;
  standardId: string | null;
  criticality: string | null;
  minValue: number | null;
  maxValue: number | null;
  unit: string | null;
  fallback: string | null;
  startTime: string;
  endTime: string | null;
  repeatEveryMinutes: number | null;
  frequency: string;
  intervalDays: number | null;
  monthDays: number[];
  anchorDate: string | null;
  daysOfWeek: number[];
  evidence: string;
  photoCheck: string | null;
  points: number;
  remindEveryMinutes: number;
  escalateAfterMinutes: number | null;
  lateAfterMinutes: number;
  active: boolean;
  createdAt: Date;
  shift: string | null;
}

interface RunRow {
  id: string;
  templateId: string;
  storeId: string;
  title: string;
  standardId: string | null;
  criticality: string | null;
  minValue: number | null;
  maxValue: number | null;
  unit: string | null;
  fallback: string | null;
  evidence: string;
  photoCheck: string | null;
  dueAt: Date;
  code: number;
  status: string;
  alertedAt: Date | null;
  lastReminderAt: Date | null;
  reminderCount: number;
  escalatedAt: Date | null;
}

const toMessageRun = (run: RunRow, instructions?: string | null): MessageRun => ({
  code: run.code,
  title: run.title,
  evidence: run.evidence,
  dueAt: run.dueAt,
  instructions,
  standardId: run.standardId,
  criticality: run.criticality,
  minValue: run.minValue,
  maxValue: run.maxValue,
  unit: run.unit,
  fallback: run.fallback,
});

/** `task_due` template: "Reminder for {store}: {task} is due at {time}." — used when the 24-hour window has closed. */
export function taskDueFallback(storeName: string, runs: Array<{ title: string; dueAt: Date }>, timeZone: string): TemplateFallback {
  const first = runs[0];
  const more = runs.length - 1;
  const title = briefTitle(first.title) + (more > 0 ? ` (+${more} more task${more === 1 ? '' : 's'})` : '');
  return {
    name: 'task_due',
    params: [storeName, title, formatLocalTime(first.dueAt, timeZone)],
    holdForReply: true,
  };
}

/** Why WhatsApp task alerts may not land — used by Send alerts / test alert UI. */
export async function diagnoseTaskAlertDelivery(
  prisma: PrismaClient,
  storeId: string
): Promise<{
  alertsEnabled: boolean;
  groupCount: number;
  staffCount: number;
  managerCount: number;
  fallbackManagerCount: number;
  /** Legacy response fields. Task recipients must now belong to this business. */
  usingLinkedOwnerPhone: boolean;
  linkedOwnerPhoneMasked: string | null;
  canDeliver: boolean;
  hint: string;
}> {
  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { profileJson: true },
  });
  const alertsEnabled = store ? taskAlertsEnabled(store.profileJson) : false;
  const groups = await prisma.storeWhatsAppGroup.count({ where: { storeId, active: true } });
  const { staff, managers } = await taskContacts(prisma, storeId);
  const staffCount = staff.size;
  const managerCount = managers.size;
  const canDeliver = staffCount > 0 || managerCount > 0;
  let hint = '';
  if (!alertsEnabled) {
    hint = 'WhatsApp task alerts are off for this business. Turn them on under Setup → Tasks.';
  } else if (!canDeliver) {
    hint = 'No staff or manager phone on this business. Add them under People, then reminders can go out.';
  } else if (staffCount > 0) {
    hint = 'Staff get task reminders. Owners and managers linked here get a morning brief.';
  } else {
    hint = 'No staff yet. Owners and managers linked here get reminders. Add staff under People to send them to the shift.';
  }
  return {
    alertsEnabled,
    groupCount: groups,
    staffCount,
    managerCount,
    fallbackManagerCount: managerCount,
    usingLinkedOwnerPhone: false,
    linkedOwnerPhoneMasked: null,
    canDeliver,
    hint,
  };
}

/** TASKS and numbered proof resolve by directory phone. Never borrow a different store's phone. */
async function taskContacts(prisma: PrismaClient, storeId: string) {
  const members = await prisma.userDirectory.findMany({
    where: { storeId, isActive: true }, select: { role: true, phoneE164: true },
  });
  const staff = new Set<string>();
  const managers = new Set<string>();
  for (const m of members) {
    if (m.role === 'STAFF') staff.add(m.phoneE164);
    if (m.role === 'OWNER' || m.role === 'MANAGER') managers.add(m.phoneE164);
  }
  return { staff, managers, targets: staff.size ? staff : managers };
}

/** One-off WhatsApp ping so owners can verify delivery without waiting for a due task. */
export async function sendTaskAlertTest(
  prisma: PrismaClient,
  storeId: string
): Promise<{
  sent: number;
  welcomed: number;
  delivery: Awaited<ReturnType<typeof diagnoseTaskAlertDelivery>>;
}> {
  const delivery = await diagnoseTaskAlertDelivery(prisma, storeId);
  if (!delivery.alertsEnabled || !delivery.canDeliver) {
    return { sent: 0, welcomed: 0, delivery };
  }
  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { storeName: true, timezone: true },
  });
  const storeName = store?.storeName || storeId;
  const timeZone = store?.timezone || 'America/New_York';
  const text = [
    `✅ ${storeName} · opsAi test alert`,
    'Task reminders are connected for this business.',
    'When a shift task is due, staff get a WhatsApp message like this. Reply with the task number and proof (photo or “1 done”).',
  ].join('\n');
  const testTemplate = taskDueFallback(storeName, [{ title: 'opsAi test alert', dueAt: new Date() }], timeZone);
  const sent = await deliverToStore(prisma, storeId, text, testTemplate);
  let welcomed = 0;
  let hint = delivery.hint;
  // task_due can be missing on another Meta account; the welcome template still opens the window.
  if (sent === 0) {
    for (const phone of (await taskContacts(prisma, storeId)).targets) {
      if (await sendWelcomeTemplate(prisma, phone, { storeId, storeName })) welcomed += 1;
    }
    hint =
      welcomed > 0
        ? 'Free-form test could not deliver (WhatsApp 24-hour window). Sent a welcome template instead — reply OK on WhatsApp, then tap Test WhatsApp again.'
        : 'Could not reach WhatsApp (token, phone id, or Meta window). Confirm the number is correct and that person has messaged opsAi recently.';
  }
  return { sent, welcomed, delivery: { ...delivery, hint } };
}

/**
 * Private message to staff. There is no group conversation for reminders.
 * Owners and managers are not copied on each reminder — they get the morning brief.
 * With no staff on file, the owner or manager gets it so the task is not silent.
 */
export async function deliverToStore(
  prisma: PrismaClient,
  storeId: string,
  text: string,
  template?: TemplateFallback
): Promise<number> {
  const { targets, managers } = await taskContacts(prisma, storeId);
  return deliverBrief(prisma, storeId, targets, managers, text, template);
}

async function deliverBrief(
  prisma: PrismaClient, storeId: string, targets: Set<string>, managers: Set<string>,
  text: string, template?: TemplateFallback
): Promise<number> {
  let sent = 0;
  for (const phone of targets) {
    if (await sendWhatsAppTextOrTemplate(prisma, phone, text, storeId, template)) sent += 1;
  }
  if (sent > 0) return sent;
  for (const phone of managers) {
    if (targets.has(phone)) continue;
    if (await sendWhatsAppTextOrTemplate(prisma, phone, text, storeId, template)) sent += 1;
  }
  return sent;
}

/** Only active owners and managers in this business's WhatsApp directory. */
export async function notifyManagers(prisma: PrismaClient, storeId: string, text: string, fallback?: TemplateFallback): Promise<number> {
  const send = (phone: string) => fallback
    ? sendWhatsAppTextOrTemplate(prisma, phone, text, storeId, fallback)
    : sendWhatsAppMessage(prisma, phone, text, storeId);
  const { managers } = await taskContacts(prisma, storeId);
  let sent = 0;
  for (const phone of managers) {
    if (await send(phone)) sent += 1;
  }
  return sent;
}

function smallestFreeCode(used: Set<number>): number {
  let code = 1;
  while (used.has(code)) code += 1;
  return code;
}

async function tickStore(prisma: PrismaClient, storeId: string, templates: TemplateRow[], now: Date, result: TickResult): Promise<void> {
  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { storeName: true, timezone: true, active: true, profileJson: true, setupJson: true },
  });
  if (!store || store.active === false) return;
  const timeZone = store.timezone || 'America/New_York';
  const today = localDateString(now, timeZone);
  const setup = readStoredSetup(store.setupJson);
  const seven = setup?.storeType === 'seven_eleven';
  if (!seven) templates = templates.filter(t => t.id !== 'night-labels-' + storeId);
  const byId = new Map(templates.map((t) => [t.id, t]));
  // When alerts are off we still advance run state so turning them back on does not dump a backlog.
  const alertsOn = taskAlertsEnabled(store.profileJson);

  const openRows = (await prisma.taskRun.findMany({ where: { storeId, status: 'OPEN' } })) as RunRow[];
  const todayRows = (await prisma.taskRun.findMany({ where: { storeId, localDate: today } })) as RunRow[];
  const known = new Set([...openRows, ...todayRows].map((r) => `${r.templateId}|${r.dueAt.getTime()}`));
  const usedCodes = new Set(openRows.map((r) => r.code));
  const open: RunRow[] = [...openRows];

  // 1. Create a run for everything that has come due and has no run yet.
  const due: Array<{ template: TemplateRow; dueAt: Date }> = [];
  for (const template of templates) {
    // "Every N days" counts from the day the task was made, unless the owner picked a start date.
    const openAlready = openRows.some((run) => run.templateId === template.id);
    const labelDue = labelDueToday(template, today, timeZone, openAlready);
    if (labelDue === 'later') continue;
    // Recover at midnight if the previous evening's tick was missed.
    if (seven && labelDue && template.anchorDate === today && localDateString(template.createdAt, timeZone) < today) {
      labelDue.startTime = '00:00';
    }
    const mids = !labelDue && setup && usesShiftMiddle(template) ? shiftReminderTimes(setup, template.shift) : null;
    const schedules = labelDue
      ? [{ ...template, frequency: 'once', anchorDate: today, startTime: labelDue.startTime }]
      : (mids && mids.length > 0 ? mids : [template.startTime]).map((startTime) => ({
          ...template,
          startTime,
          endTime: mids && mids.length > 0 ? null : template.endTime,
          repeatEveryMinutes: mids && mids.length > 0 ? null : template.repeatEveryMinutes,
          anchorDate: template.anchorDate ?? localDateString(template.createdAt, timeZone),
        }));
    for (const schedule of schedules) {
      for (const dueAt of dueSoFar(schedule, now, timeZone, template.createdAt)) {
        if (!known.has(`${template.id}|${dueAt.getTime()}`)) due.push({ template, dueAt });
      }
    }
  }
  due.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
  for (const { template, dueAt } of due) {
    const code = smallestFreeCode(usedCodes);
    try {
      const created = (await prisma.taskRun.create({
        data: {
          templateId: template.id,
          storeId,
          title: template.title,
          category: template.category,
          standardId: template.standardId,
          criticality: template.criticality,
          minValue: template.minValue,
          maxValue: template.maxValue,
          unit: template.unit,
          fallback: template.fallback,
          evidence: template.evidence,
          photoCheck: template.photoCheck,
          points: template.points,
          lateAfterMinutes: template.lateAfterMinutes,
          dueAt,
          localDate: today,
          code,
          status: 'OPEN',
        },
      })) as RunRow;
      usedCodes.add(code);
      open.push(created);
      result.created += 1;
    } catch (error) {
      // Another tick created it first (unique per task and due time): nothing to do.
      if ((error as { code?: string }).code !== 'P2002') throw error;
    }
  }

  // 2. Close runs nobody can still be expected to do: replaced by a newer one, over a day old, or the task was removed.
  const toClose: string[] = [];
  const cancelled: string[] = [];
  const newestByTemplate = new Map<string, RunRow>();
  for (const run of open) {
    const newest = newestByTemplate.get(run.templateId);
    if (!newest || run.dueAt.getTime() > newest.dueAt.getTime()) newestByTemplate.set(run.templateId, run);
  }
  for (const run of open) {
    const template = byId.get(run.templateId);
    if (!template) cancelled.push(run.id);
    else if (newestByTemplate.get(run.templateId) !== run || now.getTime() - run.dueAt.getTime() > (template.frequency === 'weekly' ? HARD_CAP_MS : RARE_TASK_CAP_MS)) toClose.push(run.id);
  }
  if (cancelled.length > 0) await prisma.taskRun.updateMany({ where: { id: { in: cancelled } }, data: { status: 'CANCELLED' } });
  if (toClose.length > 0) await prisma.taskRun.updateMany({ where: { id: { in: toClose } }, data: { status: 'MISSED' } });
  result.closed += cancelled.length + toClose.length;
  const gone = new Set([...cancelled, ...toClose]);
  const live = open.filter((r) => !gone.has(r.id)).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.code - b.code);

  const roster = seven && alertsOn && live.length
    ? await shiftRoster(prisma, storeId, timeZone).catch(() => null) : null;
  function batches(rows: RunRow[], defaults: Set<string>) {
    const groups = new Map<string, { phones: Set<string>; rows: RunRow[]; shift: boolean }>();
    for (const run of rows) {
      // A new task belongs to its scheduled shift; an overdue task follows the handoff.
      const shift = roster && byId.get(run.templateId)?.shift
        ? roster.at(run.alertedAt ? now : run.dueAt).map(person => person.phoneE164) : [];
      const phones = shift.length ? new Set(shift) : defaults;
      const key = [...phones].sort().join(',');
      const batch = groups.get(key) ?? { phones, rows: [] as RunRow[], shift: false };
      if (shift.length) batch.shift = true;
      batch.rows.push(run);
      groups.set(key, batch);
    }
    return groups.values();
  }

  const dueLabels = seven ? templates.filter(t => isLabelKey(t.fallback) && t.anchorDate && t.anchorDate <= addDaysLocal(today, 1)) : [];
  function instructions(run: RunRow) {
    const message = byId.get(run.templateId)?.instructions;
    if (!seven || run.templateId !== 'night-labels-' + storeId) return message;
    const count = templates.filter(t => isLabelKey(t.fallback)).length;
    return `${count} saved labels · ${dueLabels.length} due through tomorrow. Reply “show labels” for details.`;
  }

  // Combine due and repeat notices only within the same business and recipient group.
  const dueForBrief = live.filter((r) => {
    if (!r.alertedAt) return true;
    // A timed expiry warning can still fire after the two routine reminders.
    if (seven && isLabelKey(r.fallback) && byId.get(r.templateId)?.anchorDate === today) {
      const clock = clockOfKey(r.fallback);
      const minute = clock ? parseHHMM(clock) : null;
      if (minute != null) {
        const warning = localToUtc(today, minute, timeZone).getTime() - 3600000;
        if (now.getTime() >= warning && (r.lastReminderAt ?? r.alertedAt).getTime() < warning) return true;
      }
    }
    if (r.reminderCount >= MAX_REMINDERS) return false;
    const every = (byId.get(r.templateId)?.remindEveryMinutes ?? DEFAULT_REMIND_MINUTES) * 60000;
    return now.getTime() - (r.lastReminderAt ?? r.alertedAt).getTime() >= every;
  });
  const contacts = alertsOn && dueForBrief.length ? await taskContacts(prisma, storeId) : null;
  for (const { phones, rows, shift } of batches(dueForBrief, contacts?.targets ?? new Set<string>())) {
    const fresh = rows.filter(r => !r.alertedAt);
    const reminders = rows.filter(r => r.alertedAt);
    if (contacts) {
      const { text, ordered } = taskBrief(store.storeName, rows.map(r => ({
        ...toMessageRun(r, instructions(r)), reminder: !!r.alertedAt, urgent: isLabelKey(r.fallback),
      })), timeZone);
      const fallback = fresh.length || shift ? taskDueFallback(store.storeName, ordered, timeZone) : undefined;
      if (!(await deliverBrief(prisma, storeId, phones, contacts.managers, text, fallback))) continue;
    }
    if (fresh.length) {
      await prisma.taskRun.updateMany({
        where: { storeId, status: 'OPEN', id: { in: fresh.map(r => r.id) }, alertedAt: null },
        data: { alertedAt: now },
      });
      fresh.forEach(r => (r.alertedAt = now));
      if (alertsOn) result.alerted += fresh.length;
    }
    for (const r of reminders) {
      const updated = await prisma.taskRun.updateMany({
        where: { storeId, id: r.id, status: 'OPEN', reminderCount: r.reminderCount },
        data: { lastReminderAt: now, reminderCount: r.reminderCount + 1 },
      });
      if (alertsOn) result.reminded += updated.count;
    }
  }

  const stale = live.filter((r) => {
    if (r.escalatedAt || !r.alertedAt) return false;
    const minutes = byId.get(r.templateId)?.escalateAfterMinutes ?? DEFAULT_ESCALATE_MINUTES;
    return now.getTime() - r.dueAt.getTime() >= minutes * 60000;
  });
  if (seven && alertsOn) {
    const claimed: RunRow[] = [];
    for (const run of stale.filter(r => r.criticality === 'critical' || isLabelKey(r.fallback))) {
      // Claim before sending so overlapping cron calls cannot both notify managers.
      const where = { id: run.id, storeId, status: 'OPEN', escalatedAt: null };
      const claim = await prisma.taskRun.updateMany({ where, data: { escalatedAt: now } });
      stale.splice(stale.indexOf(run), 1);
      if (claim.count) claimed.push(run);
    }
    if (claimed.length) {
      const { text, ordered } = taskBrief(store.storeName, claimed.map(r => ({
        ...toMessageRun(r), urgent: true,
        assigned: byId.get(r.templateId)?.shift ? roster?.at(r.dueAt).map(m => m.name).join(', ') : undefined,
      })), timeZone, true);
      const sent = await notifyManagers(prisma, storeId, text, taskDueFallback(store.storeName, ordered, timeZone)).catch(() => 0);
      if (sent) result.escalated += claimed.length;
      else await prisma.taskRun.updateMany({
        where: { storeId, id: { in: claimed.map(r => r.id) }, escalatedAt: now }, data: { escalatedAt: null },
      });
    }
  }
  if (stale.length > 0) {
    await prisma.taskRun.updateMany({ where: { id: { in: stale.map((r) => r.id) } }, data: { escalatedAt: now } });
    result.escalated += stale.length;
  }
}

async function tickMorningDeposits(
  prisma: PrismaClient,
  now: Date,
  options: { storeId?: string },
  result: TickResult
): Promise<void> {
  const stores = await prisma.storeConfig.findMany({
    where: { active: true, ...(options.storeId ? { storeId: options.storeId } : {}) },
    select: { storeId: true, storeName: true, timezone: true, setupJson: true, profileJson: true, active: true },
  });
  for (const store of stores) {
    try {
      await releaseAwaitingCloses(prisma, store, now);
    } catch (error) {
      result.errors += 1;
      logAppError('tick.awaiting_text', { storeId: store.storeId, ...serializeError(error) });
    }
    try {
      const due = await maybeMorningDepositText(prisma, store, now);
      if (!due) continue;
      if ((await deliverToStore(prisma, store.storeId, due.text)) === 0) continue;
      try {
        await prisma.messageLog.create({
          data: {
            messageId: due.messageId,
            phoneE164: 'opsai',
            storeId: store.storeId,
            messageType: 'deposit_due',
            messageText: due.text,
            processed: true,
          },
        });
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error;
      }
      result.depositNudges += 1;
    } catch (error) {
      result.errors += 1;
      logAppError('tick.deposit', { storeId: store.storeId, ...serializeError(error) });
    }
  }
}

async function tickThursdayHours(
  prisma: PrismaClient,
  now: Date,
  options: { storeId?: string },
  result: TickResult
): Promise<void> {
  const stores = await prisma.storeConfig.findMany({
    where: { active: true, ...(options.storeId ? { storeId: options.storeId } : {}) },
    select: { storeId: true, storeName: true, timezone: true, active: true },
  });
  for (const store of stores) {
    try {
      const due = await maybeThursdayHoursText(prisma, store, now);
      if (!due) continue;
      if ((await notifyManagers(prisma, store.storeId, due.text)) === 0) continue;
      try {
        await prisma.messageLog.create({
          data: {
            messageId: due.messageId,
            phoneE164: 'opsai',
            storeId: store.storeId,
            messageType: 'hours_digest',
            messageText: due.text,
            processed: true,
          },
        });
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error;
      }
      result.hoursDigests += 1;
    } catch (error) {
      result.errors += 1;
      logAppError('tick.hours', { storeId: store.storeId, ...serializeError(error) });
    }
  }
}

async function tickAdminSummaries(
  prisma: PrismaClient,
  now: Date,
  options: { storeId?: string },
  result: TickResult
): Promise<void> {
  const stores = await prisma.storeConfig.findMany({
    where: { active: true, ...(options.storeId ? { storeId: options.storeId } : {}) },
    select: { storeId: true, storeName: true, timezone: true, profileJson: true, active: true },
  });
  for (const store of stores) {
    try {
      if (!taskAlertsEnabled(store.profileJson)) continue;
      const timeZone = store.timezone?.trim() || 'America/New_York';
      const { today, nowMinutes, weekStart } = adminSummaryWindow(now, timeZone);
      const templates = (await prisma.taskTemplate.findMany({
        where: { storeId: store.storeId, active: true },
        select: { id: true, frequency: true, daysOfWeek: true },
      })) as SummaryTemplate[];
      if (templates.length === 0) continue;

      const sendIfDue = async (
        cadence: 'daily' | 'weekly',
        messageId: string,
        dates: Set<string>,
        label: string
      ) => {
        const already = await prisma.messageLog.findUnique({ where: { messageId }, select: { messageId: true } });
        if (already) return;
        const dateList = [...dates];
        const runs = (await prisma.taskRun.findMany({
          where: { storeId: store.storeId, localDate: { in: dateList } },
          select: { title: true, status: true, localDate: true, templateId: true },
          take: 2000,
        })) as SummaryRun[];
        const scoped = filterRunsForCadence(runs, templates, cadence, dates);
        const text = formatAdminTaskSummary({ storeName: store.storeName, cadence, label, runs: scoped });
        if (!text) return;
        if ((await notifyManagers(prisma, store.storeId, text)) === 0) return;
        try {
          await prisma.messageLog.create({
            data: {
              messageId,
              phoneE164: 'opsai',
              storeId: store.storeId,
              messageType: cadence === 'daily' ? 'task_summary_daily' : 'task_summary_weekly',
              messageText: text,
              processed: true,
            },
          });
        } catch (error) {
          if ((error as { code?: string }).code !== 'P2002') throw error;
        }
        if (cadence === 'daily') result.dailySummaries += 1;
        else result.weeklySummaries += 1;
      };

      if (shouldSendDailyAdminSummary(nowMinutes)) {
        const yesterday = addDaysLocal(today, -1);
        await sendIfDue('daily', adminDailySummaryMessageId(store.storeId, yesterday), new Set([yesterday]), yesterday);
      }
      if (shouldSendWeeklyAdminSummary(today, nowMinutes)) {
        await sendIfDue(
          'weekly',
          adminWeeklySummaryMessageId(store.storeId, weekStart),
          weekDatesInclusive(weekStart, today),
          `week of ${weekStart}`
        );
      }
    } catch (error) {
      result.errors += 1;
      logAppError('tick.admin_summary', { storeId: store.storeId, ...serializeError(error) });
    }
  }
}

export async function runTaskTick(prisma: PrismaClient, now: Date = new Date(), options: { storeId?: string } = {}): Promise<TickResult> {
  const result: TickResult = {
    stores: 0,
    created: 0,
    alerted: 0,
    reminded: 0,
    escalated: 0,
    closed: 0,
    errors: 0,
    depositNudges: 0,
    hoursDigests: 0,
    dailySummaries: 0,
    weeklySummaries: 0,
  };

  const all = (await prisma.taskTemplate.findMany({ where: options.storeId ? { storeId: options.storeId } : {} })) as TemplateRow[];
  const activeByStore = new Map<string, TemplateRow[]>();
  const stores = new Set<string>();
  for (const t of all) {
    stores.add(t.storeId);
    if (t.active) activeByStore.set(t.storeId, [...(activeByStore.get(t.storeId) ?? []), t]);
  }
  // A store whose tasks were all switched off still needs its open runs closed, so it is visited too.
  const stillOpen = (await prisma.taskRun.findMany({ where: options.storeId ? { storeId: options.storeId, status: 'OPEN' } : { status: 'OPEN' } })) as RunRow[];
  stillOpen.forEach((r) => stores.add(r.storeId));

  for (const storeId of stores) {
    result.stores += 1;
    try {
      // Inactive and deleted templates are passed on as "not there", so their open runs get cancelled.
      await tickStore(prisma, storeId, activeByStore.get(storeId) ?? [], now, result);
    } catch (error) {
      result.errors += 1;
      logAppError('tick.store', { storeId, ...serializeError(error) });
    }
  }

  try {
    await tickMorningDeposits(prisma, now, options, result);
  } catch (error) {
    result.errors += 1;
    logAppError('tick.deposit', serializeError(error));
  }
  try {
    await tickThursdayHours(prisma, now, options, result);
  } catch (error) {
    result.errors += 1;
    logAppError('tick.hours', serializeError(error));
  }
  try {
    await tickAdminSummaries(prisma, now, options, result);
  } catch (error) {
    result.errors += 1;
    logAppError('tick.admin_summary', serializeError(error));
  }
  logApp('tick.done', { store: options.storeId || 'all', ...result });
  return result;
}
