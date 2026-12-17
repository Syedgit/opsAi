# Technical decisions

## 2026-12-16 · Separate task schedules from completion

An unanswered WhatsApp alert does not schedule another alert. Keep proof validation, late status, scoring and scheduled occurrences independent. Retain the legacy interval field for existing clients and records without requiring a database migration. Remove it from the task editor and agent tools.

## 2026-12-15 · Keep WhatsApp task replies within one business

`TASKS` and task-number evidence use the active business linked to the sender's WhatsApp number. Never infer the destination from another location's owner account. If a location has no active WhatsApp contacts, keep tracking tasks there without routing reminders to another location. Use the existing notification switch and reminder counters. No cron frequency, schema or Meta template registration change.

## 2026-12-15 · Keep estimates apart from sales

Use the existing confirmed operational record store without a schema change. Reserve `web:service` for customer and work records and exclude it from shared feeds, usage estimates, generic edits and reports. A source document can create one estimate per location. For manual creation, actor and request ID distinguish a retry from a new estimate. Keep the quote ID through acceptance and completion; preserve actor/time events and prior terms on price or date changes. A job date is not a calendar booking, and an estimate is not evidence of revenue.

## 2026-12-15 · Preserve the current runtime during discovery

Use the checked-in TypeScript, static web client and Prisma interfaces as the baseline. A framework migration would affect routing, authentication, caching and deployment. No migration or database hosting change has been selected.

## 2026-12-15 · Keep test data separate

Exercise writes only against isolated synthetic storage. Label preview evidence by source. Keep secrets, raw logs, private captures and local fixture directories outside commits. Use the real session handler with an in-memory account when an existing signed-in test session is unavailable.

## Decisions still open

- Choose a reproducible lockfile and schema migration workflow after comparing local-only files with CI and deployed state.
- Agree on the authoritative financial calculation, time zone and reconciliation rules for each metric before combining stores.
- Confirm which runtime paths must remain supported and how to test route parity. Obtain explicit owner approval before dashboard implementation and separate approval for deployment.

## Web agent expertise

Use server-defined guidance for each agent while keeping one shared executor. Keep the selected web identity separate from the routing filter. Role and plan checks stay independent of the display name. This limits Phase 1 to specialization without new permissions, additional model calls, inter-agent messages or shared conversation history.

### 2026-12-15 · Chat shortcuts

Use deterministic client-side ranking to keep suggestions fast and avoid background AI requests. Specialty changes ordering only. Existing authorization, tool routing and WhatsApp handling remain independent of shortcut selection.

## 7-Eleven phases 1 and 2

Reuse existing templates and runs. Enable the recurring verification on owner or manager request. Use numbered container names and explicit replacements. Derive scheduled employees from the confirmed roster and preserve the existing team fallback when names cannot be resolved. Record actual completion separately.

### Inspection summary

Reuse existing scoring and keep report history separate from the estimate. Show up to three current priorities in Tasks and keep the full inspection page available. No new WhatsApp messages or automated actions.

### 7-Eleven phase 4

Rank recorded risks deterministically. Start an AI consultation only when the user submits the drafted question. Use standard identifiers and computed counts in prompts. Keep free-form task titles out of the prompt. Compare actual inspection visits and keep the estimate separate.

### Keep chat mounted during tool navigation

Reuse standalone editors to preserve their forms and API behavior. Only editor routes allow same-origin framing in vercel.json. Authentication, hosted billing and external connections use the current top-level tab. Leaving the workspace can discard an unsent draft.

### December 17 · Financial evidence and photo review
Use fresh tool results for currency claims because clients can supply conversation history. Keep prior turns for context and retain the existing retry and clarification path. Show extra checks inline in the existing draft instead of adding another confirmation step. The confidence score is a model signal, not a measured accuracy percentage.
