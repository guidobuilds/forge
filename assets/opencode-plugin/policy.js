import { createHash } from "node:crypto";
import path from "node:path";

export const MODES = Object.freeze(["fast", "auto", "strict"]);
export const DEFAULT_MODE = "fast";
export const MUTATING_TOOLS = new Set(["edit", "write", "patch", "shell"]);
export const FILE_MUTATING_TOOLS = new Set(["edit", "write", "patch"]);
export const READ_ONLY_AGENTS = new Set(["forge", "forge-seeker", "forge-planner"]);
export const BUILDER_AGENTS = new Set(["forge-worker", "forge-worker-leaf"]);
export const VERIFIER_AGENTS = new Set(["forge-adversary"]);
export const SPAWN_AGENTS = new Set(["forge", "forge-worker"]);

export const CRITICAL_PATHS = Object.freeze([
  /(^|\/)auth(\/|$)/,
  /(^|\/)security(\/|$)/,
  /(^|\/)payments?(\/|$)/,
  /(^|\/)permissions?(\/|$)/,
  /(^|\/)secrets?(\/|$)/,
  /(^|\/)credentials?(\/|$)/,
  /(^|\/)tokens?(\/|$)/,
  /(^|\/)polic(?:y|ies)(\/|$)/,
  /(^|\/)migrations?(\/|$)/,
  /(^|\/)infra(\/|$)/,
  /(^|\/)\.github\/workflows(\/|$)/,
  /(^|\/)Dockerfile$/,
]);

export const ELEVATED_PATHS = Object.freeze([
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|Cargo\.lock|go\.sum)$/,
  /(^|\/)(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|requirements(?:-[^/]*)?\.txt)$/,
  /(^|\/)(tsconfig(?:\.[^/]*)?\.json|vite\.config\.[^/]+|webpack\.config\.[^/]+)$/,
  /(^|\/)(deploy|release|publish)(\/|$)/,
]);

export const DELIVERY_PATTERNS = Object.freeze([
  /\bgit\s+push\b/,
  /\bgit\s+tag\b/,
  /\bgh\s+pr\s+create\b/,
  /\bgh\s+release\b/,
  /\bnpm\s+publish\b/,
  /\bpnpm\s+publish\b/,
  /\byarn\s+publish\b/,
  /\bterraform\s+apply\b/,
  /\bkubectl\s+apply\b/,
  /\bdocker\s+push\b/,
]);

export const DESTRUCTIVE_PATTERNS = Object.freeze([
  /\brm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)\b/,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-[a-zA-Z]*f/,
  /\bgit\s+push\s+--force\b/,
  /\bdrop\s+(?:table|database)\b/i,
  /\btruncate\s+table\b/i,
]);

export function isMode(value) {
  return MODES.includes(value);
}

export function normalizeMode(value) {
  return isMode(value) ? value : DEFAULT_MODE;
}

export function isForgePrimary(agent) {
  return agent === "forge";
}

