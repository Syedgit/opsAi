# Phase 2 functional audit · 15 December 2026

The local V2 workspace passed the synthetic checks below. No deployment, production writes or live WhatsApp deliveries were performed. The [original baseline](baseline.md) and [workspace screenshots](workspace-v2.md) are preserved.

## Fixes

- In `api/stores/ask.ts`, web OK, CANCEL and FIX now pass the authorized store to `lib/whatsappCommands.ts`. Both draft lookups in `lib/pendingActionService.ts` filter by that store. A missing inbound ID selects only one draft. The WhatsApp path retains multi-store batches. Web close and photo capture in `lib/understanding/chatClose.ts` and `chatPhoto.ts` no longer load sibling profiles. Synthetic tests cover overlapping inbound IDs and a newer draft in another location.
- In `lib/aiChatAsk.ts`, dated weekly rosters with a schedule label or abbreviated weekday reach schedule processing. Question starters and ordinary shift edits still reach chat. In `lib/understanding/plan.ts`, hours mismatches no longer append a second comparison in dollars.
- In `lib/ceoUsage.ts`, owner billing estimates now read the stored plan. A mixed Standard and Pro fixture checks two stores on each plan. No billing subscriptions were changed.
- In `scripts/local-app.ts`, the local server now registers the existing entry-edit API. GET returned 405 as expected for a POST handler. No edit was submitted.

## Verification

Tests ran in a temporary copy without the project environment file, using local dependencies. The initial Jest run had 56 failures across eight suites. Some failures reflected old test expectations or missing mocks. The replay harness now models private message delivery and checks staff recipients, absence of group posts and board escalations. Schedule group tests still reject pay information. The demo uses recorded readings and does not measure model accuracy.

| Check | Result |
|---|---|
| npm test -- --runInBand | 98 suites passed, 1,182 tests passed, one optional real inspection PDF test skipped |
| npm run e2e:demo | 21 scenarios passed, 629 checks passed |
| node scripts/workspace-smoke.cjs | Chrome passed at 1440, 900 and 390 px with mocked business APIs |
| Local HTTP | /login and /crew returned 200, signed-out /api/auth/me returned 401 |
| npm run build | Passed, including both TypeScript checks |
| npm run lint | Passed with 93 warnings and zero errors |
| git diff --check | Passed |

The browser checks covered chat during tool navigation, invoice follow-up, draft and photo retention, denied access, agent history separation and clearing conversation state on store switch. The [earlier synthetic owner login](workspace-v2.md) used the real handler with in-memory storage. These checks cannot establish whether a specific live account can sign in.

## Before rollout

1. Review deposit recipients. In `lib/tasks/tick.ts`, morning deposit reminders use deliverToStore, which prefers active staff. Case 20 documents that a staff member receives the dollar amount. Decide whether only managers and owners should receive it. Current delivery policy remains unchanged.
2. Verify sign-in with a designated test tenant and test same-owner store switching against a separate database. Check denied writes as well as successful draft confirmation. The isolated tests do not validate deployed database policies.
3. Use a sandbox WhatsApp number to check provider delivery, media, templates and real model routing. Exercise additional date formats and ambiguous schedule edits. Verify microphone permissions and photo extraction on physical phones.
