import { categorizeProduct, dateInText, describeSavedLabels, interpretLabelMessage, labelKey, labelReminderPlan, nameForPlacement, parseLabelDate, placeLabel } from '../productLabels';

describe('parseLabelDate', () => {
  const today = '2026-12-08';

  it('keeps an explicit day this year and rolls a past month into next year', () => {
    expect(parseLabelDate('12/18', today)).toBe('2026-12-18');
    expect(parseLabelDate('1/5', today)).toBe('2027-01-05');
    expect(parseLabelDate('12/18/26', today)).toBe('2026-12-18');
    expect(parseLabelDate('2026-12-20', today)).toBe('2026-12-20');
    expect(parseLabelDate('Dec 18', today)).toBe('2026-12-18');
    expect(parseLabelDate('January 5th', today)).toBe('2027-01-05');
  });
});

describe('categorizeProduct', () => {
  it('maps the 7-Clean shelves and leaves anything else as Other', () => {
    expect(categorizeProduct('Hot dog buns')).toMatchObject({ group: 'Hot food', standardId: 'PF6' });
    expect(categorizeProduct('Taquitos')).toMatchObject({ group: 'Hot food', standardId: 'PF5' });
    expect(categorizeProduct('Milk')).toMatchObject({ group: 'Dairy', standardId: 'FS6' });
    expect(categorizeProduct('Cheese and chili bag')).toMatchObject({ group: 'Condiment', standardId: 'FS1' });
    expect(categorizeProduct('Coffee milk')).toMatchObject({ group: 'Coffee', standardId: 'FS6' });
    expect(categorizeProduct('Cold well creamer')).toMatchObject({ group: 'Dairy', standardId: 'FS6' });
    expect(categorizeProduct('Coke bib')).toMatchObject({ group: 'Fountain', standardId: null });
    expect(categorizeProduct('Motor oil')).toMatchObject({ group: 'Other', category: 'other', standardId: null });
  });
});

