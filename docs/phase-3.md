# Phase 3 · Owner briefing and reports

The first release runs locally in [chat](http://localhost:3000/crew). On an empty lead thread, the selected business gets a daily summary with pending and flagged counts. Those buttons send review questions through chat. They do not confirm drafts. The dashboard counts pending rows across the business, so an individual chat may have fewer actionable drafts. Returning conversations retain the compact review shortcuts. The agent list shows local thread reply counts and work in progress.

Reports uses the weekly summary endpoint. Choose sales, expenses or deposits and select a day to inspect its value. Zero sales without a close displays as an absent close. The chart uses magnitude for bar height and highlights negative amounts in orange. Invoice and expense suggestions prepare editable questions and preserve existing drafts. No background notification job, new data store, approval workflow or WhatsApp change was introduced.

## Browser evidence

Chrome with synthetic business API responses passed at all three widths. The smoke script covers chart selection, missing data, wrong-store rejection, retry, denied invoices, payment prompts, draft retention, store changes and a pending review question. Syntax checks and git diff whitespace checks passed. The server suite and WhatsApp replay results in Phase 2 predate this UI change. Live model accuracy, account sign-in and delivery were not evaluated here.

| Width | Briefing | Report | Invoice |
|---|---|---|---|
| 1440 | [Desktop](screenshots/phase-3/chat-1440.png) | [Chart](screenshots/phase-3/report-1440.png) | [Detail](screenshots/phase-3/invoice-1440.png) |
| 900 | [Tablet](screenshots/phase-3/chat-900.png) | [Chart](screenshots/phase-3/report-900.png) | [Detail](screenshots/phase-3/invoice-900.png) |
| 390 | [Phone](screenshots/phase-3/chat-390.png) | [Chart](screenshots/phase-3/report-390.png) | [Detail](screenshots/phase-3/invoice-390.png) |
