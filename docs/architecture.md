# Application architecture

The current owner entry point is public/crew.html with public/workspace.js and public/workspace.css. See [workspace v2](workspace-v2.md) for routing, session and panel behavior.

At c41865f the web client consists of static pages with inline JavaScript in public/, shared app-shell.js, app-shell.css and app-ui.css, and a manifest and service worker. No Next.js dependency or build exists. Prisma targets PostgreSQL. Supabase hosting is possible but provider configuration, deployed schema and row policies were not verified.

## Customer tools in Chat

`lib/businessProfile.ts` maps a validated business type to customer-only or project tools. `/api/stores` supplies the role-filtered mode. The Crew drawer (`public/customer-work.js`) calls `GET/POST /api/stores/work?storeId=…` through the local and Vercel routes. `lib/customerWork.ts` checks membership, owner/manager role, active user and location, account access and category at read time and inside the write transaction. A request can target only one location.

The service uses confirmed `UNKNOWN` actions with a reserved sender, not financial action types. Customer and project data are tagged `service_customer` and `service_work`. The API derives totals from integer cents, returns only the current version, and checks the previous payload on updates. The work list reads the location's records and considers the latest 30 confirmed Inbox quote/job documents as possible sources. Typed quote commands open locally without submitting a chat turn. Existing photo intake and WhatsApp confirmation remain separate.

## Runtime map

| Entry | Responsibility |
|---|---|
| vercel.json and api/ | Page and API rewrites, serverless handlers and scheduled jobs |
| scripts/local-app.ts | Express adapter on port 3000 using real handlers and database configuration. Can run task ticks. Restart after API edits. |
| scripts/ui-preview.ts | Separate sample server on 3100 with a preview cookie, partial APIs and in-memory state |
| src/index.ts, src/routes, src/queues, src/jobs | Separate Express and BullMQ/Redis path launched by npm run dev. Do not assume parity with the owner server. |
| optional-api/ | Separate admin, test and provisioning handlers outside the primary API tree |
| scripts/, samples/, .github/workflows/ | SQL increments, utilities, replay runner, fixtures and CI |

## Request paths

- Login and registration use api/auth/index.ts, google.ts, lib/authCookie.ts, apiAuth.ts and whatsappLogin.ts. Onboarding links accounts and stores through api/onboarding/index.ts. lib/storeAccess.ts resolves membership. Route-specific role checks still matter.
- api/stores/index.ts serves store selection and dashboard information. data.ts reads confirmed records and handles schedule operations. summary.ts and today.ts supply aggregates and daily priorities. entry.ts handles record changes. tasks.ts covers recurring work. ask.ts handles chat. See [AI flow](agents.md).
- api/webhook/ handles WhatsApp, Slack and Stripe. api/connectors/gmail.ts connects mail. api/cron/ contains tasks, digest and Gmail workers. lib/notify/, lib/gmail/, lib/billing/ and lib/googleSheets*.ts implement integrations. api/admin/usage.ts and api/setup/readiness.ts support operations.

### Scheduled WhatsApp briefs

`repeatEveryMinutes` defines explicit scheduled times within a day. Once `alertedAt` is set, missing evidence never schedules another routine notice. The older `remindEveryMinutes` is accepted for compatibility but ignored by the scheduler. A 7-Eleven expiry warning has a separate clock and uses `lastReminderAt` to avoid repeating it.

`lib/tasks/tick.ts` groups eligible runs within a store by resolved recipients, preserving due-shift and handoff routing. `messages.ts` renders a two-item preview and `adminSummary.ts` renders counts. The existing Meta `task_due` template still takes three parameters outside the messaging window. A successful brief advances every included run, including those represented by the remaining count. Muted stores advance without sending. The existing tick delivery helpers now use active local directory contacts only, including for deposit nudges and hours digests. Gmail delivery is separate.

## Storage contract

[Prisma schema](../prisma/schema.prisma) defines 13 models. User and StoreConfig join through UserStore with a unique user/store pair and a role. UserDirectory maps phone identities. StoreWhatsAppGroup and WhatsAppGroupProvision track routing and provisioning. GmailConnection is unique by store. VendorContacts holds store vendor details.

MessageLog has a unique message ID and optional store while routing. PendingActions carries a unique action ID, phone, store, classification, JSON payload, confidence, status, inbound ID and expiration. Confirmed rows also supply business records. Sales and invoices therefore depend on payload interpretation and status filters. Check lib/understanding/ and lib/entryReview.ts before changing fields. Reconcile Sheets outputs separately.

