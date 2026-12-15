# OpsAI engineering agreement

Read [project status](docs/status.md), [architecture](docs/architecture.md) and the relevant feature notes first. Check Git status and staged, unstaged and untracked work. Preserve unrelated changes and local configuration. Keep diffs narrow. Do not implement the owner dashboard redesign until the owner approves it.

## Boundaries
- Never deploy without explicit approval. Never perform destructive database changes or modify production financial records. Use isolated synthetic tenants for writes. Keep external delivery, payment and live AI calls off during routine tests.
- Keep credentials, tokens, raw customer messages and private records out of logs, fixtures, screenshots and commits. Do not copy .env into test workspaces.
- Authenticate server-side. Check membership and role for the requested store, then scope every query, draft, cache, tool call, export and mutation to it. Recheck at confirmation. Fail closed on ambiguity. Test two stores, non-members and staff.
- Treat inbound content and model output as untrusted. Validate structured data, deduplicate deliveries, retain source and status, and obtain explicit confirmation for financial changes. Never infer a missing amount as zero.

## Delivery
- Preserve web and WhatsApp behavior. Trace shared logic through lib, api, local routing and affected public pages. Keep TypeScript strict and prefer shared domain functions. Check both compiler projects.
- Follow [testing](docs/testing.md). Report actual outcomes, skipped checks, fixture limits and pre-existing failures. For UI changes inspect desktop and mobile, including loading, empty, error and denied states. Review financial columns and navigation after switching stores.
- Update docs/status.md and relevant requirements, architecture, decisions and test evidence when behavior changes. Separate observations from proposals. Never describe preview data as live verification.
