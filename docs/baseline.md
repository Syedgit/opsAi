# OpsAI discovery report · 15 December 2026

**The owner experience already spans records, chat, tasks and reporting. The first priority is confidence in which store and which amounts an action affects.** Compilation succeeds, but current test failures prevent a clean regression baseline. Dashboard implementation awaits approval.

## Scope and preservation

Inspected the 416-file tracked inventory at c41865f, working-tree status, entry points, route and schema definitions, representative implementation paths, tests, CI, fixtures and UI. This was repository-wide discovery, not a line-by-line audit. Private documents, local customer inputs, credentials, installed dependencies and generated assets were excluded from content review. Initially there were no staged or unstaged tracked changes. The untracked .cursor/rules/browser-pass.mdc was preserved. Local ignored files include a dependency lock, Prisma migration files and private sample cases. No staging, application edits, migration, deployment, live message or production financial write was performed.

[Architecture and schema](architecture.md) · [AI workflow](agents.md) · [Requirements and capability gaps](requirements.md) · [Documentation index](status.md)

The active port 3000 process runs scripts/local-app.ts. GET / returned 200, signed-out /api/stores returned 401, and /dashboard redirected to login with a return path. Static pages and Vercel TypeScript APIs coexist with a separate Express worker application. The source does not establish a Next.js runtime. Prisma uses PostgreSQL. Supabase hosting and actual database permissions remain unverified.

## Findings in priority order

| Priority | Evidence and consequence | Recommended verification |
|---|---|---|
| High | api/stores/ask.ts:144–148 derives a web identity from the user alone for single confirmation. lib/whatsappCommands.ts:136 and lib/pendingActionService.ts:44–72 select the latest pending batch by identity without the active store. Bulk confirmation receives a store ID. A newer draft from another location could be selected. No wrong-store write was attempted or observed. | With two disposable stores and one owner, interleave drafts and switch stores before confirm, correct and cancel. Recheck membership and bind the action to store and draft at execution. |
| High | [Sales preview](screenshots/sales-1440.png) shows six dated rows with dashes in money columns. scripts/ui-preview.ts:97–139 supplies nonzero closes. [Invoices](screenshots/invoices-1440.png) and [expenses](screenshots/expenses-1440.png) show amounts. The discrepancy is established in preview only. | Trace the close payload through api/stores/data.ts and public/dashboard.html with identical fixtures. Assert cash, card, fuel and deposit independently. |
| High | lib/__tests__/dashboardSafety.test.ts fails schedule, competitor price and task escaping checks. Static assertions alone cannot distinguish stale expectations from unsafe rendering. | Review changed templates and test inert special characters in synthetic names and labels. |
| High | scripts/e2e/world.ts replaces messaging without releaseHeldMessages. lib/processWhatsAppMessage.ts:116 calls it for direct messages. The strict transcript contains 63 matching error lines. | Align the replay adapter with lib/whatsappMessaging.ts, then rerun all 21 cases before classifying remaining business failures. |
| Medium | public/dashboard.html:3096 calls /api/stores/entry. vercel.json routes it to api/stores/entry.ts. scripts/local-app.ts omits it and local GET returned 404. No edit was submitted. | Add route parity checks for entry, Google auth, readiness and other deployment-only handlers. Verify edits on disposable data. |
| Medium | api/stores/data.ts:190 defaults missing scope to S001 before a required-ID check. Membership is still checked for real requests. Lines 297–345 cap different reads at 100, 200 or 300 rows. | Reject ambiguous scope and test reporting periods exceeding each cap. Verify aggregates independently of displayed rows. |
| Medium | .github/workflows/ci.yml uses npm ci and npm caching, while .gitignore excludes package-lock.json. The lock exists locally only. Local Prisma migrations are also ignored. | Verify a clean checkout and reconcile schema history before choosing files to track. No fresh dependency installation or remote CI run was performed. |

## Browser evidence

Playwright used isolated Chrome with service workers disabled. Desktop captures are 1440×940 and mobile captures 390×844. No document-level horizontal overflow was measured at these sizes. Internal tables can still clip. Screenshots show the original pages.

**Running localhost.** [Desktop landing](screenshots/landing-1440.png) · [Mobile landing](screenshots/landing-390.png) · [Pricing](screenshots/pricing-1440.png) · [Login](screenshots/login-1440.png)

The headline, trial action and explicitly labeled sample figures were legible on both landing widths. Mobile stacks the example metrics, pushing the chart below the first screen. Pricing displays three plans. Branding changes from OpsAI on the landing page to Operation Intelligence on pricing and opsAi on login. The WhatsApp-first sign-in offers email for existing accounts. No signup, trial or WhatsApp exchange was initiated.