TaskTemplate defines recurring work. TaskRun is unique by template and due time and indexed by store/day and store/status. InspectionReport is unique by store, date and score. Some store IDs are scalar fields without Prisma relations. Application scoping remains essential. Compare scripts/create-initial-schema.sql and scripts/add-*.sql with a disposable schema before any migration. No tracked Prisma migration directory was found.

[Phase 3](phase-3.md) uses the existing dashboard and summary GET handlers. The workspace renders the daily counts and weekly figures locally without background AI requests.

The [insight selector](insights.md) in public/workspace.js reads the authorized task board, recent invoices and a custom report when needed. public/crew.html controls its lifetime. Selection runs locally without a model call.

### Suggested questions

The web client ranks a fixed set of read-only questions in public/workspace.js using the selected store, task board and matching dashboard snapshot. Crew requests activeOnly=1 to exclude expired pending actions from the count. Other dashboard callers retain their existing count. Clicking a suggestion uses the existing agent chat flow.

## 7-Eleven operations

The Tasks API gates inventory and nightly actions on a validated seven_eleven setup and editor access. lib/tasks/sevenShift.ts resolves confirmed hours and active store staff, including overnight handoffs. lib/tasks/tick.ts groups due runs by recipient set and claims critical escalations with a conditional update. The app and WhatsApp share productLabels.ts. An explicit WhatsApp label caption invokes the photo reader with the AI budget check. Existing numbered proof routes use evidence.ts.

## Inspection readiness

The optional summary=1 response on the inspection view uses the existing predictInspection results. It checks store membership, edit rights, business type and inspection preferences. The workspace checks the returned store ID and cancels requests when leaving Tasks. A failed summary request leaves labels and tasks usable.

### Proactive 7Clean brief

The inspection summary groups missed, failed, corrected or overdue runs by active standard and local date. The prior report query is scoped to the authorized store and ends before the latest visit’s calendar month. The client checks the store and day before publishing a proactive alert. Inspection details refresh separately on opening Tasks. No scheduler or WhatsApp changes.

The crew workspace renders Settings through the existing tool panel. It uses the current store and editor permissions already loaded for the workspace, without a new API. The original dashboard settings route remains available for direct links.

### Workspace editors

The crew page owns the agent, conversation, draft and active business. public/workspace.js opens an allowlisted same-origin page inside the tool panel. public/app-shell.js routes nested navigation through the parent and hides duplicate navigation with public/workspace-editor.css. Store-scoped editors validate the selected business against the accessible list. API authorization remains mandatory.

### Optional WhatsApp connection

Email onboarding creates an owner membership without requiring a directory entry. Only an active account with a matching verified WhatsApp provider ID can reuse a signup number directly. The existing directory and multi-location fallback remain in place.

The onboarding completion screen and Crew Settings share public/whatsapp-connect.js. The authenticated POST /api/onboarding/whatsapp accepts status, start and finish. lib/whatsappConnect.ts issues a five-minute HMAC challenge bound to a random nonce, the account, business and normalized phone. It requires OPS_WHATSAPP_DISPLAY_NUMBER, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_APP_SECRET. Keep the display number and receiving Cloud API line aligned. The QR encoder runs in the browser using the MIT QR implementation bundled from qrcode-terminal 0.12.0. No external QR service is involved.

The Vercel and Express webhook handlers intercept private connection messages after signature verification and before normal chat processing. A deduplicated WA_CONNECT receipt stores the sender and a digest in MessageLog. The original signed-in page finishes the link in a serializable transaction, rechecking access and preserving existing owner/manager pairings. Closing the panel stops polling. A message alone cannot create a membership. No new schema, employee invitation or account transfer mechanism was introduced.

The Crew WhatsApp shortcut opens a native panel. Its shared connection card queries owner status on mount, including when collapsed in Settings and onboarding. Managers can reach the directory and group controls without invoking the owner endpoint. The panel reads the existing store-scoped whatsapp-group-provision endpoint. Copy requires a matching active group, LINKED provision and a WhatsApp invitation URL. Automatic provisioning configuration is not evidence of Meta approval. Group creation remains an explicit action in the existing dashboard.

The Crew page loads public/chat-capture.js. Camera frames, image clipboard blobs and file selections share fileToPhoto and the agent draft in public/crew.html. Vercel grants same-origin camera eligibility only on Crew. Browser permission is still required. No separate OCR endpoint or storage path was added.

Both web chat and WhatsApp use the shared understanding planner for financial photos. It reuses the existing 0.75 low-confidence threshold, adds review fields to pending payloads and shows them before confirmation. Existing price and quantity checks can flag an invoice total even at high confidence. Invalid invoice dates are cleared and flagged, and impossible sticker expiry dates cannot produce a label sentence. These checks require no extra model call or schema migration.
