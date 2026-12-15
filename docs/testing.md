# Testing strategy

With Playwright resolvable in Node, Chrome installed and the local app on port 3000, run `node scripts/workspace-smoke.cjs` from the repository root. Set SHOTS to an output directory for synthetic screenshots. This test intercepts all API requests. See [v2 evidence](workspace-v2.md).

Use Node 20.19.0 per .nvmrc or a supported version in package.json. Confirm the expected dependency lock and generated Prisma client before comparing results. Never point tests at live records. Use a temporary checkout without .env and with disposable output paths.

| Command | Scope |
|---|---|
| npm run type-check | Both TypeScript projects, excluding tests |
| npm run build | Prebuild checks then src and lib emit to dist |
| npm run lint and npm run lint:strict | ESLint over src, api and lib. Strict mode permits no warnings. |
| npm run format:check | Prettier check of src and api |
| npm test -- --runInBand | Jest with ts-jest, serial to limit memory pressure |
| npm run e2e:demo | Strict replay of tracked cases through scripts/e2e/world.ts |
| npm run e2e | Expects local samples/cases. Review provenance before use. Never enable live mode by default. |

For browser smoke tests use npm run preview for sample data. Open /dashboard, select a business and check sales, invoices, expenses, reports, tasks, crew and billing. Capture at 1440×940 and 390×844. Distinguish missing preview endpoints from application errors. For the real adapter use scripts/local-app.ts only with verified environment isolation. Never send real messages, save financial examples or activate scheduler ticks during discovery.

Add automated coverage for signed-out redirect, cookie login, two-store role changes, expired drafts, double submit, delayed replies, offline/error states and large date ranges. Record HTTP outcomes, rendered amounts and fixture scope. CI in .github/workflows/ci.yml also needs a clean-install check. Compare with [baseline](baseline.md).

The [Phase 3 browser checks](phase-3.md) use synthetic responses. Set SHOTS to a test-only directory to capture the three viewport sizes.

[Insight regression coverage and screenshots](insights.md) include denied, empty and store-switch cases.

The shared agent checks in lib/__tests__/workspaceAgents.test.ts cover all six agent IDs, Standard plan routing and denial for staff. The Chrome smoke test checks explicit navigation without a model call, all six panels under Mira and a synthetic response with invoice, sales and task links at 390, 900 and 1440 pixels. The API answer is mocked. The test does not validate live model accuracy or external deliveries.
