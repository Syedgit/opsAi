/**
 * Brief admin rollups: daily tasks → daily summary, weekly (and rarer) → weekly summary.
 * Staff still get due/remind WhatsApps; owners get these digests instead of per-task escalations.
 */

import { sundayOf } from '../understanding/hoursDigest';
import { briefTitle } from './messages';
import { localDateString, localMinutesOfDay, weekdayOf } from './time';

/** Morning list for the manager: 8:00am store time, covering the day that just finished. */
export const ADMIN_SUMMARY_MORNING_MINUTES = 8 * 60;
/** Weekly rollup still waits until Sunday evening. */
export const ADMIN_SUMMARY_AFTER_MINUTES = 20 * 60;
const SUNDAY = 0;

export type SummaryCadence = 'daily' | 'weekly';

export type SummaryRun = {
  title: string;
  status: string;
  localDate: string;
  templateId: string;
};

export type SummaryTemplate = {
  id: string;
  frequency: string;
  daysOfWeek: number[];
};

/** Daily = every day of the week. Everything else rolls into the weekly admin brief. */
export function templateCadence(t: SummaryTemplate): SummaryCadence {
  if (t.frequency === 'monthly' || t.frequency === 'interval' || t.frequency === 'once') return 'weekly';
  const days = Array.isArray(t.daysOfWeek) ? t.daysOfWeek.length : 7;
  return days >= 7 ? 'daily' : 'weekly';
}

export function adminDailySummaryMessageId(storeId: string, day: string): string {
  return `task-summary:morning:${storeId}:${day}`;
}

export function adminWeeklySummaryMessageId(storeId: string, weekStart: string): string {
  return `task-summary:weekly:${storeId}:${weekStart}`;
}

export function shouldSendDailyAdminSummary(nowMinutes: number): boolean {
  return nowMinutes >= ADMIN_SUMMARY_MORNING_MINUTES;
}

export function shouldSendWeeklyAdminSummary(today: string, nowMinutes: number): boolean {
  return weekdayOf(today) === SUNDAY && nowMinutes >= ADMIN_SUMMARY_AFTER_MINUTES;
}

/** Summarize outcomes instead of repeating the completed checklist. */
export function formatAdminTaskSummary(input: {
  storeName: string;
  cadence: SummaryCadence;
  label: string;
  runs: SummaryRun[];
}): string | null {
  const done = input.runs.filter(r => r.status === 'DONE').length;
  const open = input.runs.filter(r => r.status === 'OPEN');
  const missed = input.runs.filter(r => r.status === 'MISSED');
  if (!done && !open.length && !missed.length) return null;
  const lines = [
    `📋 *${input.storeName}*`,
    `${input.cadence === 'daily' ? 'Daily' : 'Weekly'} brief · ${input.label}`,
    `*${done} done* · ${open.length} open · ${missed.length} missed`,
  ];
  if (open.length) lines.push(`Open: ${briefTitle(open[0].title)}`);
  if (missed.length) lines.push(`Missed: ${briefTitle(missed[0].title)}`);
  if (open.length) lines.push('Reply *TASKS* for current open tasks.');
  return lines.join('\n');
}

export function filterRunsForCadence(
  runs: SummaryRun[],
  templates: SummaryTemplate[],
  cadence: SummaryCadence,
  localDates: Set<string>
): SummaryRun[] {
  const byId = new Map(templates.map((t) => [t.id, t]));
  return runs.filter((r) => {
    if (!localDates.has(r.localDate)) return false;
    if (r.status === 'CANCELLED') return false;
    const t = byId.get(r.templateId);
    if (!t) return false;
    return templateCadence(t) === cadence;
  });
}

export function weekDatesInclusive(weekStart: string, weekEnd: string): Set<string> {
  const out = new Set<string>();
  const start = new Date(`${weekStart}T12:00:00Z`);
  const end = new Date(`${weekEnd}T12:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return out;
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    out.add(d.toISOString().slice(0, 10));
  }
  return out;
}

export function adminSummaryWindow(now: Date, timeZone: string): {
  today: string;
  nowMinutes: number;
  weekStart: string;
} {
  const today = localDateString(now, timeZone);
  return {
    today,
    nowMinutes: localMinutesOfDay(now, timeZone),
    weekStart: sundayOf(today),
  };
}
