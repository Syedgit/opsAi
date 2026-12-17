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

Every enabled web agent should let an authorized user open sales, invoices, tasks, expenses, schedules and reports while keeping chat visible. Preserve store module settings, billing entitlements, per-agent history and confirmation behavior. Open Dashboard, team setup, Settings, More and full editors in the same tab with the chat draft intact.

### WhatsApp task briefs

For each business and matching set of recipients, combine tasks due on the same tick. Show counts, up to two titles with actual task numbers, local times and proof requirements, plus the remaining count. Put critical checks and expiry items first. `TASKS` requests current open work. Send one routine alert per scheduled occurrence, even when proof never arrives. Explicit repeat schedules create new occurrences. Keep the timed expiry warning and critical manager escalation separate. Owner briefs count completed, open and missed tasks rather than enumerating completed work.

### Customers and project work

Owners and managers of a construction, handyman or Other business can find a customer, draft an itemized USD estimate, review it before saving, print it and explicitly mark it accepted or declined. Acceptance turns the same record into an active job. Completing a job does not record a payment. Start from a blank estimate, a typed `Quote for Alex: Paint bathroom, materials $250, labor $800` or a recently confirmed quote/job in the Inbox. Require a deliberate customer selection and leave missing amounts blank.

Barber shops get customer contacts and preferences only. Do not enable these records for clinics or the legacy mixed appointment category. This does not provide patient records, booking, outbound delivery or automatic invoicing.

### Chat suggestions

Show owners and managers up to three suggested questions above the composer. Prioritize the selected agent’s specialty, enabled modules and business type. Keep all authorized tools accessible through navigation. Only suggest review when the selected store has pending drafts or flagged records. Suggest expiry only for active product labels dated today through three days ahead using the store date.

## 7-Eleven labels and accountability

Follow [the shift workflow](seven-eleven.md). Preserve store-wide delivery and existing label updates for other business types. Keep the chat composer accessible from Tasks. Separate a nightly check from product removal or replacement.

### Inspection readiness

Show participating 7-Eleven owners and managers tracked readiness, pending and untracked counts, critical and repeat issues, points at risk and the last imported result. Keep empty estimates distinct from zero. Link to the full inspection for the same store.

### Proactive inspection briefing

Use one existing alert slot in lead chat for a current inspection priority. Respect store type, inspection preferences and editor access. Keep prompts editable and avoid automatic sending. Show only supported history and compare imported reports from distinct months.

Settings navigation must preserve the selected store, visible tools, active agent and unsent composer state. Business-specific links carry the current store ID. Shift schedule and inspection links follow enabled features.

An owner can create a business without WhatsApp. Only the signed-in owner can use the self-service connection flow. Preserve existing assignments, prevent number takeover and keep app chat available while a link is pending. A WhatsApp login and WhatsApp notifications remain separate from the business setup requirements.

Show the selected business’s owner connection status even when setup was skipped. Keep the signed-in owner’s direct chat, staff access and business group invitations separate. A failed check must offer retry without reporting a disconnected account. Opening the panel must never create a group or send a message.

Chat must accept a single image from camera, clipboard or device. Allow a caption, preview and removal before sending. Keep text paste intact. If permissions fail, keep browsing available. Invoice drafts require explicit confirmation.

Financial replies should use current business data and avoid repeating an unsupported amount from chat history. Financial photos with uncertain fields must identify what to review before approval. A failed check must never silently replace a printed invoice total with a computed value.
