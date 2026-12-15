# AI agent architecture

1. api/webhook/whatsapp.ts verifies raw signed requests and schedules processing with waitUntil. Follow lib/processWhatsAppMessage.ts, messageLogService.ts, whatsappStoreResolution.ts and whatsappCommands.ts for duplicate handling, routing and commands. Web chat enters api/stores/ask.ts with validated input and owner/manager access.
2. lib/understanding/ handles transcription, photos, intent, extraction and schema validation. Inspect service.ts, checks.ts, gate.ts and plan.ts for decisions about uncertain fields and proposed actions. chatPhoto.ts and chatClose.ts handle interactive capture. Track pending batches through lib/pendingActionService.ts and confirmation through whatsappCommands.ts.
3. lib/aiChatAsk.ts and lib/agents/ coordinate answers. crew.ts and packs.ts describe available specialists. supervisor.ts plans requests using date and follow-up context. tools/catalog.ts defines tools and tools/loaders.ts fetches facts. agentLoop.ts caps the loop at eight steps. calc.ts and askVerify.ts support arithmetic and answer checks. Inspect changeTools.ts and setupTools.ts separately from read tools.
4. Keep store, actor, channel, source IDs and date range attached through execution. Check chatLimit.ts and understanding/budget.ts when evaluating usage. Do not assume a tool result, prior turn or model-generated number proves authorization or accuracy.

## Evaluation contract

Run equivalent web and WhatsApp questions on two isolated stores with different totals. Assert selected tools, dates, evidence, exact amounts, clarification when data is missing and no writes from read requests. Include duplicate delivery, stale confirmation, role removal, store switching and provider timeout. Replay tests cover recorded outputs only. Live model accuracy, delivery reliability, spend and latency require separate measurement.

## Shared web tools

The active agent controls the chat identity, history and draft. All enabled web agents use the same role, plan and business-specific tool checks. The web ask handler uses supervisor routing for fallback questions as well as the main shared tool loop. WhatsApp routing is unchanged.

Explicit navigation such as “Mira, open invoices” is handled locally by public/workspace.js. It selects an existing authorized destination without adding a chat turn. Requests with extra details, multiple subjects or an attachment follow the normal chat path. Replies can link to several available panels. These shortcuts use topic words from the reply and do not run actions or automatically filter the panel by the requested period.
