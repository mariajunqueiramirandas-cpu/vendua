# Venduá — notes for Claude

Monorepo (bun workspaces): `packages/core` (Hono + Postgres API), `packages/kernel`
(storefront runtime, 1.x = Contract 2 — public surface in `packages/kernel/API.md`),
`packages/ui-defaults` (slot defaults + all default CSS), `packages/templates` (template
model, migrations, tokens, compat matrix), `packages/loader` (`v.js`), `packages/codemods`,
`packages/conformance`, `packages/cli`, `packages/agent-runtime` (Agent Runtime v3, ADR 0030;
Core's side is `packages/core/src/agent-host/`), `apps/control` (staff CRM console, React),
`packages/core/src/wa-gateway.ts` (stores' own WhatsApp, its own process — ADR 0026),
`packages/core/src/vendedor/` + `agent-host/agents/vendedor*` (the Vendedor, ADR 0031: the AI seller on
the store's WhatsApp, its ingest, sweeper and admin views),
`packages/core/src/crm/` + `agent-host/agents/crm/` (the CRM sales agent on Agent Runtime v3 under the
platform tenant: its producers, agenda, outbox, `crm_turns` projection and sims),
`apps/admin` (merchant admin PWA at `/admin/`, API `/admin/v1`),
`apps/print-agents` (Go printing agent for Windows and Linux, Android Kotlin agent, ADR 0027),
`packages/core/src/modules/site-builder/` + `.claude/skills/storefront-generate/` (Pangolim's site, ADR
0039: Duá's spec card → a cloud Claude Code routine → PR → CI → staff approval; `requestSiteTaskTx` is
the only producer of `site_tasks`),
`storefronts/*`, `site/`. `docs/README.md` has the architecture.

## Invariants (bugs if broken)

- Tenant isolation: every table has `tenant_id` + an RLS policy; every request-scoped query
  runs under `SET LOCAL vendua.tenant_id` (`platform/db.ts`).
- Money is integer cents, computed only in Core — clients never recompute totals.
- Every mutating endpoint takes an `Idempotency-Key` through the claim pattern in
  `platform/http.ts`; checkout creates at most one order per cart.
- Storefronts talk to Core only through the kernel api client (never raw `fetch`).
- Inputs are bounded (length/size caps) and bad ids return stable 4xx, never a 500.
- A migration keeps the previous Core working: a deploy runs old and new Core on one schema for
  seconds (ADR 0041). Add now; drop or rename in a later PR, once no running Core reads it.
- Storefront pages are templates (Core data) + sections; store code never calls cart
  mutations or builds product URLs by hand, and store CSS never targets `.v-*` /
  `[data-vendua]` — `vendua check` (K01–K15) enforces it.
- Kernel changes are additive within a Contract major; a new export needs `API.md` +
  `test/api-surface.test.ts`, a version bump and a `CHANGELOG.md` line.
- Agent work starts only as a mailbox message with a `source`, written by `dispatchTx`
  (`agent-host/dispatch.ts`) inside the transaction that caused it (ADR 0030); nothing else
  creates turns, and future touches are timer messages. The CRM agents (platform tenant) reach it
  through `requestLeadTx` / `requestBoardTx` (`crm/dispatch.ts`), which only decide parking and
  start time.
- `packages/agent-runtime` imports nothing from Core (`tools/check-agent-runtime-boundary.mjs`);
  a turn's writes run behind the actor's lease fence in `withTenant`, and a tool takes its
  tenant and subject from the runtime, never from the model's arguments.
- What the team should hear about is a `recordStaffEventTx` call (`modules/staff-events.ts`,
  ADR 0023 / ADR 0047) inside the transaction that commits the change — never a direct Telegram
  call, never an email or WhatsApp to the team (Telegram is the only staff channel), never inside
  a `Promise.all` with other statements of that tx (it runs in a savepoint). A store's own tx
  passes that store's `tenantId`; shoppers' names and phones never go in event data.

## Toolchain

- bun is pinned (`packageManager`, currently 1.4.2). Another version rewrites `bun.lock` —
  check `bun --version` before `bun install`; CI installs with `--frozen-lockfile`.
- Bumping any workspace's `version` (a Kernel release, say): run `bun install` and commit
  `bun.lock` with the bump. The lock records each workspace's version, and
  `--frozen-lockfile` doesn't notice a stale one, so CI stays green while the lock drifts.
- Format: `bunx prettier --write <paths>` (CI auto-fixes, but keep diffs clean).
- Typecheck per workspace: `bun run check`. Core tests: `cd packages/core && bun test`
  (`TEST_DATABASE_URL` is exported by the session hook and points at its own `vendua_test`
  database: a Core running on the dev `vendua` database would claim the runs tests queue).
- Comments are sparse — only non-obvious _why_.
- Kernel tests run in happy-dom (`packages/kernel/bunfig.toml` preloads it).
- Conformance e2e in a container: add `/etc/hosts` lines for `qa-*.localhost` (no
  system resolver for `*.localhost`) and pass `CHROMIUM=/opt/pw-browsers/chromium`.

## Working here

- Deploys: a green `main` runs `.github/workflows/deploy.yml` (images to GHCR, `docker-stack.yml`
  swapped start-first, storefronts published to R2), ADR 0041 and `docs/deploy/zero-downtime.md`.
  A new storefront needs no Dockerfile line.
- Starting Core / the CRM / the admin, seeding, screenshots, fleet commands and Docker: the
  `local-stack` skill (`.claude/skills/local-stack/SKILL.md`). `apps/control` and `apps/admin`
  each have a `CLAUDE.md` with their UI rules; it loads when you work in that app.
- Don't `pkill -f <pattern>` (or `pgrep -f` + kill) where the pattern also appears in your
  own command line — it kills the shell running it. Save `$!` to a pidfile instead.
- Some files are huge: `packages/core/src/app.ts` (~125 KB). Grep for the symbol and Read a
  line range — never the whole file.
- `.claude/settings.json` blocks reading build output (`dist/`, `qa-report/`) and runs
  prettier on every file Claude writes, except what `.prettierignore` lists (video projects
  under `videos/*/` included). `bun.lock` is ~120 KB: inspect it with `git diff`
  or a grep, never a whole-file Read.
- Marketing videos live in `videos/remotion/` (Remotion + a Tone.js score, the author's pick over
  HyperFrames): read `videos/remotion/README.md` and load the `vendua-reel` skill first. Music and
  SFX are scored in code; a voice needs a source chosen with the author first.
- `site/` is the marketing site: read `site/README.md` first. Its images are real admin
  screens captured by `site/scripts/assets.ts`, never hand-drawn UI, and the build fails on
  token drift from the admin or on banned copy.
- `scripts/shots.ts` (admin and site) can report failed module requests while other edits are
  hot-reloading: rerun before calling it a bug. Element shots include the sticky header.
- Copy that states a price, a plan or a feature date needs the user's decision. Don't infer it
  (e.g. "Total por mês" implies a monthly plan nobody decided on).

## Subagents

Follow the swarm framework in `~/.agents/AGENTS.md`; this section holds only the
Venduá-specific deltas. The swarm is opt-in: spawn no subagent of any kind unless the
user explicitly asks for a swarm, subagents or parallel agents — otherwise you do the
work yourself. The headline rules, restated because they bite here:

- **Heavy commands run on the main thread only, one at a time**: `bun test`,
  `bun run check` across workspaces, `bun run build`, e2e, migrations, seeding, dev
  servers, Docker. Subagents never run them — a subagent that needs one writes
  `NEEDS: <command> — <why>` in its report and stops. One test database and 4 CPUs
  make parallel heavy runs worthless anyway: two concurrent Core suites corrupt each
  other's results.
- You run each heavy command once, after integrating the swarm's work, and route
  failures back as scoped fix tasks with the failing output quoted.

Within a requested swarm, the repo defines no custom agents: spawn `general-purpose`
(all tools), `Explore` (read-only search) or `Plan` (read-only design).
`general-purpose` loads this file; `Explore` and `Plan` don't, so their brief carries
every rule they need. Only a subagent's final report enters your context. Pass `model`
on every spawn — without it an agent runs on this session's model.

**You write the code.** Writing good code is the main job. When the user has requested
a swarm, delegate only for parallel breadth or reading that would flood this
conversation:

- Cheap, fast agents: find where or how something is done; read a long log, doc or
  diff and pull out what matters; bounded mechanical edits whose brief names the
  files, the pattern to copy and the acceptance check.
- Mid-tier agents: reviewing an ordinary change, a failure that spans modules, a task
  a cheap agent got wrong once (send its failure along).
- Never delegated, at any tier: UI and visual design (screens, components, layout,
  styling, responsive and dark mode in `apps/control`, `apps/admin`, `storefronts/*`,
  `packages/ui-defaults`, `site/`); business-critical logic (money, checkout, payments,
  tenancy and RLS, idempotency, auth, agent dispatch, Kernel exports, migrations); a
  new design or architecture. A cheap agent may take a mechanical part of one of these
  (a test, a doc) from a brief that settles every decision — you review it and own the
  code.

Cheap agents can stop early or report a change done without checking anything. So the
brief settles every decision, tasks stay small, and you verify a report's load-bearing
claims (API shapes, numbers, "check passed") with one targeted command before building
on it. An agent that returns empty or evidence-free gets rerun once with a fuller
brief, not escalated.

When the user has explicitly requested a swarm, these triggers shape it, mid-task
included. With no such request, all of this happens in the main thread:

- A question needs reading several files just to answer "where/how is X done" → a
  scout agent.
- A change touches anything "Invariants (bugs if broken)" covers → after editing, run
  the invariant review (below) yourself; with a requested swarm, give it to a reviewer
  agent.
- Five or more independent pieces (repo-wide sweep, rename across packages, tests for
  many modules) → fan out with disjoint file sets, one shared brief/scratchpad file,
  all independent slices launched in one batch. You run the checks once at the end.
- Stuck on a failure after two attempts → keep investigating yourself; a mid-tier
  agent can dig into an independent thread of it meanwhile.

Two standing briefs:

- **Invariant review** (`general-purpose`, mid-tier; or you, for a small diff):

  > "Review `git diff <base>...HEAD` plus uncommitted changes against 'Invariants (bugs if
  > broken)' in CLAUDE.md. Don't edit files. Read line ranges only. Confirm each finding in the
  > code. Report each violation as file:line — invariant — what is wrong — one-line fix, most
  > severe first. Then list the invariants you checked and found fine."

- **Log triage** (cheap agent, read-only):

  > "Read `<log file or command output>`. Report the pass/fail counts. For each failure give
  > file:line, the test name and the assertion or error line as printed. List environmental
  > failures (DB down, port taken) separately. Don't run anything."

Operating rules when a swarm was requested (learned the hard way on the site rebuild):

- Parallel within the swarm: every agent whose brief doesn't depend on another's result
  goes out in the same batch, and you keep working while they run. Serialize only true
  dependencies.
- Design first, then delegate. Don't hand "build this screen/section from scratch" to
  an agent unless it has an approved reference: a mockup or study the user signed off,
  the design-spec section, the component API and the real content. Without one you get
  plausible, generic UI and a second pass. When avoiding a generic look, name the
  specific patterns to avoid — "avoid generic" only swaps one default for another.
- One owner per file. The brief says "edit ONLY these files; report anything else";
  shared components get a single owner. Two agents on one file is a lost edit.
- Context several agents share (decisions, voice, tokens, banned words) goes in one
  scratchpad file, and each brief starts with "read <file> first".
- Shared infrastructure belongs to you: start the one dev server before launching.
  Agents never start or stop servers.
- Integrate as each agent lands. Look at the result yourself (UI: screenshots at 375
  and 1280 in both themes), and commit only that agent's files. Never commit files an
  agent is still editing; say why instead.
- A task that spans areas (Core route + admin screen + kernel export): research in
  parallel, one scout per area, decide the design yourself, write the UI part yourself
  with the API shape settled first.
- Background agents and dev servers die when the container restarts (it happens).
  Push finished work promptly, and after a restart relaunch only what's left.

## PRs

Once CI is green the PR is ready to merge.
