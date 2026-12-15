# Chat workspace v2 · 15 December 2026

Implemented locally at [/crew](http://localhost:3000/crew). Email login defaults to chat after onboarding. Explicit return paths and standalone dashboard links remain available. No deployment, production write, live AI evaluation or outbound WhatsApp test was performed.

## Chrome screenshots with synthetic responses

| View | Chat | Invoice and follow-up |
|---|---|---|
| Desktop | [1440 px](screenshots/v2/chat-1440.png) | [1440 px](screenshots/v2/invoice-1440.png) |
| Tablet | [900 px](screenshots/v2/chat-900.png) | [900 px](screenshots/v2/invoice-900.png) |
| Phone | [390 px](screenshots/v2/chat-390.png) | [390 px](screenshots/v2/invoice-390.png) |

## Behavior and boundaries

- public/crew.html retains the existing photo, microphone, suggested prompts, confirmation and ask paths. It uses store-configured agent names and available specialists. Thread storage is partitioned by account, store and agent. Older unscoped chat caches are not imported. Draft text and pending images are in memory. Switching business creates a new document.
- public/workspace.js and workspace.css render read-only sales, invoices, expenses, tasks, schedule and weekly reports without replacing the thread. Expanded editors, administration, dashboard and settings open separately so the original workspace stays available. The app's existing framing protection remains in place.
- A structured single-invoice reply can open a matching vendor and invoice number. Multiple matches or incomplete context fall back to the list. An invoice tag keeps the selected snapshot in chat history for follow-ups until removed. Closing the panel does not remove the tag. Reopen a record after edits to refresh it. The tag is informational and cannot authorize payment. The underlying list endpoints retain their existing limits.
- public/app-shell.js skips automatic link redirection in workspace mode and clears crew storage on logout. public/login.html preserves explicit destinations. No changes to api/, lib/, src/, WhatsApp handlers, schema or deployment configuration.
- scripts/ui-preview.ts provides a labeled offline chat reply, agent catalog, sales fields, sample billing and reports anchored to the fixture dates. Preview never tests the live model or payment provider.

## Verification

- npm run build passed, including both prebuild TypeScript checks. The preview script also passed a standalone strict TypeScript check.
- npm test -- --runInBand ran 98 suites. 90 passed and 8 failed. 1,121 tests passed, 56 failed and one was skipped. Compared failure names with the baseline. The crew markup check now passes and no new failures appeared.
- npm run lint has the same four errors and 93 warnings recorded in the [baseline](baseline.md).
- npm run e2e:demo still passed 1 of 21 cases and 197 of 495 checks. In a temporary diagnostic copy only, supplying a no-op for the missing releaseHeldMessages mock allowed 8 cases to pass. The checked-in replay harness remains unchanged. This does not establish live WhatsApp delivery or complete workflow parity.
- The isolated Chrome smoke test passed on desktop, tablet and mobile widths. It exercises a structured invoice reply, payment follow-up, tag removal, photo attachment retention, denied responses, all six tool panels, agent changes, disabled-agent filtering, drafts and two stores. All API calls were intercepted. No physical phone, microphone, payment or live AI result was tested.
- A separate loopback check used the real login handler with in-memory account storage and sample data. It verified a signed-in OWNER, direct entry into chat, three invoice rows, and rendering of setup, sales, invoice, expense, weekly report, billing and pricing pages. This is not proof of deployed tenant isolation.

The existing single-draft confirmation scoping concern in the baseline remains open. Verify that path with two isolated stores before enabling new financial actions.
