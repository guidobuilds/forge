# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Versions prior to 0.3.0 are not reconstructed here; see git history for earlier changes.

## [Unreleased]

## [0.15.2] - 2026-12-10

### Fixed

- **`/forge-models` back navigation.** Escape (or the explicit “← Back” row) in the model step now
  returns to the subagent list instead of closing the picker, and in the effort step it returns to
  the model list. Escape on the subagent list still closes the picker.

## [0.15.1] - 2026-12-10

### Changed

- **Clearer `/forge-models` flow.** It now configures subagents only — the orchestrator `forge` uses
  the session model and appears as a disabled row with that hint. The flow is subagent → model →
  effort (the model's variant, or Default), loops back to the subagent list, and ends with a Done
  option. Variants are no longer mixed into the model list.

## [0.15.0] - 2026-12-08

### Added

- **OpenCode TUI model picker.** With `--opencode-plugin`, Forge now installs a `tui.js` entry
  beside the server plugin. It adds `/forge-models` (and a palette command) to choose the
  provider/model for each Forge agent from inside OpenCode, including model variants and a
  `Custom…` entry. The picker writes the agent's `model:` frontmatter, updates Forge's recorded
  preference and manifest checksum so `update` stays clean, and OpenCode reloads the change live.

### Fixed

- Model selection no longer offers agents disabled on the target platform (on OpenCode, the
  `forge-worker-leaf` artifact is `disabled: true` and never installed). `--model-map` now rejects
  those agents instead of silently recording a preference that is never rendered.

## [0.14.0] - 2026-12-08

### Added

- **`forge` can be OpenCode's default agent.** `install` and `update` accept `--set-default-agent` and
  `--no-set-default-agent`, and the interactive installer asks once when OpenCode is among the
  targets (default: no). Forge sets `default_agent` in the OpenCode config for the chosen scope —
  `~/.config/opencode/opencode.json(c)` or the project's `opencode.json` — merging without dropping
  other keys and preserving JSONC comments. `update` re-applies a recorded choice, `uninstall`
  removes it only while it still points at `forge`, and `--dry-run` reports the change.

## [0.13.0] - 2026-12-05

Forge for OpenCode 2 is now a four-role workflow with exact, human-approved plans and
risk-proportional independent review. Claude Code, Codex and Grok keep the previous
model; this release changes the OpenCode 2 target.

### Added

- **OpenCode 2 four-role runtime.** `forge` is a delegation-only orchestrator whose native
  tool surface is exactly `question` and `subagent`, and it may target only `forge-planner`,
  `forge-seeker`, `forge-worker` and `forge-adversary`. Each role carries its own ordered V2
  `permissions` and can be given its own `provider/model` with
  `--model-map 'forge=...,forge-planner=...,...'`; a role without a configured model
  inherits the session model.
- **Mediated plan and exact approval.** The Planner registers the canonical plan through
  `forge_planner_draft`, confined to `.forge/<slug>/draft`, including impact, added or
  removed entities and integrations, an explicit architecture delta (or `none`), risk and
  validation mode. The human approves that exact revision with the native `/forge:approve`
  command; approval lives in host storage keyed by project and slug, and the Worker may
  edit only after it, only inside the planned files.
- **Read-only Adversary.** A single mediated `forge_adversary_record` tool records findings,
  new-test requests, evidence and the formal review outcome. The Adversary has no shell,
  edit, patch, subagent or forwarded execution, and a request never runs anything.
- **Risk-proportional review.** Low requires one current check; moderate requires at least
  two distinct current checks from one non-builder Adversary session; high requires at least
  two independent Adversary sessions with distinct objectives for the exact candidate and
  contract. A confirmed finding blocks, and missing, stale, unrun or inconclusive checks
  never count.
- **Durable `forge-policy` runtime for OpenCode 2** (`--opencode-plugin`), including the
  `forge-policy.status` RPC and the `forge-ai policy check` CI helper.

### Changed

- **`fast`/`auto`/`strict` are retired.** Obligations apply whenever the primary agent is
  `forge`. The old `/forge:fast`, `/forge:auto` and `/forge:strict` commands only print a
  migration notice: they write no state and grant no authority. Work with no managed plan
  stays lightweight.
- **Builder origin survives approval revisions and filesystem aliases.** A session that
  built a retained change cannot count as its independent reviewer after a re-approved
  plan revision or a path that resolves to the same file.
- **Runtime scope is the `forge` root only.** The plugin no longer appends session
  permission rules, does not patch native agent catalogs or defaults, and inactive
  `build`/`plan` roots perform no plan, storage or VCS work and keep their native tools.
- **`forge-policy.status`** no longer declares the removed `mode` field.

### Removed

- OpenCode 2 no longer installs `forge-worker-leaf`. Workers execute bounded assignments
  and return oversized work to the root, so the roster is root plus four subagents.
- OpenCode 2 no longer stores or reads a mode.

## [0.12.0] - 2026-11-20

### Added

- **Forge Check** — opt-in, Git-only candidate-bound verification evidence via
  `forge-ai evidence run|check`. `run` executes exactly the explicit argv after `--` (no shell), writes
  an atomic receipt under `.forge/evidence/<slug>/<check>/` bound to the worktree/index identity, the
  requirement, command, cwd, timeout, declared dependencies and basic runner metadata, and exits 0
  only on a pass. `check` is read-only and exits 0 only while that receipt is current for the same
  candidate and contract. States are distinct (`passed`, `failed`, `stale`, `missing`, `error`);
  missing, corrupt, incompatible, wrong-check/worktree or ambiguous receipts never accredit, later
  failures supersede older passes, and a durable admission marker written before execution means an
  interrupted, crashed or unpublished attempt blocks an older pass until a complete run. Execution is
  bounded (timeout settles on exit or deadline; inherited pipes that stay open fail closed), evidence
  writes cannot self-invalidate (operational state is excluded and `feature-list.json` normalizes only
  volatile fields), and symlinked ancestors, store paths, lock owners and attempt markers are rejected
  before reading or writing. Limits are documented: a receipt proves what ran against which candidate,
  not that the check is meaningful or that behavior is correct, and hashes/locks are not a security
  boundary against a writer with the same filesystem permissions.
- **Forge Flow** — the proportional routing discipline is now named explicitly: the workflow scales
  with risk, clarity and continuity rather than file count, keeps the light path for small understood
  low-risk work, and keeps independent verification and `forge-adversary` for risk-bearing work. It is
  a routing discipline, not a mandatory lifecycle or an invocable skill. Verify runs consult Forge
  Check before trusting a recorded run.

### Changed

- **The orchestrator never shows the user JSON.** `PLAN` / `feature-list.json` are now explicitly
  internal wire formats. Whenever a plan, feature, or task list reaches the user (pre-build approval
  brief, grill summary, progress update, re-presented path), `forge` renders it as a terse
  human-readable numbered list (`title — files — validation`) — never a fenced JSON block, raw schema
  keys, or a field-by-field dump. The "relay `PLAN` verbatim" wording in `forge`, `using-forge`, and
  `forge-planner` now applies only to the first build dispatch (which persists the JSON), not to the
  approval brief.

## [0.11.0] - 2026-10-18

### Added

- **`forge-change-report`** — an on-demand skill that writes `.forge/<feature-slug>/change-report.html`:
  a single self-contained interactive HTML report of what changed architecturally (added / modified /
  removed entities and integrations, first-level connections, impacted functionalities), so an agent's
  edits stop erasing developer architectural knowledge. `forge-worker` loads it at the closure of any
  non-trivial build that modified project source files (required even on `partial`/`blocked`, reflecting
  the actual working tree) and hands the user the local path; it is distinct from `session-handoff.md`,
  which is operational continuation state. Conformance tests lock the trigger in rendered
  `forge-worker`/`using-forge` prose and the skill's install shape on all four platforms, alongside
  mechanical and behavioral tests of the template's escaping, filtering, and graph rendering.
- **`forge-diagramming`** — an on-demand skill loaded when forge is about to hand-author a diagram
  or chart inside a report, verification, or artifact. It distills the non-negotiables that keep a
  hand-drawn visual portable and readable: diagram judgment (depict the mechanism, draw the option
  delta, label every arrow), inline-SVG mechanics (primitives only, `currentColor`, one inert static
  skeleton), a form-first chart procedure, computable palette gates (adjacent CVD ΔE, OKLCH
  lightness/chroma, mark contrast, ordinal ΔL), and mark/label/interaction specs. It deliberately
  excludes the `forge-change-report` graph (its embedded template owns it) and generic page design.
  The bundled roster is now ten artifacts; conformance tests lock the skill's install shape and the
  inert SVG snippet on all four platforms.

## [0.10.0] - 2026-09-09

### Added

- **`forge-seeker`** — a cheap, read-only evidence collector (Claude `haiku`, Grok
  `grok-composer-2.5-fast`, Codex `gpt-5.4-mini`; OpenCode inherits the session model) with
  read/glob/grep/list plus web fetch and nothing else: no write, edit, execute, or spawn on any
  platform. It returns typed evidence (`map:` / `evidence:` / `unknown:`), never conclusions — its
  payload is its product, since it cannot write `explore.md`. `forge` dispatches it for wide
  `inspect` and for `forge-grill` fact-finding; `forge-worker` spawns it for read-only shards instead
  of `forge-worker-leaf`. Why: effort routing only *advised* "inspect = low"; this makes the cheap,
  read-only posture structural.
- **`forge-planner`** — the design and planning brain (Claude `opus`, Grok `grok-build-plan`;
  Codex/OpenCode inherit) with read/glob/grep/list only. It owns non-trivial `design`/`plan`,
  records every decision with its losing options, and returns a new contract section, **`PLAN:`**
  (fenced JSON in the `feature-list.json` schema). It cannot write: `forge` relays `PLAN` verbatim
  into the pre-build approval brief, and the first build dispatch persists it under `.forge/<slug>/`
  before editing code. Why read-only rather than tool-less: Claude Code refuses to launch a subagent
  whose `tools` resolve to nothing, and `forge` cannot read, so a tool-less planner would have no
  path to context. Trivial design/plan may still be decided inline by `forge-worker`.
- Conformance test locking both agents' read-only / non-spawning posture on every platform against
  rendered output (seeker-only web fetch, Codex-only "read-only sandbox still executes commands"
  caveat), plus golden fixtures for the two artifacts (32 total).
- Mechanism-class dispatch snippets `worker-spawn-seeker-instruction` and `read-only-sandbox-note`.

### Changed

- `forge`'s Claude allowlist is now `Agent(forge-worker, forge-adversary, forge-seeker, forge-planner)`;
  its description no longer claims "a single worker type".
- `forge-worker` keeps `design`/`plan` only for trivial `mixed` runs and escalates build-shaping
  decisions on non-trivial work via `NEXT_RECOMMENDED: design|plan`; build mode persists a relayed
  `PLAN` first; sub-delegation routes read-only shards to `forge-seeker` and write shards to
  `forge-worker-leaf`.
- `using-forge` effort routing names the default agent per level (low → `forge-seeker`, medium →
  `forge-worker`, high → `forge-planner`), the depth table lists the terminal agents, and the worker
  contract's `DELEGATION_REQUESTS … role:` accepts `leaf|seeker`.
- `forge-grill` sends repo-answerable branches to `forge-seeker` (was `forge-worker`) and revises
  the plan through one `forge-planner` re-dispatch per answered batch (full `PLAN`, never a diff).

## [0.9.0] - 2026-09-05

### Added

- **Dynamic model discovery.** The per-agent model prompt (`install` and `configure`) now discovers
  the models each harness's own CLI reports for that user, instead of relying only on curated lists,
  via a shared `src/model-discovery.ts` module:
  - one `ModelDiscoveryRunner` contract + `defaultRunner` (spawnSync + `resolveExecutable`, absolute-
    path allowlist, no `cwd` passthrough), shared caps (5s timeout, 1 MB stdout, 500 models), a pure
    `mergeLiveWithCurated(live, curated)` live-first/stable-order dedupe helper, and a
    `discoverModels(platform, cwd)` dispatcher that returns `string[] | undefined` on any failure
    (never throws). `src/opencode-discovery.ts` is now a backward-compatible re-export shim.
  - **OpenCode** — unchanged behavior, now under the shared module + caps (`opencode`/`opencode2 models`).
  - **Codex** — `codex debug models` JSON is parsed for `visibility === 'list'` slugs (`hide` entries
    like `gpt-reserve`/`codex-auto-review` excluded), each slug trimmed + re-validated; curated
    fallback on failure.
  - **Grok** — `grok models` output is parsed for the `*` (default) / `-` (available) lines, ignoring
    the `You are not authenticated.` banner; curated Forge aliases (`grok-build`, `grok-build-plan`,
    `grok-composer-2.5-fast`, `inherit`) are merged in as extras on a successful live query.
  - **Claude** — documented as having no CLI model-enumeration command; `discoverClaudeModels` always
    returns `undefined`, so Claude stays curated + free text, never an empty/spurious list.
- `modelChoicesFor(platform, discovered)` — a discovery-aware per-platform funnel (live-first,
  curated-fallback, never an empty list) and `withLiveLabels(values, liveSet)` — a pure helper that
  suffixes a live-derived option's *label* with ` (live)` while keeping the select value bare.
- A single info diagnostic on non-Claude discovery failure
  (`forge: model discovery for <platform> failed; using curated fallback.`), rendered inside the
  clack frame when interactive, `console.error` otherwise.

### Changed

- The curated `knownCodexModels` offline fallback now matches the observed list-visible
  `codex debug models` catalog (`gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5`,
  `gpt-5.4-mini`) — suggestions-only, never a validation gate, updated only from fresh live evidence.

## [0.8.0] - 2026-09-03

### Added

- **`forge-ai list`** — prints every recorded install (the user-scope one, if any, plus one line per project) with Forge version, file count, platforms, and last-updated time. Answers "where is Forge installed and with what," which previously required manually reading manifest JSON files.
- `tests/fixtures/<platform>/<name>.golden` — committed golden-render snapshots (6 artifacts × 4 platforms) guarding against unintended drift in installed prose. Regenerate with `npm run generate-fixtures` after reviewing the diff.
- **Model selection.** `install`/`update` now offer an interactive model-selection step (per artifact × platform, gated on which platforms actually support a model — 3 of 4 silently drop it on skills) and accept `--model <id>` / `--model-map name=model,...` for non-interactive use (both require an explicit single `--platform`, since model ids are not portable across platforms). Choices persist in `model-preferences.json` next to the manifest and survive later `update` runs instead of silently resetting to the canonical default.
- **`forge-ai configure`** — change an already-installed agent's model without a full reinstall. Interactive by default; non-interactive via `--model`/`--model-map`. Rewrites only the affected files.
- **`forge-ai uninstall`** — the CLI's only removal path was previously "delete the files by hand"; now a manifest-driven uninstall mirrors `update`'s overwrite protection (a locally-edited file is backed up and requires `--yes`/`--force` or interactive confirmation before removal). Supports `--platform` to uninstall a single agent and `--dry-run` to preview.
- **OpenCode model discovery.** The per-agent model prompt (`install` and `configure`) shells out to `opencode models` (falling back to `opencode2 models` on v2) to offer exactly the models the user has real, credential-backed access to, instead of a generic list — OpenCode has no fixed model enum and its config file is not a reliable source of truth (env-var- and credential-connected providers appear in neither). Falls back to free-text entry if neither binary is available, or if a v2 install predates the `models` command (added to `opencode2` on 2026-08-06). `OPENCODE_UNKNOWN_MODEL` / `CODEX_UNKNOWN_MODEL` warnings added, matching the existing Claude/Grok pattern (OpenCode/Codex previously had no model validation at all).
- **OpenCode user-scope install now targets both v1 and v2, whichever actually exist.** v1 (`~/.config/opencode/`) and the v2 preview (`~/.opencode/`) read agents/skills from different directories — confirmed via `opencode2 debug config`, which doesn't list `~/.config/opencode` as a source at all. Installing only ever wrote v1's path, so a v2-only setup (no `opencode` v1 binary ever run) got files on disk that OpenCode itself would never read — `forge` silently missing from the agent list with no error. `install`/`update` now write to each generation's directory only if it already exists (`OPENCODE_USER_ROOT_NOT_FOUND` info diagnostic, defaulting to v1, if neither does yet); both get written if both exist. Project scope is unaffected — v1 and v2 already share `.opencode/` there.

### Changed

- **`forge` installs as a real Claude Code subagent, not a skill.** Claude subagents can now spawn subagents up to depth 5 (v2.1.172+), so the historical blocker for a Claude-side orchestrator is gone. `forge` now has a structural `tools` allowlist (`Agent(forge-worker, forge-adversary)`, `TodoWrite`, `Skill`, `AskUserQuestion`) instead of being a fully advisory skill — it cannot Read/Write/Edit/Bash itself. It still keeps `AskUserQuestion` (confirmed: that tool is only stripped from bounded sub-task dispatches, not from an agent running as the session's main driver) and still loads `using-forge`/`forge-grill` via the `Skill` tool. To make it the automatic default for a project, add `{ "agent": "forge" }` to `.claude/settings.json` yourself — the installer does not write this for you (see README).
- **Codex agents declare an explicit `sandbox_mode`** — `read-only` for `forge` (it only dispatches), `workspace-write` for `forge-worker`/`forge-worker-leaf`/`forge-adversary` (they write files). Previously unset on all four.
- Grok and OpenCode installs now warn (`GROK_SKILL_DISCOVERABLE_UNENFORCED` / `OPENCODE_SKILL_DISCOVERABLE_UNENFORCED`) when installing a background-only skill (`using-forge`, `forge-grill`) that Claude can hide from direct invocation but Grok/OpenCode cannot — previously silent.
- **Per-user install state moved from `~/.forge-ai/` to `~/.forge/state/`.** Migrated automatically and transparently on first use of any command that touches it (`install`, `update`, `uninstall`, `list`) — the old directory is copied, never moved, and left in place with a `MIGRATED` note; nothing is deleted automatically. Nesting under `state/` means this can never collide with a project's own `.forge/<feature-slug>/` ledger, even in a repo where `$HOME` itself has been used as a Forge project.
- **The manifest now records the installed Forge version** (`forgeVersion`, both per-entry and per-manifest) and **merges across separate single-`--platform` runs instead of replacing** — `install --platform claude` followed by `install --platform opencode` no longer causes the first platform's files to reclassify as untracked/foreign. Existing `schemaVersion: 1` manifests are upgraded transparently on read (`forgeVersion: "unknown"`).
- Install/update/uninstall now warn if a legacy `~/.forge-ai/` manifest was updated more recently than the current `~/.forge/state/` one — a sign a cached old CLI is still writing to the old location.
- **Per-harness dispatch vocabulary in canonical artifact bodies is now composed per platform instead of hardcoded.** `forge-worker.md`, `forge.md`, and `using-forge.md` no longer spell out "via `Agent` (Claude), `task` (Grok), or `task` (OpenCode)" or a standalone "Codex fallback" section inline — a `{{snippet:id}}` reference is resolved per target platform at render time (`src/compose.ts`, `src/dispatch-snippets.ts`), failing loudly at build time if a platform has no text for a referenced snippet. This is a genuine prose change on Claude/Grok/OpenCode/Codex installs, not a no-op refactor — installed agent bodies now read slightly differently (equivalent meaning, phrased per platform instead of listing all four in one sentence). `BODY_OVER_BUDGET` is now measured on the composed, per-platform body rather than the shared canonical source.

### Removed

- **Claude Code and Codex plugin marketplace distribution channels** (`forge-plugin/`, `plugins/forge/`, `.claude-plugin/`, `.agents/plugins/marketplace.json`, `src/adapters/claude-plugin.ts`, `src/adapters/codex-plugin.ts`, `src/build-plugin.ts`, the `forge-ai build-plugin` command, the plugin drift guard (`.githooks/`, `scripts/check-plugin-sync.mjs`, `scripts/verify-drift-guard.sh`), and 16 plugin-specific tests). The npm CLI (`npx @guidobuilds/forge-ai install`) is now the single supported distribution and install method for all four platforms, including Claude Code and Codex — both of which previously also had an alternative plugin-marketplace install path shipped in 0.7.0.
- `PluginFile` type and `writePluginFiles` (`src/model.ts`, `src/writer.ts`).
- Public export `export * from './adapters/codex-plugin.js'` from `src/index.ts` — anyone importing `@guidobuilds/forge-ai` programmatically for Codex plugin generation loses that entry point.
- `prepare`/`pretest` npm scripts, which existed solely to wire the now-removed pre-commit drift guard.

### Fixed

- README no longer claims the Claude Code plugin channel is "Not yet live" (it had been live since 0.7.0; the line was never updated).

### Security

An internal application-security audit (`report/api-report.md`, `report/api-fix.md`) found 15 findings (`A`, `B`, `C`, `M1`–`M12`); the two highest-severity ones were proven exploitable end-to-end in an isolated adversarial gate (`report/verification.md`). This release fixes the two proven findings (`A`, `B`) plus four of the supporting ones (`C`, `M1`, `M2`, `M12`), with dedicated regression tests (`tests/forge-cli.test.ts`, +22 tests). The remaining nine (`M3`–`M11`, correctness/hygiene polish — see `report/summary.md` §5) are lower-priority and not security-critical; they remain open.

- **Install-manifest entries are now scope-validated before any prune/uninstall delete or overwrite** (`src/paths.ts`, `src/manifest.ts`, `src/cli.ts`). `loadManifest` previously trusted any parseable JSON, and `pruneEntries`/`uninstall` deleted or overwrote `entry.path` with no check that it fell under a Forge-managed root — a poisoned `~/.forge/state/*.json` manifest was proven able to delete an arbitrary out-of-scope file, including via a symlinked path. Entries outside the per-scope allowlist (derived from the same `userBase`/`projectBase` roots as normal installs) are now rejected before any destructive operation.
- **Subprocess binaries are now resolved via an explicit `PATH` scan against an allowlist of trusted basenames, and repo-local shims are rejected** (`src/executable-resolution.ts`, `src/self-update.ts`, `src/opencode-discovery.ts`). Model discovery and self-update previously `spawnSync`'d bare command names (`opencode`, `pnpm`, `npm`, `forge-ai`) resolved from the ambient `PATH`, with model discovery additionally passing `cwd = process.cwd()` — a shim named `opencode` placed on `PATH` (e.g. via `node_modules/.bin`) was proven to execute with the user's privileges. Discovery no longer passes `cwd`, and every spawn now resolves to an absolute, allowlisted path first.
- **`self-update --to <version>` now allowlists its argument to a semver or `latest` spec** (`src/self-update.ts`, `src/cli.ts`) before it reaches `npm`/`pnpm install -g` — previously an arbitrary string was interpolated directly into the install command.
- **Manifest and model-preferences writes are now atomic** (temp-file + rename) (`src/manifest.ts`, `src/model-preferences.ts`), closing a TOCTOU window where an interrupted write could leave a corrupt state file.
- **Corrupt manifest/preferences files now fail safe instead of crashing the CLI with a raw stack trace** — malformed JSON or a non-object shape falls back to empty state with a diagnostic pointing at `forge-ai install` to regenerate it (`src/manifest.ts`, `src/model-preferences.ts`).
- **OpenCode adapter now validates `permissions` shape before emitting** (`src/adapters/opencode.ts`, `src/adapters/shared.ts`) instead of passing an unvalidated value straight through to frontmatter, matching the validation Claude/Grok/Codex already had.

### Migration from 0.7.x

- If you installed Forge via `/plugin install forge@guidobuilds` (Claude Code) or `codex plugin add forge@guidobuilds-forge` (Codex), those marketplace sources no longer exist in this repository. Remove the plugin (`/plugin uninstall forge@guidobuilds` or `codex plugin remove forge@guidobuilds-forge`, then remove the marketplace) and install via the CLI instead: `npx @guidobuilds/forge-ai install --platform claude` or `--platform codex`.
- If you only ever used the CLI (`npx @guidobuilds/forge-ai install/update`), nothing changes for you.
- Programmatic consumers importing Codex plugin generation from `@guidobuilds/forge-ai`'s package export must vendor that logic themselves; it is no longer part of this package.

## [0.7.0] - 2026-08-06

### Added

- **Claude Code plugin distribution channel** — Forge can now be installed as a Claude Code plugin (`/plugin marketplace add guidobuilds/forge` then `/plugin install forge@guidobuilds`), generated from the same canonical `artifacts/` source as the CLI via the new `forge-ai build-plugin` command. Claude Code only — other platforms remain CLI-only (`npx @guidobuilds/forge-ai install`). Plugin skills are namespaced, so the orchestrator is invoked as `/forge:forge` instead of `/forge`.
- **Codex plugin distribution channel** — a standalone, skills-only Forge plugin is available through the repository marketplace `guidobuilds-forge`. `forge-ai build-plugin --target codex` generates its public orchestrator skill and private worker, leaf, adversary, routing, and grill contracts without relying on `.codex/agents`.

## [0.6.0] - 2026-07-05

### Added

- **`forge-worker-leaf` agent** — terminal worker for bounded subgoal shards at `DISPATCH_DEPTH: 2`. No spawn tools (`task: deny` on OpenCode; no `Agent`/`task` on Claude/Grok). Installed alongside `forge-worker` on all platforms.
- **Worker sub-delegation** — `forge-worker` is now a coordinator that spawns `forge-worker-leaf` when context triggers fire (≥ 8 file reads, ≥ 6 searches, ≥ 20 tool calls, ≥ 5 files to build, or `DELEGATION: required`). Extended worker contract: `DISPATCH_DEPTH`, `WORKER_ROLE`, `SUB_RESULTS`, `DELEGATION_REQUESTS`, `NEXT_RECOMMENDED: sub-delegate`.
- **Pre-build approval gate** — for non-trivial work, the orchestrator presents an approval brief (conclusions, path/tasks, why) after inspect/design/plan (and `forge-grill` if it ran) and waits for the user's explicit approval before the first build dispatch. Trivial, explicit, low-risk requests remain self-approving — no artificial gate is created.
- **Per-feature `tasks[]` ledger** — each feature in `feature-list.json` can carry a `tasks[]` array (`id`, `title`, `workType`, `files`, `expectedOutcome`, `validation`, `state`) so any agent can resume mid-build knowing what a task was, what it touches, what "done" looks like, and how to validate it. `forge-worker` owns the schema.
- **Claude Code skill frontmatter** — canonical artifacts can now set `claude.when_to_use`, `claude.model`, and `claude.user-invocable` (Claude Code now supports `model` on skills, not just agents). Applied to the three artifacts that render as Claude Code skills: `forge` and `forge-grill` runs on `opus`, `forge` is the only one left user-invocable; `using-forge` run on `sonnet` and are set (along with `forge-grill`) `user-invocable: false` (Claude still loads them automatically; they no longer appear in the `/` menu or run as standalone commands).

### Changed

- **`forge-worker` frontmatter** — Claude adds `Agent`; Grok adds `task`, `get_task_output`, `kill_task`; OpenCode adds `task: allow`.
- **README** — corrects outdated claim that Claude subagents cannot spawn subagents. Nested sub-agents are supported since Claude Code v2.1.172 (platform max 5 levels); Forge caps at depth 2 by cross-harness policy.
- **`using-forge`**, **`forge`**, **`forge-grill`**, **`forge-adversary`** — document two-tier worker model and Codex `DELEGATION_REQUESTS` fan-out fallback.
- **Route announcement** — for non-trivial work, the announcement is now followed by the pre-build approval brief; re-announcing mid-flight also re-triggers approval.
- **`forge-worker` plan/build modes** — plan populates `tasks[]`; build flips task `state` (`not_started -> active -> done`) as it works. Task `done` is distinct from feature `state`, which only a verify dispatch can move to `passing`.
- **`forge-adversary`** — cross-checks that each task's `validation` was actually satisfied, not just the feature's top-level `verification` command.
- **`progress.md` / `session-handoff.md` templates** — now reference the active `<feature-id>/<task-id>` so a resuming agent finds its place immediately.
- **`renderClaudeSkill`** — no longer drops the `model` field for Claude Code skills; it now validates it against known Claude models the same way `renderClaudeAgent` does.

### Migration from 0.5.0

- Run `npx @guidobuilds/forge-ai update` to install `forge-worker-leaf` and refresh coordinator artifacts. Requires Claude Code **v2.1.172+** for structural sub-delegation on Claude.

## [0.5.0] - 2026-06-20

### Added

- **Grok Build (`--platform grok`) as a first-class target.** `forge`, `forge-grill`, and `using-forge` install as Grok skills under `.grok/skills/<name>/SKILL.md`; `forge-worker` and `forge-adversary` install as Grok subagents under `.grok/agents/<name>.md`. Grok's built-in tool IDs (`run_terminal_cmd`, `grep_search`, `search_replace`, etc.) are used in the worker and adversary toolsets, replacing the Claude-specific names. Included in `--platform all`. Grok Build v0.2.56+ required.

### Changed

- **Orchestrator route announcement**: before the first dispatch, the orchestrator now states the chosen route to the user — work types joined by arrows (e.g. `build -> verify`, `inspect -> build -> verify`, `inspect -> design -> plan -> build -> verify`), whether a `forge-grill` pass runs before build and an independent verify or `forge-adversary` gate runs after, and one clause on why it is the lightest safe route. Re-announced only when the route changes materially mid-flight.
- **Proactive `forge-grill`**: the orchestrator now runs `forge-grill` proactively before build for non-trivial, risk-bearing, or multi-step work with unresolved assumptions. Previously grill was effectively opt-in (user-triggered via `/forge-grill`). Trivial, surgical, and read-only work still skips grill.

### Migration from 0.4.0

- Run `npx @guidobuilds/forge-ai update` to add the new `forge-grill` and `using-forge` prompt changes and the Grok Build artifacts. No breaking changes to the CLI, state files, or existing Claude/OpenCode/Codex installs.

## [0.4.0] - 2026-06-16

### Added

- **Adaptive `.forge/<feature-slug>/` state model** for the orchestration harness, sized to task complexity. Trivial work stays on the `build -> verify` path with no artifacts; non-trivial or multi-session work gains a structured state ledger. Documented in `using-forge` (routing tiers + triggers) and `forge-worker` (schema + templates). No distribution-engine change — the state files are runtime-generated by the worker.
- **`feature-list.json` feature-list primitive**: the unit-of-work ledger where each feature carries the triple `behavior` + `verification` (a runnable command) + `state` (`not_started | active | blocked | passing`), plus `evidence` and `dependencies`.
- **Definition of Done with verification-evidence gating**: a feature reaches `passing` only after its verification command was actually run and recorded in `verification.md`; never on assertion alone.
- **Independent verification**: for non-trivial work the builder may not self-certify; the orchestrator dispatches a separate `forge-worker` verify run that re-runs the checks and flips state.
- **`forge-adversary` agent — dedicated post-build red-team gate.** A new subagent (`kind: agent`; OpenCode subagent, Claude agent) the orchestrator dispatches *after* build to break a worker's output across four lenses (logical/requirements, technical/runtime, security, performance/scale). It writes reproductions under `.forge/<slug>/adversary/`, records every attempt in `verification.md`, and gates the Definition of Done — a confirmed, reproducible break moves the feature to `blocked`; it never edits the implementation under test. Reports `WORK_TYPE: verify`, so the worker contract is unchanged. Complements `forge-grill` (which grills plans/designs *before* build). `forge`, `using-forge`, and `forge-worker` updated to dispatch it for risk-bearing work.
- **Persisted handoff/progress**: `progress.md` and `session-handoff.md` templates for cross-session continuity, created adaptively when work spans sessions or blocks.
- `forge-ai self-update` command. Detects how the CLI is installed (pnpm global, npm global, Homebrew npm, npx, or unknown) and runs the right update command with the right flags (`--prefer-online` for pnpm to sidestep its metadata cache). After updating the binary it automatically runs `forge-ai update` to refresh the spec kit. Flags: `--to <version>` to pin a specific version, `--dry-run` to preview, `--skip-spec-update` to only bump the CLI.
- Background version check on every interactive run. Calls the npm registry (with 1.5s timeout, cached for 1h at `~/.forge-ai/version-check.json`) and prints `forge-ai vX.Y.Z (vA.B.C available — run \`forge-ai self-update\` to upgrade)` when a newer version exists. Silent on failure; never blocks the command.
- `--no-update-check` CLI flag and `FORGE_NO_UPDATE_CHECK=1` env var to opt out of the version check. Also auto-skipped in CI (`CI=true`) and non-interactive runs.
- README "How to Use" section explaining how to invoke Forge per platform: `/forge` skill on Claude Code (with `forge-worker` as a delegated subagent), `forge` primary agent on OpenCode, and the partial `.toml` agents on Codex — including the Claude advisory-vs-OpenCode-enforced trade-off.
- **Feedback ratchet — `.forge/lessons.md`**: a project-scoped, topic-keyed lessons file the worker proactively appends to after each run (decision / non-obvious fix / convention / failure). Reusing a topic-key updates an existing lesson instead of creating a contradictory duplicate, so the harness compounds across sessions instead of repeating mistakes.
- **Bootstrap repo-facts — `.forge/repo-facts.md`**: a one-time `inspect`-written standing spec (stack, build/test/lint commands, conventions, hard constraints) the worker rereads each dispatch, paying the intent/reconstruction cost once.
- **Closure + cross-task index — `.forge/index.md` and `.forge/_archive/`**: on `passing`, the verify dispatch flushes lessons and appends a one-line ledger entry; completed slugs may be archived. Each feature carries a falsifiable `archiveWhen` condition set at creation.
- **Effort routing**: the orchestrator now states an effort level per worker dispatch (low for `inspect`/`verify`/`operate`/routine `build`, medium for most `build`/`plan`, high for `design`/synthesis/novel work) — match effort to difficulty rather than defaulting high.
- **Inline-vs-delegate threshold**: the orchestrator handles inline only a 1-3 file read / mechanical write / git status, and delegates at 4+ files, multi-file writes, or running tests/builds/installs — keeping the thread thin (summaries, not implementations).
- **Optional hooks pack** (README): an opt-in Claude Code `settings.json` snippet (Stop + PostToolUse) to *enforce* the verification gate mechanically for unattended runs — kept thin and optional, since strong models honor the gate from the operating model alone.
- **Harness-content validation**: `validate`/`install` emit a `BODY_OVER_BUDGET` info diagnostic when an artifact body exceeds its soft line budget (keep always-loaded files small). Never an error; does not block installs.

### Changed

- **Independent verification is now adversarial.** The separate `forge-worker` verify dispatch tries to *disprove* "done" rather than confirm it: it refutes risk-bearing features across up to three distinct lenses and keeps `passing` only if at least two fail to refute; confirms the check was not weakened, deleted, skipped, or stubbed and that its output exercises the named `behavior`; logs refuted/uncertain candidates instead of dropping them silently; and escalates instead of looping when the same failure recurs. The Definition of Done in `using-forge` and the verify/build modes in `forge-worker` are updated to match; `feature-list.json` gains an `archiveWhen` field.

### Migration from 0.3.0

- Run `npx @guidobuilds/forge-ai update` (not `install`) to add the new `forge-adversary` agent and refresh the `forge`, `using-forge`, and `forge-worker` artifacts to the adversarial-verification operating model. Local edits to managed files are backed up automatically to `~/.forge-ai/backups/`.
- No breaking changes to the CLI or distribution layout. The `.forge/<feature-slug>/` state files (`feature-list.json`, `verification.md`, `lessons.md`, `repo-facts.md`, `index.md`, handoff/progress) are runtime-generated by the worker — nothing to migrate by hand.
- If you installed the CLI globally, `forge-ai self-update` (new in 0.4.0) bumps the binary and then refreshes the spec kit for you.

## [0.3.0] - 2026-05-15

### Added

- Unified canonical **artifact** model: all sources live under `artifacts/<name>/<name>.md` and declare `kind: agent | skill` in frontmatter. Each per-platform block can override `kind`, so one artifact renders as an agent on one platform and a skill on another.
- `forge` orchestrator installs as a Claude Code **skill** (`/forge`) on Claude Code, while remaining a primary agent on OpenCode and Codex. This fixes the previous setup where `forge` was installed as a Claude subagent and could not delegate to `forge-worker` (Claude subagents cannot call `Task`).
- Installer **classifies each destination** as one of `new`, `managed-unmodified`, `managed-modified`, or `foreign`, and prints the status next to each file (`[refresh]`, `[overwrite, backup -> …]`, `[foreign overwrite]`, `[new]`).
- **Automatic backups** of user-edited Forge files before overwrite or prune, stored under `~/.forge-ai/backups/<scope>/<ISO-timestamp>/<relative-path>`. A single timestamp directory groups all backups from one run.
- **Combined confirmation prompt** in interactive mode listing every file that needs the user's decision (edited overwrites, edited deletions, foreign overwrites) with the destination backup directory.
- Non-interactive installs refuse with exit code 1 when there are edited or foreign files and neither `--yes` nor `--force` is set, instead of silently overwriting.
- New diagnostic codes: `MANAGED_FILE_OVERWRITE`, `FOREIGN_FILE_OVERWRITE`, `MISSING_KIND`, `INVALID_KIND`, `INVALID_PLATFORM_KIND`, `OPENCODE_MODE_ON_SKILL`, `SUPPORT_FILES_NOT_COPIED`.
- Claude tool and model validation (`src/adapters/claude-known.ts`): unknown tools/models in agent frontmatter emit warnings instead of being silently accepted.
- Skill source directories now allow sibling files (groundwork for future support-file bundling); detected files emit an `info` diagnostic noting that copying is not yet implemented.

### Changed

- Source layout: `agents/` and `skills/` directories are gone; everything moved to `artifacts/<name>/<name>.md`.
- `forge-worker` agent and `forge-worker` skill (previously two files with the same name in separate namespaces) merged into a **single** `forge-worker` artifact rendered as a subagent on every platform. The artificial "thin agent loads a skill" indirection is removed.
- `package.json` `files` now ships `artifacts/` instead of `agents/` + `skills/`.
- Refreshing a managed-unmodified file is **silent** — no warning emitted. Previously every existing destination produced an indiscriminate `OVERWRITE_FORCED`.
- Stale-managed files the user edited are now **backed up and deleted** during `update` (when `--yes`/`--force`); previously they were left on disk with a `CHECKSUM_MISMATCH` warning. Interactive runs prompt before backing up + deleting.
- OpenCode `permissions` keys switched from boolean (`true`/`false`) to explicit strings (`allow`/`deny`); orchestrator now explicitly denies file/code operations.
- Adapters consume a unified `CanonicalArtifact` type (with `body` field) instead of separate `CanonicalAgent`/`CanonicalSkill` types.
- Frontmatter parsing now uses the `yaml` library (replaces the hand-rolled parser), with stricter spec compliance and better edge-case handling (colons in descriptions, horizontal rules in bodies, BOM, CRLF).
- Claude agent `tools` and skill `allowed-tools` are emitted as comma-separated strings (matches Claude Code's native format).
- Development tooling migrated from npm to **pnpm**: `packageManager: "pnpm@11.1.1"` pinned via Corepack (no global install needed); `pnpm.onlyBuiltDependencies: []` allowlist is explicit so postinstall script blocking is documented behavior. The published package is unaffected — consumers still install via `npx`.

### Removed

- `CanonicalAgent` and `CanonicalSkill` types (replaced by `CanonicalArtifact`).
- `agents/` and `skills/` source directories.
- `DESTINATION_EXISTS` error and `OVERWRITE_FORCED` warning (replaced by status-aware `MANAGED_FILE_OVERWRITE` and `FOREIGN_FILE_OVERWRITE`).
- `CHECKSUM_MISMATCH` warning during prune (the file is now backed up and deleted on consent).
- `package-lock.json` (replaced by `pnpm-lock.yaml`).

### Fixed

- `forge` orchestrator deployment to Claude Code now actually works: it is installed as a `/forge` skill in the main thread, which retains the `Task` tool and can delegate to the `forge-worker` subagent. The previous subagent install was inert because Claude subagents cannot call `Task`.
- Installer no longer raises spurious overwrite warnings for files Forge installed itself and that have not been edited.

### Security

- Migrated the development workflow to pnpm. pnpm 10+ **blocks postinstall scripts by default** (`onlyBuiltDependencies` allowlist), enforces strict `node_modules` (no phantom dependencies), and uses an auditable text lockfile (`pnpm-lock.yaml`). The npm registry is the same, but install-time defaults are hardened.
- User edits to Forge-managed files are **always backed up** before being overwritten or deleted, eliminating silent data loss when running `update` against a customized install.

### Migration from 0.2.0

- Run `npx @guidobuilds/forge-ai update` (not `install`) after upgrading. `update` prunes the now-orphaned `.claude/agents/forge.md` and the old standalone `forge-worker` skill from the previous layout. Local edits to any of those files are backed up automatically to `~/.forge-ai/backups/`.
- `install` (without `update`) will leave the orphaned files on disk. They are harmless but unmanaged.
