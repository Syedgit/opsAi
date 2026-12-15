# Proactive owner insights · 15 December 2026

One dismissible suggestion appears above the lead chat composer when the selected store has a qualifying item. Select the text to inspect the source. **Ask AI** prepares an editable question. Only pressing Send invokes the existing chat agent. A draft, attachment or selected invoice prevents the suggestion from replacing the current context.

## Selection rules

1. Show the earliest overdue or due-today invoice with an explicit positive balance. Break ties by largest balance.
2. Otherwise surface an open task already escalated on the store board.
3. Otherwise show a bill due within three calendar days.
4. Otherwise compare yesterday with the preceding seven calendar days. Require positive recorded sales and a close yesterday and on at least four comparison days. Show changes of 20% or more in either direction. The comparison does not adjust for weekday or seasonality and cannot establish a cause.

These defaults are product choices. The store board supplies the local date. The existing data API reads up to 100 recent invoice-related rows before filtering, so older unpaid items can be absent. The suggestion is a snapshot at workspace load. Dismissing or sending clears it until reload. No new database writes, scheduled calls, background AI requests or WhatsApp messages.

## Verification

Synthetic Chrome checks passed at 390, 900 and 1440 pixels in scripts/workspace-smoke.cjs. They exercised prioritization, no automatic question submission, draft preservation, opening the matching invoice, dismissal, store switching, staff restrictions, missing data, access denial and a sales drop. The tests use intercepted responses. No live AI answer or WhatsApp delivery was evaluated.

- [Phone invoice](screenshots/insights/chat-390.png) and [desktop invoice](screenshots/insights/chat-1440.png)
- [Phone sales change](screenshots/insights/sales-insight-390.png) and [tablet sales change](screenshots/insights/sales-insight-900.png)

The isolated regression run passed 98 Jest suites with 1,182 passing tests and one skipped optional PDF case. All 629 checks across 21 WhatsApp replay cases passed. Build and both TypeScript checks passed. Lint had 93 warnings and no errors. JavaScript syntax and Git whitespace checks passed.
