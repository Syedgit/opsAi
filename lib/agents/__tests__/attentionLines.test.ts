import { attentionLine } from '../attentionLines';

describe('attentionLine', () => {
  it('names a pending invoice without a phone or the raw message', () => {
    const line = attentionLine({
      type: 'INVOICE_EXPENSE',
      payloadJson: { _kind: 'invoice', vendor: 'Empire Snacks LLC', amount: 90.72, invoice_date: '2026-12-05' },
    });
    expect(line).toBe('Invoice · Empire Snacks LLC · $90.72 · 2026-12-05');
  });

  it('adds the review note on a flagged sale', () => {
    const line = attentionLine({
      type: 'STORE_SALES',
      payloadJson: { _kind: 'daily_close', report_date: '2026-11-23', total_inside: 243 },
      note: 'Unclear: deposit',
    });
    expect(line).toBe('Sale · $243.00 · 2026-11-23 — Unclear: deposit');
  });
});