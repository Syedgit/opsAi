# Testing strategy

### WhatsApp task briefs

2026-12-16: Replayed 15 scheduler ticks across three synthetic businesses with outbound messages intercepted. A 10:00 daily task stayed open without proof and sent next at 10:00 the following day. A separate 10:00–10:30 half-hour schedule sent twice, with no extra sends at 10:15 or 10:45. The timed label warning and critical manager escalation each fired once. Sequential replay only, no concurrent workers or live delivery. Updated `recurrence.test.ts`; Jest not run.

Chrome fixture checks at 1440 and 390 px passed Crew, setup, Agent, Reminders (old interval absent, explicit repeats toggle without changing the time), sales, invoices, expenses, summary, billing, home and pricing. Local session at login, no authenticated S002 test. Build and both TypeScript checks passed. Lint: 93 warnings, no errors.

Earlier brief tests (2026-12-15): a 14-item batch displayed two titles and “+12 more”; a store without local numbers received no delivery. The two-follow-up policy tested that day has been removed.

Chrome at 1440 and 390 px with intercepted APIs passed Crew (sample expiry reply and composer), Tasks setup, Agent, People, Reminders switch off/on, sales, invoices, expenses, summary, billing, home and pricing. The signed-in browser was at login; no live S002 verification. Both TypeScript projects and build passed; lint: 93 warnings, no errors.

With Playwright resolvable in Node, Chrome installed and the local app on port 3000, run `node scripts/workspace-smoke.cjs` from the repository root. Set SHOTS to an output directory for synthetic screenshots. This test intercepts all API requests. See [v2 evidence](workspace-v2.md).

Use Node 20.19.0 per .nvmrc or a supported version in package.json. Confirm the expected dependency lock and generated Prisma client before comparing results. Never point tests at live records. Use a temporary checkout without .env and with disposable output paths.

| Command | Scope |
|---|---|
| npm run type-check | Both TypeScript projects, excluding tests |
| npm run build | Prebuild checks then src and lib emit to dist |
| npm run lint and npm run lint:strict | ESLint over src, api and lib. Strict mode permits no warnings. |
| npm run format:check | Prettier check of src and api |
| npm test -- --runInBand | Jest with ts-jest, serial to limit memory pressure |
| npm run e2e:demo | Strict replay of tracked cases through scripts/e2e/world.ts |
| npm run e2e | Expects local samples/cases. Review provenance before use. Never enable live mode by default. |

For browser smoke tests use npm run preview for sample data. Open /dashboard, select a business and check sales, invoices, expenses, reports, tasks, crew and billing. Capture at 1440×940 and 390×844. Distinguish missing preview endpoints from application errors. For the real adapter use scripts/local-app.ts only with verified environment isolation. Never send real messages, save financial examples or activate scheduler ticks during discovery.

Add automated coverage for signed-out redirect, cookie login, two-store role changes, expired drafts, double submit, delayed replies, offline/error states and large date ranges. Record HTTP outcomes, rendered amounts and fixture scope. CI in .github/workflows/ci.yml also needs a clean-install check. Compare with [baseline](baseline.md).

The [Phase 3 browser checks](phase-3.md) use synthetic responses. Set SHOTS to a test-only directory to capture the three viewport sizes.

[Insight regression coverage and screenshots](insights.md) include denied, empty and store-switch cases.

The shared agent checks in lib/__tests__/workspaceAgents.test.ts cover all six agent IDs, Standard plan routing and denial for staff. The Chrome smoke test checks explicit navigation without a model call, all six panels under Mira and a synthetic response with invoice, sales and task links at 390, 900 and 1440 pixels. The API answer is mocked. The test does not validate live model accuracy or external deliveries.

Appearance pass on 15 December 2026. Chrome tested interactive landing icons, workspace channel URLs, theme persistence, staff visibility and agent flows at 390, 900 and 1440 px. With reduced motion the preview showed a zero-duration theme transition. Public landing and pricing plus synthetic setup, people, Gmail, Sheets, billing and financial views fit at 390 and 1440 px. The S002 preview had empty invoice and expense lists, so S001 supplied populated rows. Rechecked phone and desktop invoice and expense widths after the final layout adjustment. Live OAuth, spreadsheet synchronization and WhatsApp delivery were not exercised.

### Customer workspace

Run `node scripts/customer-work-smoke.cjs` with localhost:3000, Playwright and Chrome. The in-memory adapter and intercepted APIs exercise the service functions, not PostgreSQL transactions. Role and category checks, two locations, missing and flagged amounts, integer totals, duplicate creation, stale updates and source isolation passed. At 1440 and 390 px, Chrome passed empty/error/denied states, a confirmed Inbox example, typed estimates, review, print isolation, job acceptance, completion and customer history.

A separate intercepted browser pass at both widths checked Crew (`what is expiring` with a fixture reply and composer controls), setup and Agent, sales cash, invoice vendor/amount, expense description/amount, weekly totals, billing plan/prices and dialog, home and pricing. After shortening the search placeholder and raising the payment sheet above the bottom nav, all passed with Plus Jakarta Sans loaded. Signed-in Crew redirected to login. Anonymous `/api/stores/work` returned 401. No real account writes, photo extraction, live AI, WhatsApp, payments or Jest run. Both TypeScript checks and build passed; lint had 93 warnings and no errors.

### Phase 1 agent regression checks

