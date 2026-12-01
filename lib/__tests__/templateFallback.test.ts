import { templateParam } from '../whatsappMessaging';
import { taskDueFallback } from '../tasks/tick';
import { emailAlertFallback } from '../gmail/digestJob';

describe('templateParam', () => {
  it('flattens newlines and runs of spaces Meta rejects', () => {
    expect(templateParam('Line one\nLine two\t  end')).toBe('Line one · Line two · end');
  });

  it('caps long values and never returns empty', () => {
    expect(templateParam('x'.repeat(300), 20)).toHaveLength(20);
    expect(templateParam('   ')).toBe('-');
  });
});

describe('taskDueFallback', () => {
  const dueAt = new Date('2026-11-23T16:00:00Z');

  it('fills store, task, and local due time', () => {
    const fb = taskDueFallback('Rockaway', [{ title: 'Close photo', dueAt }], 'America/New_York');
    expect(fb.name).toBe('task_due');
    expect(fb.params[0]).toBe('Rockaway');
    expect(fb.params[1]).toBe('Close photo');
    expect(fb.params[2]).toMatch(/11:00/);
    expect(fb.holdForReply).toBe(true);
  });

  it('mentions how many more tasks came due', () => {
    const fb = taskDueFallback('Rockaway', [
      { title: 'Close photo', dueAt },
      { title: 'Cooler temp', dueAt },
      { title: 'Restroom check', dueAt },
    ], 'America/New_York');
    expect(fb.params[1]).toBe('Close photo (+2 more tasks)');
  });
});

describe('emailAlertFallback', () => {
  const hit = (from: string, subject: string) => ({
    id: '1',
    threadId: '1',
    from,
    subject,
    snippet: '',
    date: null,
    reason: 'rule',
  });

  it('uses the sender name and subject', () => {
    const fb = emailAlertFallback('Rockaway', [hit('"McLane Pricing" <prices@mclane.com>', 'New cigarette pricing')]);
    expect(fb.name).toBe('email_rule_match');
    expect(fb.params).toEqual(['Rockaway', 'McLane Pricing - New cigarette pricing']);
  });

  it('counts extra emails', () => {
    const fb = emailAlertFallback('Rockaway', [hit('a@b.com', 'One'), hit('c@d.com', 'Two')]);
    expect(fb.params[1]).toBe('a@b.com - One (+1 more)');
  });
});
