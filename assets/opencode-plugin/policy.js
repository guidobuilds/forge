import { createHash } from "node:crypto";
import path from "node:path";

export const MODES = Object.freeze(["fast", "auto", "strict"]);
export const DEFAULT_MODE = "fast";
export const MUTATING_TOOLS = new Set(["edit", "write", "patch", "shell", "bash", "execute"]);
export const FILE_MUTATING_TOOLS = new Set(["edit", "write", "patch"]);
export const READ_ONLY_AGENTS = new Set(["forge", "forge-seeker", "forge-planner"]);
export const BUILDER_AGENTS = new Set(["forge-worker", "forge-worker-leaf"]);
export const VERIFIER_AGENTS = new Set(["forge-adversary"]);
export const SPAWN_AGENTS = new Set(["forge", "forge-worker"]);

export const PLANNER_DRAFT_TOOL = "forge_planner_draft";
export const ADVERSARY_RECORD_TOOL = "forge_adversary_record";
export const FEATURE_STATE_TOOL = "forge_feature_state";

export const ADVERSARY_ALLOWED_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "webfetch",
  "websearch",
  "skill",
  "forge_status",
  ADVERSARY_RECORD_TOOL,
]);

export const RECORD_KINDS = Object.freeze(["finding", "request", "evidence", "review"]);
export const REVIEW_OUTCOMES = Object.freeze(["passing", "blocked"]);

export const AGENT_TOOL_ALLOWLISTS = Object.freeze({
  forge: new Set(["question", "subagent"]),
  "forge-planner": new Set(["read", "glob", "grep", "forge_status", PLANNER_DRAFT_TOOL]),
  "forge-seeker": new Set(["read", "glob", "grep", "webfetch", "websearch", "forge_status"]),
  "forge-worker": new Set([
    "read",
    "glob",
    "grep",
    "webfetch",
    "websearch",
    "skill",
    "edit",
    "write",
    "patch",
    "shell",
    "bash",
    "execute",
    "question",
    "subagent",
    "forge_status",
    "forge_use",
    "forge_task_state",
    FEATURE_STATE_TOOL,
  ]),
  "forge-adversary": ADVERSARY_ALLOWED_TOOLS,
});

export function toolAllowedForAgent(agent, tool) {
  const allowlist = AGENT_TOOL_ALLOWLISTS[agent];
  if (!allowlist) return true;
  return allowlist.has(tool);
}

export function visibleToolsForAgent(agent, tools) {
  if (!tools || typeof tools !== "object") return tools;
  if (agent === "forge-adversary") {
    for (const name of ["edit", "write", "patch", "shell", "bash", "execute", "subagent", "question", "forge_use", "forge_task_state", FEATURE_STATE_TOOL, PLANNER_DRAFT_TOOL]) delete tools[name];
    return tools;
  }
  const allowlist = AGENT_TOOL_ALLOWLISTS[agent];
  if (!allowlist) return tools;
  for (const name of Object.keys(tools)) {
    if (!allowlist.has(name)) delete tools[name];
  }
  return tools;
}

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
export const PLAN_RISKS = Object.freeze(["low", "moderate", "high"]);
export const VALIDATION_MODES = Object.freeze(["runtime", "static-only"]);
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/;

export function isSafeSlug(value) {
  return typeof value === "string" && value.length <= 80 && SLUG_PATTERN.test(value);
}

export function isSafeId(value) {
  return typeof value === "string" && ID_PATTERN.test(value) && !value.includes("..");
}

