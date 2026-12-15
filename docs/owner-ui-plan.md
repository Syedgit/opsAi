# Owner interface plan · 15 December 2026

The owner approved implementation of chat-first v2. See [implementation and screenshots](workspace-v2.md). Earlier approval gates below refer to the design phase.

## Current direction · Keep the agent conversation open

Open the selected business's lead agent conversation on sign-in. Keep the store name, agent identity, messages and composer in place as the owner uses tools. The earlier dashboard-first concepts below are historical references.

[Desktop and mobile chat mockup](concepts/chat-first.png) · Synthetic invoice example. The phone icon and original document preview are illustrative. Only expose supported actions and available source files.

**Preferred visual direction** — [Chat-first v2](concepts/chat-first-v2.png). Use deep navy navigation, mint accents, agent avatars and a receipt-style detail panel. Show the selected record once in the receipt header and as a removable tag in the composer. Clear the selection on business change. This is a static design study.

### What the 20 Zenzap references suggest

The 9.47.13 and 9.50.44 screenshots pair an agent thread with a right-hand tool panel. The 9.48.45 and 9.49.23 screens change the secondary content for tasks or search while the thread stays visible. Agent and connector catalogs also appear as separate pages. OpsAI should simplify this to a single narrow navigation column and one optional tool panel. The onboarding images suggest asking one question at a time and making additional setup optional.

### First prototype

- Desktop starts with a compact left column for business, lead agent, enabled specialists and Tools. The remaining space is chat. Do not add a separate conversation list for a single thread.
- Open one tool beside chat from Tools or an inline result. Start with Invoices, Tasks and Sales. Keep other existing destinations reachable through More. Let wide reports expand while retaining a usable chat column. Close the tool to restore full chat width.
- On a phone, use a tool sheet over the thread with the composer still available. Tapping the composer collapses the sheet. Retain sheet state, draft and scroll position when switching back and forth.
- Reuse the lead identity, photo, microphone and thread behavior in public/crew.html. Keep chat mounted across tool changes. The existing session cache stores up to 40 messages per store/thread. Scope state by signed-in user as well, clear it on logout, and reject late responses from a previous business.
- Review scenario with synthetic data — ask “Which bills are due?”, open Orchard Supply in the side panel, type “Was any of this paid?” and close the panel. The invoice context, draft and conversation must survive. Switching stores must remove all three from view. No payment controls or writes.
- Validate desktop and mobile at narrow widths, with the keyboard open and an agent reply pending. Preserve existing routes and permissions. A static link back to chat does not satisfy this interaction.

## Earlier dashboard exploration · superseded

Compare three desktop and phone layouts using the same synthetic store, date, late task, unpaid invoice and missing close. Keep the data fixed so we can judge how easily an owner can find an issue, inspect the evidence and get back.

| Concept | First thing the owner sees | Trade-off |
|---|---|---|
| Executive | Last confirmed sales and a seven-day trend | Strong for comparison, urgent work may sit too low |
| Conversation | A briefing with questions and inline records | Helpful for investigation, harder to scan repeatedly |
| **Today, recommended** | A short briefing and ranked decisions alongside the numbers | Requires clear ordering and honest incomplete-data states |

