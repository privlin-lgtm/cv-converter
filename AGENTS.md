# AGENTS.md

## What this is
CV Converter rewrites a CV to another country's norms: an Israeli CV into a US résumé, a UK CV or a
German Lebenslauf, or a CV from abroad into Israeli norms. The country rules live in Postgres
(`countries`, `norms`), Claude rewrites the CV with structured output, deterministic checks flag
anything that still breaks a rule, and the browser prints it to PDF. Nothing from the CV is stored.
Read the chain before changing anything: [intent](intent/2026-10-10-mvp/intent.md),
[spec](intent/2026-10-10-mvp/spec.md), [plan](intent/2026-10-10-mvp/plan.md), and the sourced
rules in [research/cv-norms-2026-10.md](research/cv-norms-2026-10.md).

Config comes from `server/.env` (keys in `server/.env.example`).

## Commands (all from the repo root)
| Command | Healthy output |
|---|---|
| `npm run dev` | `[client] ➜  Local:   http://localhost:5173/` and `[server] API listening on http://localhost:3001` |
| `npm run build` | `tsc -p tsconfig.build.json` silent, then `✓ built in …ms` from Vite |
| `npm test` | `Test Files  11 passed (11)` (server), then `Test Files  4 passed (4)` (client) |
| `npm run lint` | `oxlint --deny-warnings && tsc …` for each workspace, no output, exit 0 |
| `npm run db:migrate` | `Already up to date.` or `Batch N: ran N migration(s): …` |
| `npm run db:seed` | `Ran N seed file(s): …` |

Start the app with `npm run dev` from a terminal. The desktop app's preview launcher sets `PORT=5173`, which moves the API off 3001 and breaks the client's proxy.

Server tests run against `DATABASE_URL_TEST`, never the dev or production database.

## Never
- Commit a real CV, an API key or a `.env`.
- Store CV text anywhere: no table, column, file, temp file or localStorage.
- Log request or response bodies.
- Read `.env` files.
- Send a CV anywhere except the Anthropic API.
- Merge a pull request or turn on auto-merge. Merging is Paul's call.
- Run migrations or the seed on the live Neon database. That is Paul's alone.
- Push to the default branch.
- Force-push or rebase. Use merge commits only.

## Always
- Run `npm run build`, `npm test` and `npm run lint` before reporting done; paste the output in the PR description and give the result in your report.
- Fix the code, not the test.
- Start `.txt` fixtures with the line `FICTIONAL TEST CV — NOT A REAL PERSON` and use `@example.com` emails only.

## Conventions
- Rules always come from the `norms` table; never hardcode a country rule.
- `why` text and sources come from the database, never from the model.
- The model client stays behind `convertWithModel()`; the JSON schema is written by hand.
- The rule-check column is `check_def`, because `check` is a reserved word in Postgres.

## Code style
These apply to new and changed code. Don't edit existing files only to bring them into line.
- **Reports.** End your work with a two-line report: the files touched, and the build, test and lint result. No step-by-step narrative. The full command output and the milestone's "Done when" evidence go in the PR description. You still stop and ask when you're blocked or when a decision is mine.
- **No commentary in code.** No inline comments, JSDoc or file headers, unless a line uses a genuinely opaque workaround that needs one. This doesn't cover Markdown docs, the fixture marker line, or the description text in the model's JSON schema and prompt, which the model reads.
- **Failures.** Never swallow an exception. Validate at the edges: request bodies and model output with Zod, uploads in the extract route, and calls to external APIs. Everywhere else, let errors throw. No speculative try/catch and no catch-log-and-continue. The model client's retry and the convert route's 422/502/504 mapping are the external-API edge and stay as they are.
- **React.** Compact functional components. Use && and ternaries for conditional rendering unless nesting hurts readability. No extra wrapper divs or verbose inline styles. No custom hooks or helper functions that weren't asked for; the components and slices named in spec.md and plan.md count as asked for, and so do the typed Redux hooks in client/src/hooks.ts.
- **Node.** No speculative error-handling middleware and no verbose logging.

## Known agent mistakes
None yet. Add one the second time it happens; the third time, it becomes a hook.

## Reviews
When reviewing a pull request, apply `REVIEW.md`.