export function isRelativePlanPath(value) {
  const target = normalizePath(value);
  if (!target || target.startsWith("/") || /^[a-zA-Z]:\//.test(target)) return false;
  const segments = target.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function isCanonicalControlRelative(value) {
  return /^\.forge\/[a-z0-9]+(?:-[a-z0-9]+)*\/(?:feature-list\.json|verification\.md)$/.test(normalizePath(value));
}

export function isCanonicalControlAlias(value, caseInsensitive = false) {
  const target = normalizePath(value);
  if (isCanonicalControlRelative(target)) return true;
  if (!caseInsensitive) return false;
  return /^\.forge\/[a-z0-9]+(?:-[a-z0-9]+)*\/(?:feature-list\.json|verification\.md)$/.test(target.toLowerCase());
}

export function canCloseReview(record) {
  return record?.kind === "review" && REVIEW_OUTCOMES.includes(record?.outcome);
}

function activeConfirmedFinding(record) {
  return record?.kind === "finding" && record.confirmed === true && record.stale !== true;
}

export function hasCurrentConfirmedFinding(records, planHashValue, featureId) {
  return (Array.isArray(records) ? records : []).find((record) => {
    if (!activeConfirmedFinding(record)) return false;
    if (record.planHash !== planHashValue) return false;
    return !record.featureId || record.featureId === featureId;
  }) ?? null;
}

export function appendBoundedRecord(records, record, limit = 200) {
  const next = [...(Array.isArray(records) ? records : []), record];
  const active = next.filter(activeConfirmedFinding);
  const others = next.filter((item) => !activeConfirmedFinding(item));
  return [...active, ...others.slice(-limit)];
}

export function isManagedPlan(plan) {
  return Boolean(
    plan &&
      typeof plan === "object" &&
      typeof plan.impact === "string" &&
      plan.impact.trim().length > 0 &&
      Array.isArray(plan.entities) &&
      Array.isArray(plan.integrations) &&
      plan.entities.every((item) => typeof item === "string") &&
      plan.integrations.every((item) => typeof item === "string") &&
      PLAN_RISKS.includes(plan.risk) &&
      VALIDATION_MODES.includes(plan.validationMode) &&
      (typeof plan.architectureDelta === "string" || (plan.architectureDelta && plan.architectureDelta.kind === "none")),
  );
}

export function isStaticOnlyPlan(plan) {
  return plan?.validationMode === "static-only";
}

function validateTask(task) {
  if (!task || typeof task !== "object") return "task must be an object";
  if (!isSafeId(task.id)) return `invalid task id ${String(task.id)}`;
  if (typeof task.title !== "string" || task.title.trim().length === 0) return `task ${task.id} needs a title`;
  if (!Array.isArray(task.files) || task.files.length === 0) return `task ${task.id} needs files`;
  for (const file of task.files) {
    if (!isRelativePlanPath(file)) return `task ${task.id} has an unsafe file ${String(file)}`;
  }
  if (typeof task.expectedOutcome !== "string" || task.expectedOutcome.trim().length === 0) return `task ${task.id} needs expectedOutcome`;
  if (typeof task.validation !== "string" || task.validation.trim().length === 0) return `task ${task.id} needs validation`;
  return null;
}

function validateFeature(feature) {
  if (!feature || typeof feature !== "object") return "feature must be an object";
  if (!isSafeId(feature.id)) return `invalid feature id ${String(feature.id)}`;
  if (typeof feature.behavior !== "string" || feature.behavior.trim().length === 0) return `feature ${feature.id} needs behavior`;
  if (typeof feature.verification !== "string" || feature.verification.trim().length === 0) return `feature ${feature.id} needs verification`;
  if (typeof feature.archiveWhen !== "string" || feature.archiveWhen.trim().length === 0) return `feature ${feature.id} needs archiveWhen`;
  if (!Array.isArray(feature.dependencies) || feature.dependencies.some((item) => !isSafeId(item))) return `feature ${feature.id} needs safe dependencies`;
  if (feature.risk !== undefined && !PLAN_RISKS.includes(feature.risk)) return `feature ${feature.id} has invalid risk`;
  if (!Array.isArray(feature.tasks) || feature.tasks.length === 0) return `feature ${feature.id} needs tasks`;
  for (const task of feature.tasks) {
    const error = validateTask(task);
    if (error) return error;
  }
  return null;
}

export function validatePlanShape(plan, slug) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return { ok: false, error: "plan must be an object" };
  if (plan.schemaVersion !== 1) return { ok: false, error: "plan schemaVersion must be 1" };
  if (!isSafeSlug(slug) || plan.slug !== slug) return { ok: false, error: `plan slug must be ${slug}` };
  if (typeof plan.goal !== "string" || plan.goal.trim().length === 0) return { ok: false, error: "plan goal is required" };
  if (!Array.isArray(plan.features) || plan.features.length === 0) return { ok: false, error: "plan needs at least one feature" };
  for (const feature of plan.features) {
    const error = validateFeature(feature);
    if (error) return { ok: false, error };
  }
  const copy = JSON.parse(JSON.stringify(plan));
  copy.updatedAt = typeof copy.updatedAt === "string" ? copy.updatedAt : new Date(0).toISOString();
  return { ok: true, plan: copy };
}

export function validateManagedPlan(plan, slug) {
  const shape = validatePlanShape(plan, slug);
  if (!shape.ok) return shape;
  if (!isManagedPlan(shape.plan)) {
    return { ok: false, error: "managed plan requires impact, entities, integrations, architectureDelta or none, risk, and validationMode" };
  }
  return shape;
}

export function normalizeDraftProgress(plan) {
  const copy = JSON.parse(JSON.stringify(plan));
  for (const feature of copy.features ?? []) {
    feature.state = "not_started";
    feature.evidence = null;
    for (const task of feature.tasks ?? []) {
      task.state = "not_started";
      task.notes = null;
    }
  }
  return copy;
}

export function featureFingerprint(feature) {
  const copy = JSON.parse(JSON.stringify(feature ?? {}));
  delete copy.state;
  delete copy.evidence;
  for (const task of copy.tasks ?? []) {
    delete task.state;
    delete task.notes;
  }
  return createHash("sha256").update(JSON.stringify(copy)).digest("hex");
}

export function taskFingerprint(task) {
  const copy = JSON.parse(JSON.stringify(task ?? {}));
  delete copy.state;
  delete copy.notes;
  return createHash("sha256").update(JSON.stringify(copy)).digest("hex");
}

export function mergePlanProgress(previous, draft) {
  const next = JSON.parse(JSON.stringify(draft));
  const previousFeatures = new Map((previous?.features ?? []).map((feature) => [feature.id, feature]));
  for (const feature of next.features ?? []) {
    const oldFeature = previousFeatures.get(feature.id);
    if (!oldFeature || featureFingerprint(oldFeature) !== featureFingerprint(feature)) continue;
    feature.state = FEATURE_STATES.includes(oldFeature.state) ? oldFeature.state : "not_started";
    feature.evidence = typeof oldFeature.evidence === "string" ? oldFeature.evidence : null;
    const oldTasks = new Map((oldFeature.tasks ?? []).map((task) => [task.id, task]));
    for (const task of feature.tasks ?? []) {
      const oldTask = oldTasks.get(task.id);
      if (!oldTask || taskFingerprint(oldTask) !== taskFingerprint(task)) continue;
      task.state = TASK_STATES.includes(oldTask.state) ? oldTask.state : "not_started";
      task.notes = oldTask.notes ?? null;
    }
  }
  return next;
}

export function changedFeatureIds(previous, draft) {
  const changed = new Set();
  const previousFeatures = new Map((previous?.features ?? []).map((feature) => [feature.id, feature]));
  for (const feature of draft?.features ?? []) {
    const oldFeature = previousFeatures.get(feature.id);
    if (!oldFeature || featureFingerprint(oldFeature) !== featureFingerprint(feature)) changed.add(feature.id);
    previousFeatures.delete(feature.id);
  }
  for (const id of previousFeatures.keys()) changed.add(id);
  return [...changed];
}

export function planFeature(plan, featureId) {
  return (plan?.features ?? []).find((feature) => feature?.id === featureId) ?? null;
}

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