Borrow the connection between conversations and assignments from [Zenzap](https://www.zenzap.co/product), mobile access to daily staff work from [MyCo](https://www.my-co.app/about), and contextual assistants from [Kylon](https://kylon.io/). Use OpsAI's existing store, close and invoice vocabulary.

## Earlier layout

Desktop at 1440 × 940. Keep the navigation rail and use a wide center column with a narrower right column. The following copy is synthetic.

```
OpsAI        Harbor Market ▾     Tue 15 Dec · Store time       Ask OpsAI
             Today
Home         Yesterday’s close is missing. One bill is due today.
Sales
Finances     Needs attention                      Last confirmed sales
Operations   Mon 14 Dec · Close missing  Review   $4,820 · Sun 13 Dec
Team         Orchard Supply · $420 due   View     7 days · gaps labeled
Reports      Cooler check · 9 AM late    Tasks    View sales
Assistant
Settings     Recent WhatsApp activity             Ask about this store
             8:42 AM · Invoice photo received     Which bills are due?
```

On a 390 × 844 phone, put the store and date first, followed by the briefing, first actionable row, compact sales summary and recent activity. Use Home, Tasks, Ask, Finances and More in the bottom bar. Keep amount, status and action visible without sideways scrolling. Use full-screen detail on mobile and a side panel on desktop. Return to the same selection and scroll position. Defer the install invitation until the owner requests it.

Keep Plus Jakarta Sans and the existing deep green. Use a warm light canvas, ink headings, tabular digits, one emerald primary action and restrained separators. Give status a word and icon as well as color. Use one trend chart with visible missing days. Avoid repetitive boxed metrics, decorative motion and generic AI greetings.

## Three journeys to prototype

1. **Investigate a missing close.** Open yesterday's date in Sales. Show the last confirmed day separately. If data retrieval failed, offer Retry. Never equate an unavailable close with zero revenue.
2. **Review a bill from WhatsApp.** Open the vendor, remaining amount, due date and linked record. Keep an incoming photo distinct from a confirmed bill. If no link exists, show the activity separately. Ask a follow-up with the location visible. No payment or confirmation in this phase.
3. **Check a shift task.** Open an overdue reminder in Operations. Switch stores while it loads. Clear the previous store's rows, detail and chat context immediately and ignore late responses.

## Engineering sequence after design approval

| Step | Existing source | Exit condition |
|---|---|---|
| 1. Verify data | public/dashboard.html, loadOwnerOverview, api/stores/summary.ts, data.ts, today.ts | Reconcile a confirmed day, missing day and partial invoice against synthetic records. Verify owner, manager, staff and denied access. |
| 2. Build the read-only overview | public/dashboard.html, public/app-shell.js, public/app-shell.css, public/app-ui.css | Preserve existing deep links, business picker, WhatsApp setup and module visibility. Keep each section usable if another API fails. |
| 3. Connect details | public/tasks.html, public/crew.html, public/today.html and dashboard tabs | Preserve scope and back navigation. Link to lists until stable record identifiers are available. Keep chat in the existing assistant initially. |
| 4. Verify and extend | [Testing strategy](testing.md), [baseline](baseline.md) | Check desktop and mobile, keyboard use, 200% zoom, empty and offline states, long names and store changes. Record regressions separately from known failures. Extend the selected style to records and team pages. |

## Data constraints and boundaries

- The current overview already loads monthly summary, invoices, Today and session data together. A failed summary can interrupt the view. Failed invoice retrieval falls back to an empty list. Distinguish unavailable, empty and confirmed zero independently.
- Today returns up to eight open reminders, checks 14 recent closes and selects up to six open bills from 40 recent invoice records. It supplies today's close flag only. Use date-specific reporting for yesterday. Do not infer full balances, exact counts or overdue priority from these samples.
- Reminder and bill summaries lack stable record IDs. Photo metadata does not guarantee media availability or a matching invoice. Exact links and complete rankings need verified API support. Verify financial role restrictions server-side.
- Keep all-location totals, AI-generated actions, outgoing messages and approvals out of the first release. Resolve the [draft scoping concern](baseline.md) before adding any confirmation controls. Retain existing functionality. Deployment requires separate approval.

## Review criteria

Using the same test data, ask an owner to identify the store, missing close and amount due within ten seconds, then find the corresponding record in two selections or fewer. These are proposed targets. No usability test has been run. Compare all three concepts at both widths before choosing a direction.

## Visual review

[A · Executive](concepts/executive.png) · [B · AI Workspace](concepts/workspace.png) · [C · Today](concepts/today.png)

Static desktop and mobile studies using synthetic Harbor Market data. The original proposal used C for Home, A for Sales and B's inline records for Ask. Replace Pay invoice with Review bill and Complete with View task for the read-only first release. Illustrations, logo, charts and navigation are exploratory. No implementation decision yet.
