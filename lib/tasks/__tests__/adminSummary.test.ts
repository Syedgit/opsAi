import {
  filterRunsForCadence,
  formatAdminTaskSummary,
  shouldSendDailyAdminSummary,
  shouldSendWeeklyAdminSummary,
  templateCadence,
  weekDatesInclusive,
} from '../adminSummary';

describe('admin task summaries', () => {
  it('treats every-day templates as daily and the rest as weekly', () => {
    expect(templateCadence({ id: 'a', frequency: 'weekly', daysOfWeek: [0, 1, 2, 3, 4, 5, 6] })).toBe('daily');
    expect(templateCadence({ id: 'b', frequency: 'weekly', daysOfWeek: [1, 3, 5] })).toBe('weekly');
    expect(templateCadence({ id: 'c', frequency: 'monthly', daysOfWeek: [] })).toBe('weekly');
    expect(templateCadence({ id: 'd', frequency: 'interval', daysOfWeek: [] })).toBe('weekly');
  });

  it('sends the finished list after 8am and the weekly note on Sunday after 8pm', () => {
    expect(shouldSendDailyAdminSummary(8 * 60 - 1)).toBe(false);
    expect(shouldSendDailyAdminSummary(8 * 60)).toBe(true);
    expect(shouldSendWeeklyAdminSummary('2026-11-15', 20 * 60)).toBe(true); // Sunday
    expect(shouldSendWeeklyAdminSummary('2026-11-16', 20 * 60)).toBe(false); // Monday
  });

  it('names every task that was finished and counts what is still open', () => {
    const text = formatAdminTaskSummary({
      storeName: 'Rockaway',
      cadence: 'daily',
      label: '2026-11-17',
      runs: [
        { title: 'Lock up', status: 'OPEN', localDate: '2026-11-17', templateId: 't1' },
        { title: 'Milk labels', status: 'DONE', localDate: '2026-11-17', templateId: 't2' },
        { title: 'Sanitizer', status: 'MISSED', localDate: '2026-11-17', templateId: 't3' },
      ],
    });
    expect(text).toContain('Rockaway · finished 2026-11-17');
    expect(text).toContain('• Milk labels');
    expect(text).toContain('1 still open · 1 missed');
    expect(text).not.toContain('Lock up');
  });

  it('returns null when there is nothing to report', () => {
    expect(
      formatAdminTaskSummary({
        storeName: 'Rockaway',
        cadence: 'weekly',
        label: 'week of 2026-11-16',
        runs: [],
      })
    ).toBeNull();
  });

  it('filters runs by cadence and local dates', () => {
    const templates = [
      { id: 'daily', frequency: 'weekly', daysOfWeek: [0, 1, 2, 3, 4, 5, 6] },
      { id: 'weekly', frequency: 'weekly', daysOfWeek: [1] },
    ];
    const runs = [
      { title: 'A', status: 'DONE', localDate: '2026-11-17', templateId: 'daily' },
      { title: 'B', status: 'OPEN', localDate: '2026-11-17', templateId: 'weekly' },
      { title: 'C', status: 'DONE', localDate: '2026-11-16', templateId: 'weekly' },
    ];
    expect(filterRunsForCadence(runs, templates, 'daily', new Set(['2026-11-17']))).toHaveLength(1);
    expect(filterRunsForCadence(runs, templates, 'weekly', weekDatesInclusive('2026-11-16', '2026-11-17'))).toHaveLength(2);
  });
});
