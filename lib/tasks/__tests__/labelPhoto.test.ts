import { applyLabelCaption, labelPhotoSentence, parseLabelPhoto } from '../labelPhoto';
import { interpretLabelMessage } from '../productLabels';

describe('parseLabelPhoto', () => {
  it('keeps the enjoy-by line and drops a missing date', () => {
    expect(
      parseLabelPhoto('{"name":"Chili bag","expiresOn":"2026-12-08","expiresAt":"19:33","holdHours":4,"phrase":"enjoy"}')
    ).toEqual({
      name: 'Chili bag',
      expiresOn: '2026-12-08',
      expiresAt: '19:33',
      holdHours: 4,
      phrase: 'enjoy',
    });
    expect(parseLabelPhoto('{"name":null,"expiresOn":null,"expiresAt":null,"holdHours":null,"phrase":"use"}')).toMatchObject({
      name: null,
      expiresOn: null,
      phrase: 'use',
    });
    expect(parseLabelPhoto('not json')).toBeNull();
  });
});

describe('labelPhotoSentence', () => {
  const today = '2026-12-08';

  it('turns a sticker read into the same save as a typed label', () => {
    const sentence = labelPhotoSentence({
      name: 'Chili bag',
      expiresOn: '2026-12-08',
      expiresAt: '19:33',
      holdHours: 4,
      phrase: 'enjoy',
    });
    expect(sentence).toBe('Chili bag enjoy by 12/8/26 7:33pm (4 hrs)');
    const ask = interpretLabelMessage(sentence || '', today);
    if (ask?.kind !== 'save') throw new Error('expected a label');
    expect(ask.labels[0]).toMatchObject({ name: 'Chili Bag', expiresOn: '2026-12-08', expiresAt: '19:33', holdHours: 4 });
  });

  it('uses the caption when the flavor name was cut off', () => {
    const sentence = labelPhotoSentence({
      name: null,
      expiresOn: '2026-12-15',
      expiresAt: '15:40',
      holdHours: null,
      phrase: 'use',
    });
    expect(applyLabelCaption(sentence || '', 'pickles')).toBe('pickles use by 12/15/26 3:40pm');
    expect(applyLabelCaption('Chili bag enjoy by 12/8/26 7:33pm', 'ignore me')).toBe('Chili bag enjoy by 12/8/26 7:33pm');
  });
});

it('does not turn a nonexistent expiry date into a reminder', () => {
  const fields = parseLabelPhoto('{"name":"Example","expiresOn":"2026-02-29"}');
  expect(fields?.expiresOn).toBeNull();
  expect(labelPhotoSentence(fields!)).toBeNull();
  expect(parseLabelPhoto('{"expiresOn":"2028-02-29"}')?.expiresOn).toBe('2028-02-29');
});