![Landing page](screenshots/landing-1440.png)

**Authenticated synthetic owner.** The in-app session was signed out and existing Chrome session inspection timed out twice. A temporary loopback harness ran the original login form and api/auth/index.ts with an in-memory Prisma user, ephemeral session secret and preview business responses. The WhatsApp configuration endpoint was unavailable there, so the email fallback appeared. The initial attempt waited for a hidden toggle. Retrying through the displayed email form verified /api/auth/me 401 before login, /api/auth/login 200 and /api/auth/me 200 with OWNER afterward. The browser reached the dashboard and rendered a vendor row. This validates the cookie flow with mocked persistence. It does not verify a real account, live store access or production data.

![Authenticated owner with preview invoices](screenshots/owner-1440.png)

**Repository preview.** The remaining screens used scripts/ui-preview.ts with its own sample session. Fixtures mix demo figures with an example derived from an owner message according to the script. No financial writes were exercised.

| Screen | Observation |
|---|---|
| [Sales desktop](screenshots/sales-1440.png) · [Sales mobile](screenshots/sales-390.png) | Desktop money cells show dashes. On mobile the install sheet covers lower rows and right-side headers extend beyond the visible panel. Check horizontal scrolling and dismissal on a physical phone. |
| [Invoices](screenshots/invoices-1440.png) · [Expenses](screenshots/expenses-1440.png) | Three invoice rows distinguish paid, partial and remaining amounts. Four expenses show item, amount and source. Long supplier names wrap. |
| [Reports](screenshots/summary-1440.png) · [Billing](screenshots/billing-1440.png) | Preview returned 404 for summary and billing. Reports offered Retry. Billing showed an error while usage stayed on Loading. Both handlers exist on the real local adapter. |
| [Tasks desktop](screenshots/tasks-1440.png) · [Tasks mobile](screenshots/tasks-390.png) | Setup cards expose people, reminders, shifts, vendors and agent configuration. Mobile truncates the business selector and still says finances stay on the left despite bottom navigation. |
| [Assistant](screenshots/crew-1440.png) | Empty state links to Agent setup. No enabled agent or live answer was verified. Preview also returned 404 for WhatsApp group provisioning. |

The overview, cross-location reconciliation, alert acknowledgement, assistant evidence, schedule delivery and channel parity need scenario tests. Existing modules are described in [owner requirements](requirements.md). No conclusion about live integration health follows from preview failures.

## Engineering checks

Used the tracked snapshot in a temporary directory with existing node_modules, no copied .env and Node 24.22.3 within package engines. The shell default was 18.20.8, below the required 20.19.0. Checks used the installed Prisma client. Build output and replay transcripts stayed outside the workspace.

| Command | Result |
|---|---|
| npm run type-check | Passed both compiler projects |
| npm run build | Passed prebuild and tsc emit |
| npm run lint and npm run lint:strict | Both failed with 4 errors and 93 warnings each |
| npm run format:check | Failed on 39 files |
| npm test | Parallel run interrupted due to excessive load. Its workers were stopped. |
| npm test -- --runInBand | 90 suites passed, 8 failed. 1,120 tests passed, 57 failed, 1 skipped. 317.71 seconds. |
| npm run e2e:demo | Strict replay failed. 1 of 21 cases passed, 197 of 495 checks passed. No live model evaluation. |
| npm run e2e | Exit 2 in the tracked snapshot. Local ignored samples/cases was intentionally excluded because it contains real inputs. |

Lint errors are unnecessary escapes in lib/agents/crew.ts:50 and lib/agents/tools/loaders.ts:894, plus prefer-const in lib/tasks/storeSetup.ts:407 and lib/tasks/tick.ts:240. No autofix ran.

Failed suites under lib/__tests__/ cover authEndpoints (signup session), ceoUsage (billing and trial assumptions), dashboardSafety (templates), googleSheetsSummary (StoreReport fixture type mismatch), scheduleDelivery (recipient and success expectations), taskEndpoints (including missing mocked findUnique at api/stores/tasks.ts:293) and whatsappCommands.rules (wrap-up wording). lib/understanding/__tests__/plan.test.ts also failed a vendor payment assertion. Compiler projects exclude test files, explaining how a fixture compilation failure can coexist with a passing build. These failures require triage before changing assertions.

## Next decision

Start with store isolation and financial display regression tests, then restore reproducible CI and verify the same owner journey against a disposable database. Follow the [roadmap](roadmap.md) for approval gates. No redesign or deployment is authorized by this report.
