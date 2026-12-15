# Owner requirements

These are proposed acceptance criteria. Existing code indicates partial support and does not establish release readiness.

| Area | Current evidence | Acceptance scenario |
|---|---|---|
| Overview | public/today.html, lib/todayBoard.ts, dashboard tabs | Identify the highest priority issue, store, local date and freshness. Open the source record and return without losing filters. |
| Assistant | public/crew.html, api/stores/ask.ts | Answer with source, period and amount. Explain missing inputs and require confirmation for changes. |
| Analytics | api/stores/data.ts, summary.ts | Reconcile sales, expenses and deposits with confirmed records across a period larger than one page. Distinguish missing days from zero sales. |
| Invoices and expenses | public/dashboard.html, lib/understanding/invoiceBalance.ts | Show vendor, due date, partial payments, outstanding amount and provenance. A repeated confirmation must not duplicate an expense. |
| Daily tasks | lib/tasks/tick.ts, evidence.ts | Show overdue work, assignee, evidence and completion at store-local midnight. |
| Scheduling | lib/tasks/schedule.ts, lib/publishSchedule.ts | Preview shifts, flag overlaps, confirm recipients and distinguish sent from failed delivery. |
| Alerts | api/cron/digest.ts, lib/tasks/invoiceReminder.ts | Deduplicate reminders and link each to an actionable record. Verify acknowledgement and escalation rules with owners. |
| Locations | UserStore and business picker | Switch without retaining the last store's rows, drafts or chat context. Aggregate only authorized sites with explicit scope. |
| Channel consistency | lib/aiChatAsk.ts, lib/whatsappCommands.ts | Replay the same question and action in each channel. Match dates, totals, authorization and final status. |

[Proactive insights](insights.md) must preserve drafts, show one source-linked suggestion at most, and leave sending under user control.

Every enabled web agent should let an authorized user open sales, invoices, tasks, expenses, schedules and reports while keeping chat visible. Preserve store module settings, billing entitlements, per-agent history and confirmation behavior. Dashboard, team setup, settings and More use the existing separate tabs.