- lib/__tests__/workspaceAgents.test.ts verifies the web API selects a permitted identity, rejects unknown IDs and staff requests, and retains the caller context and supervisor fallback.
- lib/__tests__/aiChatAsk.test.ts compares the exact tool lists passed to the simulated model for each identity with Books enabled and disabled.
- lib/agents/__tests__/agentLoop.test.ts exercises one mixed sales, invoices and tasks request per identity and checks that a web profile cannot change the WhatsApp system prompt.
- A separate isolated check exercised the real web handler, reasoning loop and list_tasks executor with simulated model, membership and database responses. All six identities returned their expected name and the same authorized tool set for one demo store.
- These checks validate routing and instructions. They do not establish how reliably a live model will follow the specialty or how a WhatsApp provider will deliver a message.

### Dynamic chat shortcuts · 2026-12-15

- `node --test scripts/chat-shortcuts.test.cjs` passed for all six agent priorities, store mismatch, feature gates, permissions and expiry boundaries.
- `node scripts/workspace-smoke.cjs` passed in Chrome at 1440, 390 and 900 px with intercepted API responses. Checked agent changes, store switching, draft review, staff denial and row width.
- In an isolated copy, 99 Jest suites passed with 1,199 tests passed and one skipped. Build and both compiler projects passed. Lint reported 93 warnings and no errors. Synthetic WhatsApp replay passed all 629 checks across 21 cases. No live delivery or authenticated database verification.

## 7-Eleven phases 1 and 2

The isolated full Jest run passed 1,210 tests across 100 suites, including the local debrief PDF, API roles and store type, duplicate labels, night shift handoff, manager escalation, removed stock and staff completion. Both TypeScript projects and build passed. Lint reported 93 warnings and zero errors. Synthetic WhatsApp replay passed 629 checks across 21 scenarios. Chrome smoke checks passed at 390, 900 and 1440 pixels with intercepted API calls. Local chat returned 200 and unsigned Tasks returned 401. Live WhatsApp, AI photo extraction, scheduled delivery and real database writes were not exercised.

### 7-Eleven phase 3

All 1,212 Jest tests across 100 suites passed. The 53 endpoint tests passed again with the disabled inspection preference assertion. Build and both TypeScript projects passed. Lint had 93 warnings and zero errors. All 629 synthetic WhatsApp checks passed. Mocked Chrome checks at 390, 900 and 1440 px covered priority details, a mismatched store response, retry, empty scores, label controls and switching to an office. Local chat and inspection pages returned 200 and the signed-out summary returned 401. No live delivery or authenticated production data was used.

### 7-Eleven phase 4

All 1,213 Jest tests across 100 suites passed, including distinct problem dates, a year boundary and a previous-month query restricted to the selected store. Both TypeScript projects, build and chat shortcut tests passed. Lint had 93 warnings and no errors. The WhatsApp replay passed 629 checks in 21 cases. Intercepted Chrome checks at 390, 900 and 1440 px verified the proactive briefing, priority routing, editable prompts without automatic submission, historical percentage-point comparison, invoice fallback and office isolation. The local server returned 200 for chat and 401 for signed-out inspection access. No live AI, production writes or WhatsApp delivery were used.

Workspace Settings passed the mocked Chrome smoke suite at 390, 900 and 1440 px. The tests cover unchanged tools, draft and attachment retention, selected-store links, staff restrictions and agent navigation without submitting a question. The chat shortcut tests also passed. No live account changes were made.

### Workspace navigation

Start the synthetic preview with `PREVIEW_PORT=31997 npm run preview` and run `node scripts/workspace-editors.cjs` with Chrome, Playwright and path-to-regexp-updated available. The test blocks external and non-GET requests, simulates the configured framing headers and checks nested tools, Back, Close, single-tab behavior, business and draft retention at 390, 900 and 1440 pixels. It does not test live OAuth, payments or saving forms.

### Optional WhatsApp connection

Run the whatsappConnect and storeOwnerOnboarding Jest suites, scripts/onboarding-smoke.cjs and scripts/workspace-smoke.cjs. Verify app-only setup, owner status, QR generation, draft retention, wrong sender, wrong business, inactive access, group rejection, expiry, duplicate delivery and consumed receipts. The browser scripts intercept API calls. Use an isolated test business and an authorized test line before evaluating real delivery or concurrent PostgreSQL transactions. The demo replay adapter supports scalar string exclusions so unrelated customer records stay out of schedule checks.

WhatsApp shortcut regression coverage uses intercepted browser requests. scripts/workspace-smoke.cjs checks skipped setup, disabled group links and subsequent connection. scripts/workspace-editors.cjs checks a linked owner, a matching synthetic group invitation, directory navigation, denied status and retry. scripts/onboarding-smoke.cjs covers the completion card. No messages, group creation or production records are required.

Gmail digest tests use synthetic message timestamps at window boundaries, mixed direct and group rules, and a lost concurrent claim. The Gmail and task endpoint suites passed 71 tests without contacting providers.

Run CAPTURE_ONLY=1 node scripts/workspace-smoke.cjs against port 3000 with Chrome and Playwright. Synthetic camera capture, stream shutdown, permission denial, simulated clipboard button, paste event, caption preservation, file chooser and no automatic send passed at 390, 900 and 1440 px. Both TypeScript projects and the 46 agent loop, chat photo and AI chat tests passed. No external delivery or live OCR benchmark.

### December 17 · Financial and photo guardrails
In an isolated checkout without local environment secrets, 1,246 tests across 102 suites passed. Build and both TypeScript projects passed. Lint reported 93 warnings and no errors. The strict WhatsApp demo passed 609 of 629 checks across 17 of 21 scenarios. A separate clean archive of f188d4c returned the same 20 failing assertions about reminder repetitions and proof wording. Preserve the current scheduler behavior when revisiting those fixtures. New tests cover stale history, signed dollars, metadata, per-business close fields, invoice math, impossible dates, and pending review in both channels. Synthetic model responses exercise validation, not real-world OCR accuracy.