describe('interpretLabelMessage', () => {
  const today = '2026-12-08';

  it('reads one label and a list of labels', () => {
    const one = interpretLabelMessage('hot dog buns expire 12/18', today);
    expect(one).toMatchObject({ kind: 'save' });
    if (one?.kind !== 'save') return;
    expect(one.labels).toEqual([
      expect.objectContaining({ name: 'Hot Dog Buns', expiresOn: '2026-12-18', standardId: 'PF6' }),
    ]);

    const many = interpretLabelMessage(
      ['labels', 'taquitos exp 12/19', 'dairy milk 1/5', 'fountain bib 1/2'].join('\n'),
      today
    );
    if (many?.kind !== 'save') throw new Error('expected labels');
    expect(many.labels.map((label) => [label.name, label.expiresOn, label.group])).toEqual([
      ['Taquitos', '2026-12-19', 'Hot food'],
      ['Dairy Milk', '2027-01-05', 'Dairy'],
      ['Fountain Bib', '2027-01-02', 'Fountain'],
    ]);
  });

  it('answers a list question and ignores a close', () => {
    expect(interpretLabelMessage('what is expiring', today)).toEqual({ kind: 'list' });
    expect(interpretLabelMessage('cash 298 card 1355 gas 1440', today)).toBeNull();
    expect(interpretLabelMessage('pepsi invoice due 12/18', today)).toBeNull();
  });

  it('keeps two different flavor names as two products', () => {
    const many = interpretLabelMessage('creamer 1 cold milk expire 12/18\ncreamer 2 cold milk expire 12/22', today);
    if (many?.kind !== 'save') throw new Error('expected labels');
    expect(many.labels.map((label) => [label.name, label.printed, label.group])).toEqual([
      ['Creamer 1 Cold Milk', 'Creamer 1 Cold Milk', 'Dairy'],
      ['Creamer 2 Cold Milk', 'Creamer 2 Cold Milk', 'Dairy'],
    ]);
  });

  it('reads enjoy by, use by, expire by, best by, and sell by, and ignores prepared', () => {
    const sheet = interpretLabelMessage(
      [
        'chili bag enjoy by 12/8 7:33pm (4 hrs) prepared 12/8 3:33pm',
        'franke gallon milk use by 12/11 3:38pm',
        'hot dog buns expire by 12/22',
        'salsa best by Dec 15',
        'ketchup sell-by 12/15 3:40pm',
        'mustard discard by 1/5',
        'pickles use-by 12/15',
        'big flavor bar use by Jan 7, 2027 3:41pm',
        'motor oil enjoy by 12/20',
      ].join('\n'),
      today
    );
    if (sheet?.kind !== 'save') throw new Error('expected labels');
    expect(sheet.labels.map((label) => [label.name, label.expiresOn, label.expiresAt, label.group])).toEqual([
      ['Chili Bag', '2026-12-08', '19:33', 'Condiment'],
      ['Franke Gallon Milk', '2026-12-11', '15:38', 'Dairy'],
      ['Hot Dog Buns', '2026-12-22', null, 'Hot food'],
      ['Salsa', '2026-12-15', null, 'Condiment'],
      ['Ketchup', '2026-12-15', '15:40', 'Condiment'],
      ['Mustard', '2027-01-05', null, 'Condiment'],
      ['Pickles', '2026-12-15', null, 'Condiment'],
      ['Big Flavor Bar', '2027-01-07', '15:41', 'Other'],
      ['Motor Oil', '2026-12-20', null, 'Other'],
    ]);
    const chili = sheet.labels.find((label) => label.name === 'Chili Bag');
    expect(chili?.holdHours).toBe(4);
  });

  it('also reads best before, good until, expiration, tonight, and tomorrow', () => {
    const extra = interpretLabelMessage(
      ['relish best before 12/15', 'cheese good until 12/13', 'buns expiration 12/22', 'chili enjoy by tonight 7:33pm', 'milk use by tomorrow'].join('\n'),
      today
    );
    if (extra?.kind !== 'save') throw new Error('expected labels');
    expect(extra.labels.map((label) => [label.name, label.expiresOn, label.expiresAt])).toEqual([
      ['Relish', '2026-12-15', null],
      ['Cheese', '2026-12-13', null],
      ['Buns', '2026-12-22', null],
      ['Chili', '2026-12-08', '19:33'],
      ['Milk', '2026-12-09', null],
    ]);
  });

  it('turns a prepared time plus an hour hold into the enjoy-by clock', () => {
    const held = interpretLabelMessage('chili bag prepared 3:33pm (4 hrs)', today);
    if (held?.kind !== 'save') throw new Error('expected a label');
    expect(held.labels[0]).toMatchObject({ name: 'Chili Bag', expiresOn: '2026-12-08', expiresAt: '19:33' });
  });

  it('asks for the product when the date is the only thing readable', () => {
    expect(interpretLabelMessage('use by 12/15 3:40pm', today)).toMatchObject({
      kind: 'save',
      labels: [expect.objectContaining({ name: 'Unnamed', expiresOn: '2026-12-15', expiresAt: '15:40' })],
    });
    expect(interpretLabelMessage('chili enjoy by soon', today)).toEqual({ kind: 'need_date' });
    expect(interpretLabelMessage('milk enjoy by 12/1/26', today)).toEqual({ kind: 'past', expiresOn: '2026-12-01' });
  });

  it('uses one key per spot, and the same printed words do not collapse', () => {
    expect(labelKey('Hot Dog Buns', 'Hot Dog Buns')).toBe(labelKey('hot dog buns', 'hot dog buns'));
    expect(labelKey('Creamer 1', 'Cold milk')).not.toBe(labelKey('Creamer 2', 'Cold milk'));
  });
});

