import { closeFiledOn, openBill, photoKind, photoNote } from '../todayBoard';

describe('today board', () => {
  it('matches a close to the store day', () => {
    expect(closeFiledOn({ report_date: '2026-12-08' }, '2026-12-08')).toBe(true);
    expect(closeFiledOn({ report: { reportDate: '2026-12-07' } }, '2026-12-08')).toBe(false);
  });

  it('keeps a bill that still has money owed', () => {
    expect(openBill({ vendor: 'HLA', amount: 200, remaining: 50, paid: 'N', due_date: '2026-12-20' })).toEqual({
      vendor: 'HLA',
      amount: 50,
      due: '2026-12-20',
    });
    expect(openBill({ vendor: 'Pepsi', paid: 'Y', remaining: 0, amount: 10 })).toBeNull();
    expect(openBill({ _kind: 'invoice_payment', paid: 'N', remaining: 5, amount: 5 })).toBeNull();
  });

  it('names a photo by what it was filed as', () => {
    expect(photoKind('INVOICE_EXPENSE')).toBe('Invoice');
    expect(photoKind('daily_close')).toBe('Close');
    expect(photoKind(null)).toBe('Photo');
    expect(photoNote('  Lava  boxes  ')).toBe('Lava boxes');
  });
});
