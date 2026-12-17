# 7-Eleven labels and shift checks

Owners and managers open **Chat → Tasks → Product labels**. The view shows the store’s active containers, including past dates. Choose **Add labels** and enter one per line. The same text works on WhatsApp.

```text
Creamer 1 expires 2027-01-15 9:30 AM
Creamer 2 expires 2027-01-17
```

Give each container a distinct name. Include a year and use AM or PM. On WhatsApp send one sticker photo at a time with the caption **label**. If several containers have the same printed name, use numbered text entries. Ask **show labels** to review the dates. If the product has been replaced, use **replace label Creamer 1 expires 2027-01-20**. Never extend an existing product’s shelf life by changing its sticker.

## Daily use

- Enable the nightly check once per store. It runs at the configured night shift midpoint, normally 2 AM with the default 10 PM–6 AM shift. A standalone alert shows counts; send **show labels** for the list. Physically check all stations even if the list is empty. Reply **3 done** or **3 problem missing label** using the actual task number. This is a staff attestation.
- Expiry tasks are separate. The first reminder is scheduled for 9 PM store time the preceding evening. A late entry uses the existing catch-up path. An open timed label can receive a further warning in the hour before expiry. Delivery depends on cron and WhatsApp availability. The schedule cannot guarantee a notification before a short hold ends.
- Reply to the expiry task with its number and a new product’s later date, or send a clear replacement photo captioned with that task number. Reply **3 removed** when pulled without replacement. A plain done does not renew a label. Renewals from task evidence store the date only. Use a complete replacement entry to record a new clock time.
- Match confirmed schedule names to unique active WhatsApp staff names in this store. Each scheduled alert targets the shift covering the due time. A timed expiry warning uses the current shift. Missing proof does not trigger routine follow-ups. Missing or ambiguous matches use the existing team delivery fallback. The Tasks panel shows names computed from the current published schedule and the actual responder when identified. Schedule edits may change the displayed assignment.
- Critical tasks and label checks notify managers after the task’s configured escalation interval when alerts are enabled. New label tasks and the nightly check default to 60 minutes. Existing tasks retain their intervals.

## Limits

Labels share the store's 100 active reminder limit. The manual batch accepts 1,500 characters. Review save receipts, especially for invalid entries or capacity limits. Inventory is refreshed when Tasks opens. Checks use existing task runs, with no new database migration. Nightly checks carry no additional inspection points. No change to official scoring or incentive calculations.

Synthetic screenshots are available for [desktop](screenshots/seven/mira-tasks-1440.png) and [phone](screenshots/seven/mira-tasks-390.png).

## Inspection readiness

Open **Chat → Tasks** for a 7-Eleven store with inspections enabled. The estimate covers tracked standards with a result. Pending and untracked standards appear separately. An automatic failure risk can appear even when the percentage is high. **Review priorities** shows up to three current failures, with automatic failure risks and critical standards first. A repeat indicates problems on multiple days or a current failure also found at the last imported visit.

The last inspection line uses the imported report. Points lost appear only when both totals are available. **Full inspection** opens the existing store inspection page. Reopen Tasks to refresh the estimate.

See the synthetic [desktop](screenshots/readiness/inspection-1440.png) and [mobile](screenshots/readiness/inspection-390.png) examples.

## Proactive inspection brief

The lead agent’s welcome card shows the current 7Clean estimate and counts for issues and pending checks when available. Open that line for Tasks. The existing alert above the composer highlights one priority. Automatic failure risks and critical issues take precedence. For other issues, overdue bills and bills due today still come first.

**Ask AI** prepares a question about the selected standard. Review it before sending. The briefing uses the existing inspection results without an automatic model call, background messages or changes to assignments. It refreshes when the workspace loads. Reopen Tasks for a fresh inspection summary.

A repeat can come from the last inspection or multiple days of problems. The day count uses the last 14 store-local dates, including today. Several missed checks on the same day count once per standard. Corrected problems remain part of this history. An issue must still be failing to become a priority.

When there are reports in two different months, the trend compares the latest actual visit in each of the two most recent reported months. It labels the months even if there is a gap. The result is the difference in percentage points. There is no projection of official results or incentives.

Synthetic previews show the [daily brief](screenshots/proactive/proactive-390.png) and [action plan prompt](screenshots/proactive/plan-1440.png).
