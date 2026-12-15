# Technical decisions

## 2026-12-15 · Preserve the current runtime during discovery

Use the checked-in TypeScript, static web client and Prisma interfaces as the baseline. A framework migration would affect routing, authentication, caching and deployment. No migration or database hosting change has been selected.

## 2026-12-15 · Keep test data separate

Exercise writes only against isolated synthetic storage. Label preview evidence by source. Keep secrets, raw logs, private captures and local fixture directories outside commits. Use the real session handler with an in-memory account when an existing signed-in test session is unavailable.

## Decisions still open

- Choose a reproducible lockfile and schema migration workflow after comparing local-only files with CI and deployed state.
- Agree on the authoritative financial calculation, time zone and reconciliation rules for each metric before combining stores.
- Confirm which runtime paths must remain supported and how to test route parity. Obtain explicit owner approval before dashboard implementation and separate approval for deployment.