export function normalizePath(value) {
  return String(value ?? "").replaceAll("\\", "/").replace(/^\.\//, "");
}

export function relativeTo(cwd, value) {
  const raw = String(value ?? "");
  if (!raw) return "";
  if (path.isAbsolute(raw)) return normalizePath(path.relative(cwd, raw));
  return normalizePath(raw);
}

export function matchesAny(value, patterns) {
  const target = normalizePath(value);
  return patterns.some((pattern) => pattern.test(target));
}

export function classifyRisk(paths, commands = []) {
  const affected = paths.map(normalizePath);
  if (affected.some((item) => matchesAny(item, CRITICAL_PATHS))) return "critical";
  if (commands.some((item) => matchesAny(item, DESTRUCTIVE_PATTERNS))) return "critical";
  if (affected.some((item) => matchesAny(item, ELEVATED_PATHS))) return "elevated";
  return "normal";
}

export function isDeliveryCommand(resources) {
  return resources.some((resource) => matchesAny(resource, DELIVERY_PATTERNS));
}

export function isDestructiveCommand(resources) {
  return resources.some((resource) => matchesAny(resource, DESTRUCTIVE_PATTERNS));
}

export function writesLedger(command) {
  const writes = /(?:^|[^<])>|>>|\btee\b|\bsed\s+-i\b|\bperl\s+-pi\b/.test(command);
  return writes && /(?:feature-list\.json|verification\.md)/.test(command);
}

export function extractToolPaths(tool, input) {
  if (!input || typeof input !== "object") return [];
  if (typeof input.path === "string") return [input.path];
  if (typeof input.filePath === "string") return [input.filePath];
  if (typeof input.patchText === "string") {
    const paths = [];
    for (const line of input.patchText.split(/\r?\n/)) {
      const match = /^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s+(.+)$/.exec(line.trim());
      if (match) paths.push(match[1].trim());
    }
    return paths;
  }
  if (tool === "shell" && typeof input.workdir === "string") return [];
  return [];
}

export function planFiles(plan) {
  const files = new Set();
  for (const feature of plan?.features ?? []) {
    for (const task of feature?.tasks ?? []) {
      for (const file of task?.files ?? []) {
        const normalized = normalizePath(file);
        if (normalized) files.add(normalized);
      }
    }
  }
  return [...files];
}

export function normalizePlan(plan) {
  const copy = JSON.parse(JSON.stringify(plan ?? {}));
  delete copy.updatedAt;
  for (const feature of copy.features ?? []) {
    delete feature.state;
    delete feature.evidence;
    for (const task of feature.tasks ?? []) {
      delete task.state;
      delete task.notes;
    }
  }
  return copy;
}

export function planHash(plan) {
  return createHash("sha256").update(JSON.stringify(normalizePlan(plan))).digest("hex");
}

export const TASK_STATES = Object.freeze(["not_started", "active", "blocked", "done"]);
export const FEATURE_STATES = Object.freeze(["not_started", "active", "blocked", "passing"]);

export function applyTaskState(plan, featureId, taskId, state) {
  if (!TASK_STATES.includes(state)) return { ok: false, error: `Invalid task state: ${state}` };
  const copy = JSON.parse(JSON.stringify(plan ?? {}));
  const feature = (copy.features ?? []).find((item) => item?.id === featureId);
  if (!feature) return { ok: false, error: `Unknown feature: ${featureId}` };
  const task = (feature.tasks ?? []).find((item) => item?.id === taskId);
  if (!task) return { ok: false, error: `Unknown task: ${taskId}` };
  task.state = state;
  return { ok: true, plan: copy };
}

export function applyFeatureState(plan, featureId, state, evidence) {
  if (!FEATURE_STATES.includes(state)) return { ok: false, error: `Invalid feature state: ${state}` };
  if (state === "passing" && (typeof evidence !== "string" || evidence.trim().length === 0)) {
    return { ok: false, error: "passing requires an evidence pointer" };
  }
  const copy = JSON.parse(JSON.stringify(plan ?? {}));
  const feature = (copy.features ?? []).find((item) => item?.id === featureId);
  if (!feature) return { ok: false, error: `Unknown feature: ${featureId}` };
  feature.state = state;
  if (state === "passing") feature.evidence = evidence.trim();
  return { ok: true, plan: copy };
}

export function sessionPermissionRules(agent, directory) {
  if (agent !== "forge-adversary") return [];
  const forgeRoot = path.join(directory, ".forge");
  return [
    { action: "edit", resource: "*", effect: "deny" },
    { action: "edit", resource: path.join(forgeRoot, "**"), effect: "allow" },
    { action: "edit", resource: forgeRoot, effect: "allow" },
  ];
}

export function isForgePath(value, slug) {
  const target = normalizePath(value);
  const prefix = `.forge/${slug}`;
  return target === prefix || target.startsWith(`${prefix}/`);
}

export function isPlanLedgerPath(value, slug) {
  return normalizePath(value) === `.forge/${slug}/feature-list.json`;
}

export function isVerificationPath(value, slug) {
  return normalizePath(value) === `.forge/${slug}/verification.md`;
}

export function isAdversaryPath(value, slug) {
  return normalizePath(value).startsWith(`.forge/${slug}/adversary/`);
}

function deny(gate, reason, next) {
  return { effect: "deny", gate, reason, next };
}

export function decideTool({ mode, agent, tool, input, cwd, plan, approval, builders = [], sessionID, ledgerExists = false }) {
  if (mode === "fast") return { effect: "allow" };

  const rawPaths = extractToolPaths(tool, input);
  const paths = rawPaths.map((item) => relativeTo(cwd, item));
  const slug = plan?.slug ?? null;
  const ledgerPath = paths.find((item) => /(^|\/)\.forge\/[^/]+\/feature-list\.json$/.test(item));

  if (ledgerPath) {
    const content = String(input?.content ?? input?.newString ?? "");
    const setsPassing = /"state"\s*:\s*"passing"/.test(content);
    if (setsPassing && (!VERIFIER_AGENTS.has(agent) || builders.includes(sessionID))) {
      return deny(
        "self-cert",
        "Only an independent verify session can set a feature to passing.",
        "Use forge_feature_state from a verify session after recording evidence.",
      );
    }
  }

  if (mode === "strict" && ledgerPath && !(tool === "write" && !ledgerExists)) {
    return deny(
      "ledger",
      `Direct writes to ${ledgerPath} are disabled in strict mode.`,
      "Use forge_task_state for tasks and forge_feature_state for feature transitions.",
    );
  }

  if (READ_ONLY_AGENTS.has(agent) && MUTATING_TOOLS.has(tool)) {
    return deny(
      "role",
      `${agent} cannot call ${tool}.`,
      "Return the contract and let the orchestrator or a builder dispatch the work.",
    );
  }

  if (tool === "subagent" && !SPAWN_AGENTS.has(agent)) {
    return deny(
      "role",
      `${agent} cannot spawn subagents.`,
      "Return the contract; the orchestrator or a coordinator dispatches.",
    );
  }

  if (agent === "forge-adversary" && FILE_MUTATING_TOOLS.has(tool) && slug) {
    const outside = paths.filter((item) => !isForgePath(item, slug));
    if (outside.length > 0) {
      return deny(
        "role",
        `forge-adversary cannot edit implementation: ${outside.join(", ")}.`,
        `Write only under .forge/${slug}/ (reproductions, verification.md, feature-list.json).`,
      );
    }
  }

  const command = typeof input?.command === "string" ? input.command : "";
  const risk = classifyRisk(paths, command ? [command] : []);

  if (mode === "strict" && tool === "shell" && !VERIFIER_AGENTS.has(agent) && writesLedger(command)) {
    return deny(
      "self-cert",
      "Only an independent verify session can write the feature ledger or verification record.",
      "Dispatch forge-adversary or a verify run from a different session.",
    );
  }

  if (!plan && mode === "strict" && MUTATING_TOOLS.has(tool) && (paths.length > 0 || isDestructiveCommand([command]))) {
    return deny(
      "plan",
      "Strict mode requires a persisted plan before mutating work.",
      "Persist .forge/<slug>/feature-list.json, show the brief, and ask the user for /forge:approve <slug>.",
    );
  }

  if (!plan && mode === "auto" && risk === "critical") {
    return deny(
      "risk",
      `Critical surface requires a plan: ${paths.join(", ") || command}.`,
      "Persist .forge/<slug>/feature-list.json, show the brief, and ask the user for /forge:approve <slug>.",
    );
  }

  if (plan && MUTATING_TOOLS.has(tool) && (paths.length > 0 || isDeliveryCommand([command]) || isDestructiveCommand([command]))) {
    const implementation = paths.filter((item) => !isForgePath(item, plan.slug));
    const needsApproval = implementation.length > 0 || isDeliveryCommand([command]) || isDestructiveCommand([command]);
    if (needsApproval && !approval) {
      return deny(
        "approval",
        `Plan ${plan.slug} has no approval.`,
        `Ask the user to review the current plan and run /forge:approve ${plan.slug}.`,
      );
    }

    if (needsApproval && approval.planHash !== planHash(plan)) {
      return deny(
        "approval",
        `Plan ${plan.slug} changed since its approval.`,
        `Ask the user to review the changed plan and run /forge:approve ${plan.slug}.`,
      );
    }

    if (mode === "strict" && implementation.length > 0) {
      const planned = new Set(planFiles(plan));
      const outside = implementation.filter((item) => !planned.has(item));
      if (outside.length > 0) {
        return deny(
          "scope",
          `${outside.join(", ")} is outside tasks[].files for ${plan.slug}.`,
          "Update and re-approve the plan, or use /forge:allow <path> with an explicit audit trail.",
        );
      }
    }

    if (mode === "auto" && risk === "critical" && implementation.length > 0) {
      return deny(
        "risk",
        `Critical surface ${implementation.join(", ")} requires strict mode and an approved plan.`,
        `Run /forge:strict and /forge:approve ${plan.slug}, then retry.`,
      );
    }

    if (risk === "elevated" && implementation.length > 0) {
      return { effect: "allow", escalate: "strict", gate: "risk" };
    }
  }

  if (plan && FILE_MUTATING_TOOLS.has(tool)) {
    const ledger = paths.some((item) => isPlanLedgerPath(item, plan.slug));
    const verification = paths.some((item) => isVerificationPath(item, plan.slug));
    if (ledger || verification) {
      const content = String(input?.content ?? input?.newString ?? "");
      const setsPassing = /"state"\s*:\s*"passing"/.test(content);
      const builderSession = builders.includes(sessionID);
      const builderAgent = BUILDER_AGENTS.has(agent);
      if (mode === "strict" && builderAgent && !(ledger && tool === "write" && !ledgerExists)) {
        return deny(
          "self-cert",
          `${agent} cannot write the feature ledger or verification record in strict mode.`,
          "Dispatch an independent verifier; it owns verification.md and the passing transition.",
        );
      }
      if (setsPassing && (!VERIFIER_AGENTS.has(agent) || builderSession)) {
        return deny(
          "self-cert",
          `Only an independent verify session can set a feature to passing.`,
          "Dispatch forge-adversary or a verify run from a different session.",
        );
      }
    }
  }

  return { effect: "allow" };
}

export function decidePermission({ mode, action, resources }) {
  if (mode === "fast" || action !== "shell") return { effect: "allow" };
  if (isDestructiveCommand(resources)) {
    return mode === "strict"
      ? {
          effect: "deny",
          reason: "Destructive command blocked in strict mode.",
          next: "Run it outside Forge after a recorded human decision, or lower to /forge:auto.",
        }
      : { effect: "ask", reason: "Destructive command needs approval." };
  }
  if (isDeliveryCommand(resources)) return { effect: "check-evidence" };
  return { effect: "allow" };
}

export function decideIdle({ mode, hasPlan, candidateHash, lastVerifiedHash, nudgedHash, hasBackgroundVerify }) {
  if (mode === "fast" || !hasPlan || hasBackgroundVerify) return { nudge: false };
  if (!candidateHash || candidateHash === lastVerifiedHash || candidateHash === nudgedHash) return { nudge: false };
  return { nudge: true, candidateHash };
}
