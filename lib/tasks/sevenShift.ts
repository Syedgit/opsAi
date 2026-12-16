import type { PrismaClient } from '@prisma/client';
import { WorkScheduleSchema } from '../understanding/schema';
import { parseClock, resolveShiftDate, weekContainsDate } from '../understanding/schedule';
import { addDaysLocal, localDateString, localMinutesOfDay } from './time';

export const NIGHT_CHECK = 'Nightly label check';
const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export async function shiftRoster(prisma: PrismaClient, storeId: string, zone: string) {
  const [members, rows] = await Promise.all([
    prisma.userDirectory.findMany({ where: { storeId, isActive: true }, select: { name: true, phoneE164: true, role: true } }),
    prisma.pendingActions.findMany({
      where: { storeId, type: 'UNKNOWN', status: 'CONFIRMED', payloadJson: { path: ['_kind'], equals: 'work_schedule' } },
      orderBy: { createdAt: 'desc' }, take: 12, select: { payloadJson: true },
    }),
  ]);
  const schedules = rows.flatMap(row => {
    const data = row.payloadJson as { schedule?: unknown; week_start?: string } | null;
    const parsed = WorkScheduleSchema.safeParse(data?.schedule);
    if (!parsed.success) return [];
    const week = data?.week_start || parsed.data.weekStart;
    return week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? [{ week, employees: parsed.data.employees }] : [];
  });
  function at(due: Date) {
    const day = localDateString(due, zone);
    const minute = localMinutesOfDay(due, zone);
    const names = new Set<string>();
    for (const date of [day, addDaysLocal(day, -1)]) {
      const schedule = schedules.find(s => weekContainsDate(s.week, date));
      if (!schedule) continue;
      for (const employee of schedule.employees) {
        for (const shift of employee.shifts) {
          if (resolveShiftDate(shift, schedule.week) !== date) continue;
          const start = parseClock(shift.start);
          const end = parseClock(shift.end);
          if (start == null || end == null || start === end) continue;
          const time = minute + (date === day ? 0 : 1440);
          if (time >= start && time < end + (end < start ? 1440 : 0)) names.add(normalize(employee.name));
        }
      }
    }
    const people = [];
    for (const name of names) {
      const matches = members.filter(m => m.role === 'STAFF' && m.name && normalize(m.name) === name);
      if (matches.length !== 1) return [];
      people.push(matches[0]);
    }
    return people;
  }
  return { at, completedBy: (phone: string | null) => members.find(m => m.phoneE164 === phone)?.name || null };
}
