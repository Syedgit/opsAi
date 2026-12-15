# Proposed roadmap

1. **Trust and isolation.** Reproduce draft selection with two synthetic stores, verify every write at confirmation, investigate rendering safety tests and reconcile sales fields. Exit when wrong-store operations are denied and source amounts match displayed values.
2. **Reliable checks.** Resolve lockfile and migration provenance, replay adapter drift, Jest failures, lint and local route differences. Require a fresh checkout to pass CI and the same synthetic owner journey locally.
3. **Owner review.** Validate priorities, date definitions, alerts and cross-location permissions against [requirements](requirements.md). Present a proposed scope for approval. Stop before implementation.
4. **Only after approval.** Deliver a read-only overview first, then evidence-linked assistant answers, financial workflows, task and shift actions, and scoped portfolio reporting. Require channel parity and regression evidence for each increment. Deployment needs separate approval.