describe('placeLabel', () => {
  const first = { slot: 'Cold Milk', printed: 'Cold Milk', expiresOn: '2026-12-18' };

  it('updates the same flavor name and leaves a different name alone', () => {
    expect(placeLabel('cold milk', '2026-12-18', [])).toEqual({ slot: 'Cold Milk', printed: 'Cold Milk', mode: 'create' });
    expect(placeLabel('cold milk', '2026-12-22', [first])).toEqual({ slot: 'Cold Milk', printed: 'Cold Milk', mode: 'replace' });
    const franke = { slot: 'Franke Gallon Milk', printed: 'Franke Gallon Milk', expiresOn: '2026-12-11' };
    expect(placeLabel('cold well milk', '2026-12-11', [franke])).toEqual({
      slot: 'Cold Well Milk',
      printed: 'Cold Well Milk',
      mode: 'create',
    });
    expect(placeLabel('franke gallon milk', '2026-12-20', [franke])).toEqual({
      slot: 'Franke Gallon Milk',
      printed: 'Franke Gallon Milk',
      mode: 'replace',
    });
  });

  it('keeps the sticker words when the message already split off the spot', () => {
    const message = interpretLabelMessage('creamer 1 cold milk expire 12/18', '2026-12-08');
    if (message?.kind !== 'save') throw new Error('expected a label');
    expect(nameForPlacement(message.labels[0])).toBe('Creamer 1 Cold Milk');
    expect(placeLabel(nameForPlacement(message.labels[0]), '2026-12-18', [])).toEqual({
      slot: 'Creamer 1 Cold Milk',
      printed: 'Creamer 1 Cold Milk',
      mode: 'create',
    });
  });

  it('updates the named creamer and leaves the others', () => {
    const existing = [
      { slot: 'Creamer 1 Cold Milk', printed: 'Creamer 1 Cold Milk', expiresOn: '2026-12-18' },
      { slot: 'Creamer 2 Cold Milk', printed: 'Creamer 2 Cold Milk', expiresOn: '2026-12-20' },
    ];
    expect(placeLabel('creamer 1 cold milk', '2027-01-05', existing)).toEqual({
      slot: 'Creamer 1 Cold Milk',
      printed: 'Creamer 1 Cold Milk',
      mode: 'replace',
    });
    expect(placeLabel('creamer 3 cold milk', '2027-01-08', existing).mode).toBe('create');
  });

  it('reads a later date from a task reply', () => {
    expect(dateInText('1/20', '2026-12-08')).toBe('2027-01-20');
    expect(dateInText('done', '2026-12-08')).toBeNull();
    expect(dateInText('12/8', '2026-12-08')).toBeNull();
  });
});

describe('labelReminderPlan', () => {
  const today = '2026-12-08';
  const morning = new Date('2026-12-08T13:00:00Z');

  it('reminds 4 hours before the expiration clock', () => {
    expect(labelReminderPlan({ expiresOn: '2026-12-08', expiresAt: '19:33' }, today, morning, 'America/New_York')).toEqual({
      startTime: '15:33',
      line: 'Reminder at 3:33pm, 4 hours before it expires.',
    });
    expect(labelReminderPlan({ expiresOn: '2026-12-11', expiresAt: '15:38' }, today, morning, 'America/New_York')).toEqual({
      startTime: '11:38',
      line: 'Reminder at 11:38am, 4 hours before it expires.',
    });
    expect(labelReminderPlan({ expiresOn: '2026-12-22', expiresAt: null }, today, morning, 'America/New_York')).toEqual({
      startTime: '15:00',
      line: 'Reminder at 3:00pm, 4 hours before it expires.',
    });
  });
});

describe('describeSavedLabels', () => {
  const today = '2026-12-08';

  it('tells the employee the enjoy-by clock and when the reminder fires', () => {
    const text = describeSavedLabels(
      {
        saved: [
          {
            name: 'Chili Bag',
            expiresOn: '2026-12-08',
            expiresAt: '19:33',
            group: 'Condiment',
            change: 'created',
            reminderLine: 'Reminder at 3:33pm, 4 hours before it expires.',
            askName: false,
          },
          {
            name: 'Franke Gallon Milk',
            expiresOn: '2026-12-11',
            expiresAt: '15:38',
            group: 'Dairy',
            change: 'updated',
            reminderLine: 'Reminder at 11:38am, 4 hours before it expires.',
            askName: false,
          },
        ],
        skipped: [],
      },
      today
    );
    expect(text).toBe(
      [
        'Saved. Chili Bag expires today at 7:33pm.',
        'Reminder at 3:33pm, 4 hours before it expires.',
        '',
        'Updated. Franke Gallon Milk expires Dec 11 at 3:38pm.',
        'Reminder at 11:38am, 4 hours before it expires.',
      ].join('\n')
    );
  });

  it('asks which product a date belongs to', () => {
    const text = describeSavedLabels(
      {
        saved: [
          {
            name: 'Unnamed',
            expiresOn: '2026-12-15',
            expiresAt: '15:40',
            group: 'Other',
            change: 'created',
            reminderLine: 'Reminder at 11:40am, 4 hours before it expires.',
            askName: true,
          },
        ],
        skipped: [],
      },
      today
    );
    expect(text).toBe('Saved. It expires Dec 15 at 3:40pm.\nWhat product is this?');
  });
});
