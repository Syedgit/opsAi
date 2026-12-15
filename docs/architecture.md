# Application architecture

The current owner entry point is public/crew.html with public/workspace.js and public/workspace.css. See [workspace v2](workspace-v2.md) for routing, session and panel behavior.

At c41865f the web client consists of static pages with inline JavaScript in public/, shared app-shell.js, app-shell.css and app-ui.css, and a manifest and service worker. No Next.js dependency or build exists. Prisma targets PostgreSQL. Supabase hosting is possible but provider configuration, deployed schema and row policies were not verified.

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

## Storage contract

[Prisma schema](../prisma/schema.prisma) defines 13 models. User and StoreConfig join through UserStore with a unique user/store pair and a role. UserDirectory maps phone identities. StoreWhatsAppGroup and WhatsAppGroupProvision track routing and provisioning. GmailConnection is unique by store. VendorContacts holds store vendor details.

MessageLog has a unique message ID and optional store while routing. PendingActions carries a unique action ID, phone, store, classification, JSON payload, confidence, status, inbound ID and expiration. Confirmed rows also supply business records. Sales and invoices therefore depend on payload interpretation and status filters. Check lib/understanding/ and lib/entryReview.ts before changing fields. Reconcile Sheets outputs separately.

TaskTemplate defines recurring work. TaskRun is unique by template and due time and indexed by store/day and store/status. InspectionReport is unique by store, date and score. Some store IDs are scalar fields without Prisma relations. Application scoping remains essential. Compare scripts/create-initial-schema.sql and scripts/add-*.sql with a disposable schema before any migration. No tracked Prisma migration directory was found.

[Phase 3](phase-3.md) uses the existing dashboard and summary GET handlers. The workspace renders the daily counts and weekly figures locally without background AI requests.

The [insight selector](insights.md) in public/workspace.js reads the authorized task board, recent invoices and a custom report when needed. public/crew.html controls its lifetime. Selection runs locally without a model call.
