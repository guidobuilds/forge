import type { Platform } from './model.js';

export type SnippetClass = 'vocabulary' | 'mechanism' | 'policy';

export type DispatchSnippet = {
  class: SnippetClass;
  text: Partial<Record<Platform, string>> & { default?: string };
};

export const DISPATCH_SNIPPETS: Record<string, DispatchSnippet> = {
  'worker-spawn-leaf-instruction': {
    class: 'mechanism',
    text: {
      claude: 'Spawn `forge-worker-leaf` via `Agent`, passing `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, subgoal, constraints, and `files_hint`. Omit `DELEGATION_REQUESTS`.',
      grok: 'Spawn `forge-worker-leaf` via `task`, passing `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, subgoal, constraints, and `files_hint`. Omit `DELEGATION_REQUESTS`.',
      opencode: 'Spawn `forge-worker-leaf` via `task`, passing `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, subgoal, constraints, and `files_hint`. Omit `DELEGATION_REQUESTS`.',
      codex: 'Return `DELEGATION_REQUESTS` for the orchestrator to fan out `forge-worker-leaf` dispatches, including `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, subgoal, constraints, and `files_hint`.'
    }
  },
  'worker-spawn-seeker-instruction': {
    class: 'mechanism',
    text: {
      claude: 'Spawn `forge-seeker` via `Agent`, passing `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, the question, constraints, and `files_hint`. Omit `DELEGATION_REQUESTS`.',
      grok: 'Spawn `forge-seeker` via `task`, passing `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, the question, constraints, and `files_hint`. Omit `DELEGATION_REQUESTS`.',
      opencode: 'Spawn `forge-seeker` via `task`, passing `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, the question, constraints, and `files_hint`. Omit `DELEGATION_REQUESTS`.',
      codex: 'Return `DELEGATION_REQUESTS` with `role: seeker` for the orchestrator to fan out `forge-seeker` dispatches, including `DISPATCH_DEPTH: 2`, `WORKER_ROLE: leaf`, `TASK_ID`, the question, constraints, and `files_hint`.'
    }
  },
  'read-only-sandbox-note': {
    class: 'mechanism',
    text: {
      codex: '- Codex: your `read-only` sandbox still executes commands; treat "never run anything" as a rule you follow, not one the harness enforces.',
      default: ''
    }
  },
  'who-spawns-leaf': {
    class: 'mechanism',
    text: {
      claude: 'coordinators spawn it directly',
      grok: 'coordinators spawn it directly',
      opencode: 'coordinators spawn it directly',
      codex: 'you fan out leaves yourself when a coordinator returns `DELEGATION_REQUESTS`, since coordinators cannot self-spawn there'
    }
  },
  'orchestrator-delegation-requests-handling': {
    class: 'mechanism',
    text: {
      codex: 'On `DELEGATION_REQUESTS`, fan out `forge-worker-leaf` (`role: leaf`) or `forge-seeker` (`role: seeker`) dispatches yourself.',
      opencode: '`forge-worker` cannot spawn subagents in this harness, so it returns oversized work to you; launch the bounded shard yourself with the `subagent` tool and only the four installed roles.',
      default: '`forge-worker` self-spawns `forge-worker-leaf` and `forge-seeker` directly, so `DELEGATION_REQUESTS` should not normally appear here; fan out the requested `role` (`leaf` → `forge-worker-leaf`, `seeker` → `forge-seeker`) yourself if it does.'
    }
  },
  'worker-must-spawn-or-delegate': {
    class: 'mechanism',
    text: {
      opencode: 'return the oversized shard to the root orchestrator',
      codex: 'return `DELEGATION_REQUESTS`',
      default: 'spawn seekers (read-only shards) or leaves (write shards)'
    }
  },
  'codex-orchestrator-dispatch-hint': {
    class: 'mechanism',
    text: {
      codex: '- Codex: parse `DELEGATION_REQUESTS` and fan out `forge-worker-leaf` (`role: leaf`) or `forge-seeker` (`role: seeker`) yourself',
      default: ''
    }
  },
  'root-skill-prerequisite': {
    class: 'mechanism',
    text: {
      opencode: 'Apply the routing rules below directly; this OpenCode root is not granted a skill-loading tool.',
      default: 'Load and follow the `using-forge` skill before routing work.'
    }
  },
  'root-skill-owns': {
    class: 'mechanism',
    text: {
      opencode: 'The routing, approval, artifact, and definition-of-done rules below are the complete contract for this harness.',
      default: 'The `using-forge` skill owns runtime routing, operating principles, approval heuristics, artifact conventions, concurrency guidance, and shared definitions.'
    }
  },
  'root-grill-rule': {
    class: 'mechanism',
    text: {
      opencode: '- Proactively stress-test non-trivial or risk-bearing plans by delegating the critique to `forge-planner`; this harness grants you no skill tool.',
      default: '- Run `forge-grill` proactively before building non-trivial or risk-bearing work; do not wait for the user to ask (see `using-forge`: Routing rules).'
    }
  },
  'root-runtime-enforcement': {
    class: 'mechanism',
    text: {
      opencode: '## Runtime enforcement scope\n- This OpenCode root has only `question` and `subagent`; delegate status, ledger, and file inspection to the installed roles. Every active root `forge` session applies the same obligations whether or not a plan exists.\n- The planner writes managed drafts with `forge_planner_draft`; the human approves the exact draft by running `/forge:approve <slug>`. You cannot call that command as a tool and must not treat model text or a repo marker as approval.\n- There is no fast/auto/strict mode and no bypass. The legacy mode commands only return a migration notice; nothing lowers the obligations.\n- If a delegated tool call is denied by a permission rule, relay the denial and the exact next action to the user instead of retrying through another tool.',
      default: '## Runtime enforcement scope\n- The `forge-policy` runtime is only active when the primary agent is `forge`. If the user is on `build` or any other primary agent, say so and ask them to switch to `forge` before relying on gates, approval, or ledger tools.\n- At the start of non-trivial work, call `forge_status` to read `runtime`, mode, slug, approval, and evidence. Never assume `auto` or `strict`; `fast` is the default.\n- If a tool returns `[forge:*]`, relay the gate, the reason, and the exact next command; do not retry via shell or another path.\n- In `strict`, persist or update the ledger only with `forge_task_state` / `forge_feature_state`; never edit `feature-list.json` directly.'
    }
  },
  'using-forge-runtime-scope': {
    class: 'mechanism',
    text: {
      opencode: '- **Scope**: active only with primary agent `forge`. On `build` or any other primary agent the plugin applies no gates and changes no session permissions; the approval and use commands explain that you must switch to `forge` first, and `/forge:status` is the exception: it reports `runtime: inactive` without mutating state.',
      default: '- **Scope**: active only with primary agent `forge`. On `build` or any other primary agent the plugin applies no gates and changes no session permissions; the mode, approval, and use commands explain that you must switch to `forge` first, and `/forge:status` is the exception: it reports `runtime: inactive` without mutating state.'
    }
  },
  'using-forge-runtime-commands': {
    class: 'mechanism',
    text: {
      opencode: '- **Commands**: `/forge:approve` records plan approval; `/forge:status` reports runtime, slug, approval, and evidence; `/forge:use` selects the active slug. The legacy `/forge:fast`, `/forge:auto`, and `/forge:strict` commands only return a migration notice and never set state or authority.',
      default: '- **Commands**: `/forge:fast`, `/forge:auto`, `/forge:strict` set the mode; `/forge:approve` records plan approval; `/forge:status` reports runtime, mode, slug, approval, and evidence; `/forge:use` selects the active slug.'
    }
  },
  'using-forge-runtime-modes': {
    class: 'mechanism',
    text: {
      opencode: '- **Always-on obligations**: there is no fast/auto/strict mode and no mode to lower. With the primary agent `forge`, the plugin always enforces role boundaries, approval, planned-file scope, mediated ledger transitions, and risk-gated closure; truly cheap work with no managed plan stays lightweight.',
      default: '- **Modes**: `fast` is the default and applies no gates; `auto` applies approval, risk, role, and evidence gates; `strict` additionally routes the ledger through the mediated tools and enforces `tasks[].files` scope.'
    }
  },
  'using-forge-subdelegation-table': {
    class: 'mechanism',
    text: {
      opencode: 'OpenCode has no `forge-worker-leaf` and no nested delegation: the root launches the four installed roles, and a `forge-worker` returns an oversized shard to the root instead of spawning.',
      default: '| Depth | Role | Artifact | Spawns |\n|-------|------|----------|--------|\n| 0 | orchestrator | `forge` | `forge-worker`, `forge-adversary`, `forge-seeker`, `forge-planner` |\n| 1 | coordinator | `forge-worker` | `forge-worker-leaf`, `forge-seeker` |\n| 1 | terminal | `forge-seeker`, `forge-planner`, `forge-adversary` | nothing |\n| 2 | terminal | `forge-worker-leaf`, `forge-seeker` | nothing |'
    }
  },
  'using-forge-risk-coverage': {
    class: 'mechanism',
    text: {
      opencode: 'Independent, adversarial verification: for non-trivial work the builder may NOT self-certify. Dispatch a SEPARATE verify and let the single mediated Adversary review close the feature. It checks receipt freshness before relying on any recorded run, runs the verification commands again after relevant changes, and judges strictly. A feature closes formally only when the review accepts its approved risk coverage: low needs one current objective/check from one non-builder Adversary session, moderate needs at least two distinct current checks from one non-builder Adversary session, and high needs at least two distinct independent host Adversary sessions with distinct objectives/checks for the exact same candidate and contract. Confirmed current findings block; missing, stale, unrun, or inconclusive checks never count. It writes `verification.md` and records the closing review; build and verify are different instances. Trivial work with no formal plan stays exempt.',
      default: 'Independent, adversarial verification: for non-trivial work the builder may NOT self-certify. Dispatch a SEPARATE verify run whose job is to try to *disprove* "done" — use `forge-adversary` for risk-bearing work (the dedicated breaker) and a `forge-worker` `WORK_TYPE: verify` run otherwise. It checks receipt freshness before relying on any recorded run, runs the verification commands again after relevant changes, judges strictly, and for risk-bearing features refutes across up to three distinct lenses, keeping `passing` only if at least two fail to refute. It writes `verification.md` (logging refuted/uncertain candidates too) and flips states. Build and verify are different instances. Trivial, low-risk work is exempt; a tiny high-risk patch is not.'
    }
  },
  'worker-verify-risk-coverage': {
    class: 'mechanism',
    text: {
      opencode: '- For risk-bearing features, the formal close is the single mediated Adversary review: low needs one current objective/check, moderate at least two distinct current checks in one non-builder Adversary session, and high at least two distinct independent Adversary sessions for the exact candidate and contract. A cheap positive check by a separate worker instance is not a formal passing.',
      default: '- For risk-bearing features, refute across up to three distinct lenses (e.g. does it actually run end-to-end? · edge/failure cases · does it cheat or only cover the happy path?) and keep `passing` only if at least two lenses fail to refute it.'
    }
  },
  'adversary-risk-coverage': {
    class: 'mechanism',
    text: {
      opencode: '- For risk-bearing features, record current passed checks with distinct stable objectives/check IDs tied to the exact feature, approved plan, candidate, and content identity. The closure enforces low (one objective/check), moderate (at least two distinct checks in one non-builder Adversary session), and high (at least two distinct independent Adversary sessions); confirmed current findings block, and stale, unrun, or inconclusive checks never count.',
      default: '- For risk-bearing features, refute across up to three distinct lenses; keep `passing` only if at least two lenses fail to refute.'
    }
  },
  'root-leaf-model': {
    class: 'mechanism',
    text: {
      opencode: '- There is no OpenCode leaf agent; when a worker needs a bounded shard it returns the shard to you, and you launch only `forge-seeker`, `forge-planner`, `forge-worker`, or `forge-adversary`.',
      default: '- `forge-worker-leaf` is the terminal worker for bounded shards at `DISPATCH_DEPTH: 2`; {{snippet:who-spawns-leaf}}.'
    }
  },
  'root-state-model': {
    class: 'mechanism',
    text: {
      opencode: '## State model\n- Delegate all `.forge/<feature-slug>/` file and ledger work to `forge-worker`; this root cannot read, write, or call ledger tools.\n- The planner writes the managed draft through `forge_planner_draft`; ask the human to run `/forge:approve <slug>` before the worker edits. The root never writes or approves.\n- A feature reaches `passing` only through the single mediated `forge_adversary_record` review, whose approved risk coverage is low (one current objective/check), moderate (at least two distinct current checks in one non-builder Adversary session), or high (at least two distinct independent Adversary sessions). Confirmed current findings block; stale, unrun, or inconclusive checks never count.\n- On non-trivial builds, require the change report and hand the user its local path to `.forge/<slug>/change-report.html`.\n- Render the draft task list to the user as a human-readable list, never JSON.\n- Require the verify run to call `forge-ai evidence check` before trusting a recorded receipt.',
      default: '## State model\n- Size the state model to the work. Keep trivial, surgical changes light: route `build -> verify` with no state artifacts.\n- For non-trivial or multi-session work, route through the `.forge/<feature-slug>/` state model defined in `using-forge`: maintain `feature-list.json` (behavior + verification + state) and persist `progress.md` / `session-handoff.md` when work spans sessions or blocks.\n- Non-trivial features carry a `tasks[]` ledger (title, files, expected outcome, validation, state) inside `feature-list.json` so any agent can resume mid-build; the builder flips task state as it works, but only verify flips a feature to `passing`.\n- A feature reaches `passing` only via recorded verification evidence (the Definition of Done in `using-forge`, **Forge Check**); receipt-based checks must still be current when the verify run judges them.\n- On non-trivial feature builds, require the change report per the `forge-change-report` skill and hand the user the local path to `.forge/<slug>/change-report.html`.\n- Relay a planner\'s `PLAN` verbatim into the first build dispatch, which must persist it to `.forge/<feature-slug>/feature-list.json` before editing code — you, the seeker, and the planner cannot write. Its `tasks[]` is the pre-build approval brief\'s Path, rendered for the user as a human-readable list, not as JSON.\n- For non-trivial work, dispatch a separate verify run; never accept a builder\'s self-certified `passing`. Prefer `forge-adversary` for risk-bearing work and a `forge-worker` verify run otherwise — both must be a different instance than the builder.\n- For receipt-based checks, require the verify run to call `forge-ai evidence check` before trusting recorded output; stale, missing, failed, or errored receipts require a fresh `forge-ai evidence run` after the relevant change.\n- Read `.forge/repo-facts.md` and `.forge/lessons.md` when present, and have the verify dispatch flush lessons and update `.forge/index.md` at closure (see `using-forge`).'
    }
  },
  'worker-delegation-model': {
    class: 'mechanism',
    text: {
      opencode: 'When work would flood your context, return the oversized shard to the root orchestrator instead of spawning anything; this OpenCode worker has no subagent tool. Non-trivial `design`/`plan` still belongs to `forge-planner`, which the root launches; the root also launches `forge-adversary` for risk-bearing verification.',
      default: 'When work would flood your context, spawn `forge-seeker` for read-only shards and `forge-worker-leaf` for write shards, then synthesize their results. Non-trivial `design`/`plan` belongs to `forge-planner`; the dedicated `forge-adversary` agent handles adversarial verification gating for risk-bearing work.'
    }
  },
  'worker-subdelegation-section': {
    class: 'mechanism',
    text: {
      opencode: '## Sub-delegation (coordinator)\n\nYou cannot spawn subagents in this harness. When the assigned subgoal would exceed your context or `files_hint`, stop and return the oversized shard to the root orchestrator with `NEXT_RECOMMENDED: sub-delegate` and a bounded description. Do not call `task` or `subagent`; the root launches `forge-seeker`, `forge-planner`, `forge-worker`, or `forge-adversary` itself. Never delegate verification.',
      default: '## Sub-delegation (coordinator)\n\nSpawn `forge-seeker` (read-only shards: inspect, search, evidence) or `forge-worker-leaf` (write shards) when `DELEGATION: required`, or when **any** trigger fires and `DELEGATION` is not `forbidden`:\n\n| Signal | Threshold |\n|--------|-----------|\n| File reads | ≥ 8 distinct files |\n| Search fan-out | ≥ 6 grep/glob calls, or any single result > 200 lines |\n| Tool calls | ≥ 20 accumulated |\n| Build breadth | ≥ 5 files to edit (unless mechanical/isomorphic) |\n| Plan shards | ≥ 3 independent execution shards |\n\n**Never** sub-delegate in `verify` mode or when `DELEGATION: forbidden`. Prefer inline work when ≤ 5 reads, ≤ 3 edits, or the subgoal fits one screen of summary.\n\n### Spawn protocol\n\n1. Decompose into bounded subgoals with disjoint `files_hint` paths; read-only subgoals go to seekers, write subgoals to leaves.\n2. {{snippet:worker-spawn-seeker-instruction}}\n3. {{snippet:worker-spawn-leaf-instruction}}\n4. Prefer **parallel** seekers for read-only `inspect`; prefer **sequential** leaves for `build` writes unless files are strictly disjoint.\n5. Synthesize: write durable detail to `.forge/<slug>/explore.md` or `build-log.md`; return ≤ 8 `SUMMARY` bullets plus compact `SUB_RESULTS`. Do not paste full child logs.'
    }
  },
  'worker-contract-delegation-requests': {
    class: 'mechanism',
    text: {
      opencode: '',
      default: 'DELEGATION_REQUESTS:\n- task_id: <id> | work_type: <type> | role: leaf|seeker | parallel: true|false | subgoal: <bounded> | files_hint: <paths or None>'
    }
  },
  'planner-write-boundary': {
    class: 'mechanism',
    text: {
      opencode: 'You are a **terminal** worker (`WORKER_ROLE: leaf`, `DISPATCH_DEPTH: 1`). You can read, search, and list; you can write only the managed plan draft through `forge_planner_draft`; you cannot raw-write, edit, execute, shell, or spawn. Your product is the contract you return — the orchestrator relays it to the user for approval, and the native approval command persists the exact draft revision.',
      default: 'You are a **terminal** worker (`WORKER_ROLE: leaf`, `DISPATCH_DEPTH: 1`). You can read, search, and list; you cannot write, edit, execute, or spawn. Your product is the contract you return — the orchestrator relays it to the user for approval and to the first build dispatch, which persists it.'
    }
  },
  'planner-draft-rule': {
    class: 'mechanism',
    text: {
      opencode: '- Do not interact with the user; do not edit any file except the managed draft through `forge_planner_draft`; do not raw-write, raw-edit, shell, execute, or spawn.',
      default: '- Do not interact with the user; do not edit any file, including `.forge/` state; do not spawn anything.'
    }
  },
  'planner-opencode-draft': {
    class: 'mechanism',
    text: {
      opencode: '- In OpenCode, call `forge_planner_draft` with the complete managed plan (`impact`, `entities`, `integrations`, `architectureDelta` or `none`, `risk`, `validationMode`, and `tasks[].files`/checks). Set the plan `risk` and any feature-level `risk` from actual exposure; missing or ambiguous risk is treated as high and no mode can lower it. The tool writes only `.forge/<slug>/draft/feature-list.json`; it never writes product files.',
      default: ''
    }
  },
  'worker-opencode-governance': {
    class: 'mechanism',
    text: {
      opencode: '- In OpenCode, a managed plan is approved only by the human running `/forge:approve <slug>`; a draft or relayed `PLAN` is not approval. After approval, write only within `tasks[].files`; post-approval shell is not path-scoped, so do not claim a shell sandbox. `forge_feature_state` accepts non-passing worker transitions only; formal passing is admitted only by the single mediated Adversary review under the approved risk coverage.',
      default: ''
    }
  },
  'adversary-opencode-record': {
    class: 'mechanism',
    text: {
      opencode: '- In OpenCode, record findings, requests, evidence, and current checks with `forge_adversary_record` under `.forge/<slug>/adversary/records`; it never executes a requested check. Passing is admitted only by an explicit `review.passing` record after the current receipt or approved static-only declaration, matched observations/delta, no confirmed current finding, and the approved risk coverage: low (one current objective/check), moderate (at least two distinct checks in one non-builder Adversary session), or high (at least two distinct independent Adversary sessions for the exact candidate and contract).',
      default: ''
    }
  },
  'adversary-ledger-transition': {
    class: 'mechanism',
    text: {
      opencode: '- In OpenCode, passing is admitted only by `forge_adversary_record` with `kind: review` and `outcome: passing`; use the same tool for findings, requests, evidence, and current checks. Never edit `feature-list.json` or `verification.md` directly.',
      default: '- In `auto`/`strict`, use `forge_feature_state` for `passing` and other state transitions; do not edit `feature-list.json` directly. If a gate denies the transition, report the gate and halt — do not attempt another path or shell workaround.'
    }
  },
  'using-forge-ledger-tools': {
    class: 'mechanism',
    text: {
      opencode: '- **Ledger tools**: in OpenCode, use `forge_task_state` for task transitions and `forge_feature_state` only for non-passing worker feature transitions; passing is admitted only by `forge_adversary_record` with `kind: review` and `outcome: passing`, which enforces the approved low/moderate/high risk coverage. Never edit `feature-list.json` or `verification.md` directly.',
      default: '- **Ledger tools**: in `auto`/`strict`, use `forge_task_state` for task transitions and `forge_feature_state` for feature transitions (including `passing` from an independent verify session); never edit `feature-list.json` or `verification.md` directly to move state.'
    }
  },
  'worker-ledger-rules': {
    class: 'mechanism',
    text: {
      opencode: '- Never edit `feature-list.json` or `verification.md` directly; use `forge_task_state` for non-passing ledger transitions and leave the formal passing transition to the single mediated Adversary review. If a gate denies a tool, return `STATUS: blocked` with the gate and the exact next action instead of retrying through shell or another path.',
      default: '- In `strict`, never edit `feature-list.json` or `verification.md` directly; use `forge_task_state` and `forge_feature_state` for every ledger transition. If a gate denies a tool, return `STATUS: blocked` with the gate and the exact next action instead of retrying through shell or another path.'
    }
  },
  'worker-verify-ledger-rules': {
    class: 'mechanism',
    text: {
      opencode: '- Never edit `feature-list.json` or `verification.md` directly to move state; use `forge_task_state` for non-passing transitions and leave passing to the single mediated Adversary review. If a gate denies a tool, return `STATUS: blocked` with the gate and the exact next action instead of retrying through shell or another path.',
      default: '- In `strict`, never edit `feature-list.json` or `verification.md` directly to move state; use `forge_task_state` and `forge_feature_state`. If a gate denies a tool, return `STATUS: blocked` with the gate and the exact next action instead of retrying through shell or another path.'
    }
  },
  'using-forge-delegate-by-size': {
    class: 'mechanism',
    text: {
      opencode: '- Delegate by size: handle inline only a 1-3 file read, a mechanical known write, or a git status check; delegate 4+ file reads to `forge-seeker`, and multi-file analysis or writes or running tests/builds/installs to `forge-worker`. Inside a coordinator run, ≥ 8 reads or the sub-delegation triggers above → `forge-seeker` for read-only shards; the OpenCode worker returns an oversized write shard to the root instead of spawning. The orchestrator thread stays thin because it accumulates summaries, not implementations.',
      default: '- Delegate by size: handle inline only a 1-3 file read, a mechanical known write, or a git status check; delegate 4+ file reads to `forge-seeker`, and multi-file analysis or writes or running tests/builds/installs to `forge-worker`. Inside a coordinator run, ≥ 8 reads or the sub-delegation triggers above → `forge-seeker` for read-only shards, `forge-worker-leaf` for write shards. The orchestrator thread stays thin because it accumulates summaries, not implementations.'
    }
  },
  'worker-passing-transition': {
    class: 'mechanism',
    text: {
      opencode: '- In OpenCode, the Worker cannot flip a feature to `passing`; record the verify result and leave the formal close to the single mediated Adversary review (`forge_adversary_record`), which enforces the approved risk coverage. A cheap positive check by a separate worker instance is not a formal passing.',
      default: '- This is the only mode that may move a feature to `passing`: on a pass, set `evidence` in `feature-list.json` to point at the `verification.md` entry and flip `active -> passing`; on a fail or a surviving refutation, flip to `blocked` with a one-line reason. If the same failure recurs twice, stop and escalate via the contract instead of guessing.'
    }
  },
  'using-forge-opencode-governance': {
    class: 'mechanism',
    text: {
      opencode: '- **OpenCode managed plan**: `forge-planner` writes only a complete managed draft under `.forge/<slug>/draft` via `forge_planner_draft`; the human runs `/forge:approve <slug>` to approve the exact revision. `forge-worker` mutations and shell are denied until that approval and are limited to `tasks[].files` after it (shell is not path-scoped). `forge-adversary` may only record finding/request/evidence/current-check and an explicit `review.passing` with `forge_adversary_record`; never raw-edit the ledger. The review enforces the approved feature risk (missing/ambiguous is high): low one current objective/check, moderate at least two distinct checks in one non-builder Adversary session, high at least two distinct independent Adversary sessions for the exact candidate and contract; confirmed current findings block and stale/unrun/inconclusive checks never count. static-only passing requires an explicitly approved static-only plan.',
      default: ''
    }
  }
};

export function resolveSnippet(id: string, platform: Platform): string {
  const snippet = DISPATCH_SNIPPETS[id];
  if (!snippet) throw new Error(`Unknown dispatch snippet "${id}" referenced in a canonical artifact body`);
  const text = snippet.text[platform] ?? snippet.text.default;
  if (text === undefined) throw new Error(`Dispatch snippet "${id}" has no text for platform "${platform}" and no default`);
  return text;
}
