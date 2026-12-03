# Frontend regression tests

Build the embedded frontend and backend from the repository root with `make build`, then run `npm --prefix frontend run test:e2e`.

Each domain test starts its own compiled Go process using `--addr 127.0.0.1:0` and a fresh temporary `--state-dir`. Tests never use an existing server or ledger. Browser → Go → SQLite and attachment/download paths stay real. Only external AI and release hosting use local HTTP fixtures. Three local workers (two in CI) can run independently.

The migration preserves all 29 original hardreview checkpoints as named Playwright steps. Each domain keeps its sequential business flow inside one test, with explicit fresh baseline data; there are no dependencies between spec files.

| Spec | Original checkpoints |
| --- | --- |
| `journal-draft-isolation.spec.ts` | P1-04 |
| `intraday-entry-history.spec.ts` | P1-05, P1-01/02/03, T06-01, T06-02, T07-01a, T07-01b, T08-01a/b/c, T09-01a/c/d, T09-02a |
| `stocks-fifo-privacy.spec.ts` | R2-P1, T05-01/02/03, T07-01c, T09-01b, T09-02b |
| `journal-ai-memory.spec.ts` | T10-01 through T10-07, P1-06 |

Additional full-stack coverage:

- `self-update.spec.ts`: temporary Go overlays compile a trusted host, a healthy candidate and a crashing candidate. An ephemeral Ed25519 key signs actual release ZIPs. The browser checks badges, active-AI 409, watchdog rollback, dismissal, automatic reload into the upgraded engine and exact ledger preservation. No production Go file is changed.
- `statistics-polish.spec.ts`: exact monthly reconciliation, a real discipline-rule breach, F-day lock/unlock with chart-pixel changes, all four attribution dimensions, overflow filtering and 1440×900 layout bounds.
- `backup-restore.spec.ts`: browser backup download and import into a second empty instance; exact trading/stock/review/image comparison and reset of update automation/token state.
- `journal-export.spec.ts`: Markdown and Notion ZIP downloads, prose and original image bytes, image-link resolution and ZIP integrity.

`helpers/` contains the process lifecycle, browser/privacy helpers, AI gates, deterministic image generator, seed data, signed-release overlay compiler and ZIP verifier. All test and configuration TypeScript is included in the strict `npm run typecheck` command.

`CHROMIUM_EXECUTABLE` overrides the browser. Otherwise the runner uses Playwright's installed Chromium; an existing Linux browser cache is considered only when that exact browser is absent. CI should install Chromium with `npx playwright install chromium`. CI forbids `.only`, retries once and retains a first-retry trace plus the HTML report. Local retries are disabled. Local artifacts use the OS temporary directory; CI artifacts use `frontend/test-results` and `frontend/playwright-report`.
