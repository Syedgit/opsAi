# OpsAI project status · 2026-12-16

WhatsApp task alerts now follow scheduled occurrences only. Missing proof leaves work open without routine repeat messages. Explicitly scheduled repeats, timed product expiry warnings and critical manager escalations remain separate. Each business needs its own active WhatsApp contacts under People. See [test evidence](testing.md#whatsapp-task-briefs).

[Chat workspace v2](workspace-v2.md) is implemented locally following owner approval. The [original baseline](baseline.md) records pre-existing failures. No deployment. The next safety priority remains a synthetic two-store confirmation test.

Customer tools are implemented locally in Crew. Construction, handyman and Other businesses get customers, quotes and jobs; barber shops get customers only. [Test evidence](testing.md#customer-workspace) covers synthetic role, location and workflow checks. Live database persistence and signed-in S002 verification remain outstanding.

| Product | Engineering | Planning |
|---|---|---|
| [Vision](vision.md) | [Architecture](architecture.md) | [Roadmap](roadmap.md) |
| [Requirements](requirements.md) | [AI agents](agents.md) | [Decisions](decisions.md) |
| [Design system](design-system.md) | [Testing](testing.md) | [Engineering agreement](../AGENTS.md) |

[Owner interface plan](owner-ui-plan.md) covers the proposed design review, data constraints and implementation sequence.

[Phase 2 functional audit](phase-2.md) covers store isolation, roster handling, browser checks and outstanding delivery questions.

[Phase 3](phase-3.md) adds a local daily briefing, weekly chart and editable follow-up questions. No deployment.

[Proactive insights](insights.md) are available locally in lead chat. No deployment or WhatsApp delivery change.

Shared agent navigation is available on local dev. See Mira with the Tasks panel on [phone](screenshots/agent-tools/mira-tasks-390.png), [tablet](screenshots/agent-tools/mira-tasks-900.png) and [desktop](screenshots/agent-tools/mira-tasks-1440.png). These screenshots use synthetic records.

Local dev now includes [app shortcuts and themes](design-system.md). Legacy sales, invoices, expenses and daily reports display labeled rows on phones. Desktop tables retain their layout. No changes to message delivery, billing or financial calculations.

[Phase 1 web expertise](agents.md) adds specialist guidance to the shared chat engine on local dev. It preserves existing tool access and keeps WhatsApp on its original prompt.

## Dynamic chat shortcuts

Implemented locally on dev. See the synthetic [phone](screenshots/dynamic/chat-390.png) and [desktop](screenshots/dynamic/chat-1440.png) views. Task and label suggestions use the board loaded when chat opens. Reload to pick up later board changes. Draft and review counts refresh after chat responses.

## 7-Eleven phases 1 and 2

[Label inventory and shift checks](seven-eleven.md) are implemented locally. Nightly verification is opt-in. Automatic delivery is disabled on the local server. No migration or deployment.

## 7-Eleven phase 3

[Inspection readiness](seven-eleven.md#inspection-readiness) is available locally in Tasks for owners and managers. No deployment or database changes.

## 7-Eleven phase 4

[Proactive inspection brief](seven-eleven.md#proactive-inspection-brief) implemented locally for participating 7-Eleven owners and managers. No deployment or additional WhatsApp delivery.

## Settings navigation

The owner and manager workspace now opens Settings alongside chat. Detailed editors and the original dashboard now open inside the same workspace. See the business editor on [desktop](screenshots/workspace/business-editor-1440.png) and [phone](screenshots/workspace/business-editor-390.png). See [desktop](screenshots/settings/settings-1440.png) and [mobile](screenshots/settings/settings-390.png) with synthetic data.

The [desktop login](screenshots/login/ops-login-1440.png) and [mobile login](screenshots/login/ops-login-390.png) use the existing authentication endpoints. Isolated Chrome checks at 320, 390, 900 and 1440 pixels covered WhatsApp instructions, email errors and WhatsApp unavailability with mocked responses and a synthetic phone number. Live delivery and session creation were not tested.

[Desktop signup](screenshots/signup/ops-signup-1440.png) and [mobile signup](screenshots/signup/ops-signup-390.png) share the login stylesheet and illustration. Chrome checks at 320, 390, 900 and 1440 pixels covered password mismatch, server rejection, email and WhatsApp payloads, onboarding and existing-session redirects. All API responses were mocked. No accounts were created.

Login and signup now share animated integration artwork. Both forms passed mocked Chrome checks at 320, 390, 900 and 1440 px. Reduced motion disabled the icon and SVG animations. This visual change keeps the existing sign-in methods and WhatsApp linking behavior.

### Optional WhatsApp connection

Owners can now finish onboarding without WhatsApp and link from the completion screen or Crew Settings. [Desktop](screenshots/whatsapp/connect-1440.png) and [phone](screenshots/whatsapp/connect-390.png) use synthetic fixtures. Existing numbers stay registered. One phone still has one home business. Actual Meta delivery and production persistence remain untested. Local testing with a real phone requires a signed Meta webhook routed to the same backend and database as the browser.

The [WhatsApp tool](screenshots/whatsapp/status-1440.png) now opens in the workspace with an expanded owner connection card, a separate team directory link and a business group section. [Phone preview](screenshots/whatsapp/status-390.png). Both screenshots use synthetic data. Group provisioning remains controlled by existing configuration. No live approval or invitation was tested.

WhatsApp owner status now checks the selected membership role in application code to support legacy varchar columns (Postgres 42883). Seven connection tests and both TypeScript projects passed. A read-only status lookup succeeded. No live linking or message delivery was tested.

Owner WhatsApp setup now checks server readiness before requesting a phone number. Local linking requires the real Meta app secret, channel ID and display number. Configuration alone does not verify webhook delivery.

Scheduled Gmail scans use a 15-minute interval offset from task runs. Each business claims its scan window before delivery and routes private and group hits separately. Failed deliveries after a claim are not retried automatically. Production activation requires CRON_SECRET and a successful deployment.

### December 17 · Chat capture
Local changes add [camera, paste and browse](screenshots/capture/photo-options-390.png) and an [invoice example](screenshots/capture/invoice-hero-1440.png) on the landing page. Real phone hardware and live extraction accuracy remain unverified.

### December 17 · Agent and OCR checks
Local changes require fresh evidence for checked currency amounts, remove answer excerpts from rejection logs and flag uncertain financial photos before approval. Invalid invoice dates are cleared for review and impossible sticker dates are rejected. No deployment, production writes or live OCR evaluation.
