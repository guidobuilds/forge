import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Plugin } from "@opencode/plugin";
import { ForgeRpc } from "./rpc.js";
import {
  ADVERSARY_RECORD_TOOL,
  BUILDER_AGENTS,
  FEATURE_STATE_TOOL,
  FILE_MUTATING_TOOLS,
  PLANNER_DRAFT_TOOL,
  READ_ONLY_AGENTS,
  RECORD_KINDS,
  REVIEW_OUTCOMES,
  VERIFIER_AGENTS,
  appendBoundedRecord,
  applyFeatureState,
  applyTaskState,
  changedFeatureIds,
  CHECK_OUTCOMES,
  decideIdle,
  decidePermission,
  decideTool,
  effectivePassedChecks,
  evaluateRiskCoverage,
  extractToolPaths,
  featureFingerprint,
  featureRisk,
  hasCurrentConfirmedFinding,
  isCanonicalControlAlias,
  isForgePrimary,
  isManagedPlan,
  isRecordedBuilder,
  isRelativePlanPath,
  isSafeSlug,
  isStableCheckId,
  isStableObjective,
  isStaticOnlyPlan,
  nonBuilderRecords,
  normalizeBuilderEntry,
  normalizeDraftProgress,
  normalizePath,
  planFeature,
  planFiles,
  planHash,
  relativeTo,
  sessionPermissionRules,
  taskFingerprint,
  toolAllowedForAgent,
  validateManagedPlan,
  validatePlanShape,
  visibleToolsForAgent,
} from "./policy.js";

const SLUG_KEY = "forge/slug";
const PROJECT_SLUG_KEY = "forge/project-slug";
const APPROVAL_KEY = "forge/approval";
const DRAFT_KEY = "forge/draft";
const PROVENANCE_KEY = "forge/provenance";
const RECORDS_KEY = "forge/records";
const VERIFIED_KEY = "forge/verified";
const NUDGED_KEY = "forge/nudged";
const BUILDERS_KEY = "forge/builders";
const PLAN_CACHE = new Map();
const ROOT_AGENTS = new Map();
const COUNTERS = new Map();
const GATE_TOOLS = ["read", "write", "edit", "patch", "shell", "bash", "execute", "glob", "grep", "list", "webfetch"];
const LEDGER_TOOLS = ["forge_task_state", "forge_feature_state"];
const FORMAL_TOOLS = new Set(["edit", "write", "patch", "shell", "bash", "execute", "forge_task_state", FEATURE_STATE_TOOL]);
const SCOPE_MESSAGE = "[forge:scope] Forge policy only applies when the primary agent is forge. Switch to the forge agent first.";

function slugKey(rootID) {
  return `${SLUG_KEY}/${rootID}`;
}

function projectKey(directory) {
  return createHash("sha256").update(realDirectory(directory)).digest("hex");
}

function approvalKey(directory, slug) {
  return `${APPROVAL_KEY}/${projectKey(directory)}/${slug}`;
}

function projectSlugKey(directory) {
  return `${PROJECT_SLUG_KEY}/${projectKey(directory)}`;
}

function draftRegistrationKey(directory, slug) {
  return `${DRAFT_KEY}/${projectKey(directory)}/${slug}`;
}

function provenanceKey(directory, slug) {
  return `${PROVENANCE_KEY}/${projectKey(directory)}/${slug}`;
}

function recordsKey(directory, slug) {
  return `${RECORDS_KEY}/${projectKey(directory)}/${slug}`;
}

function verifiedKey(rootID, slug) {
  return `${VERIFIED_KEY}/${rootID}/${slug}`;
}

function nudgedKey(rootID, slug) {
  return `${NUDGED_KEY}/${rootID}/${slug}`;
}

function buildersKey(rootID, slug) {
  return `${BUILDERS_KEY}/${rootID}/${slug}`;
}

const CASE_SENSITIVITY = new Map();

function realDirectory(directory) {
  try {
    return realpathSync(directory);
  } catch {
    return path.resolve(directory);
  }
}

function caseSwap(value) {
  const text = String(value);
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const swapped = char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase();
    if (swapped !== char) return `${text.slice(0, index)}${swapped}${text.slice(index + 1)}`;
  }
  return null;
}

function isCaseInsensitiveDirectory(directory) {
  const root = realDirectory(directory);
  if (CASE_SENSITIVITY.has(root)) return CASE_SENSITIVITY.get(root);
  let result = false;
  const candidates = [root, path.join(root, ".git"), path.join(root, ".forge")];
  for (const candidate of candidates) {
    let info;
    try {
      info = lstatSync(candidate);
    } catch {
      continue;
    }
    const swappedPath = caseSwap(candidate);
    if (!swappedPath) continue;
    try {
      const swapped = lstatSync(swappedPath);
      if (swapped.dev === info.dev && swapped.ino === info.ino) {
        result = true;
        break;
      }
    } catch {}
  }
  CASE_SENSITIVITY.set(root, result);
  return result;
}

function isInside(root, target) {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function pathIdentityStatus(directory, left, right) {
  try {
    const root = realDirectory(directory);
    const a = canonicalCandidate(root, left);
    const b = canonicalCandidate(root, right);
    if (a === b) return true;
    let aStat = null;
    let bStat = null;
    try {
      aStat = statSync(a);
    } catch (error) {
      if (error?.code !== "ENOENT") return "unknown";
    }
    try {
      bStat = statSync(b);
    } catch (error) {
      if (error?.code !== "ENOENT") return "unknown";
    }
    if (aStat && bStat) return aStat.dev === bStat.dev && aStat.ino === bStat.ino;
    if (isCaseInsensitiveDirectory(root)) {
      if (a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase()) return true;
    }
    return false;
  } catch {
    return "unknown";
  }
}

function canonicalCandidate(rootReal, value) {
  const absolute = path.isAbsolute(value) ? value : path.resolve(rootReal, value);
  let current = absolute;
  const suffix = [];
  for (;;) {
    try {
      return path.join(realpathSync(current), ...suffix.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

function ensureBoundedDirectory(root, relative) {
  const realRoot = realDirectory(root);
  const resolved = path.resolve(realRoot, relative);
  if (!isInside(realRoot, resolved)) throw new Error(`[forge:path] ${relative} escapes the project.`);
  let current = realRoot;
  for (const part of path.relative(realRoot, resolved).split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      mkdirSync(current);
      continue;
    }
    if (info.isSymbolicLink()) throw new Error(`[forge:path] ${relative} crosses a symlink.`);
    if (!info.isDirectory()) throw new Error(`[forge:path] ${relative} is not a directory.`);
  }
  return resolved;
}

function boundedFilePath(root, relative) {
  const realRoot = realDirectory(root);
  const resolved = canonicalCandidate(realRoot, relative);
  if (!isInside(realRoot, resolved)) throw new Error(`[forge:path] ${relative} escapes the project.`);
  const directory = ensureBoundedDirectory(realRoot, path.relative(realRoot, path.dirname(resolved)));
  const target = path.join(directory, path.basename(resolved));
  try {
    const info = lstatSync(target);
    if (info.isSymbolicLink()) throw new Error(`[forge:path] ${relative} is a symlink.`);
    if (!info.isFile()) throw new Error(`[forge:path] ${relative} is not a file.`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return target;
}

function writeJsonAtomic(target, value) {
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    renameSync(temporary, target);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {}
    throw error;
  }
}

function readJsonResult(file) {
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return { exists: true, ok: false, value: null, error: "not a file" };
  } catch (error) {
    if (error?.code === "ENOENT") return { exists: false, ok: false, value: null, error: null };
    return { exists: true, ok: false, value: null, error: String(error?.message ?? error) };
  }
  try {
    return { exists: true, ok: true, value: JSON.parse(readFileSync(file, "utf8")), error: null };
  } catch (error) {
    return { exists: true, ok: false, value: null, error: String(error?.message ?? error) };
  }
}

async function rootSession(ctx, sessionID) {
  let current = sessionID;
  for (let depth = 0; depth < 32; depth += 1) {
    let session;
    try {
      session = await ctx.session.get({ sessionID: current });
    } catch {
      return current;
    }
    if (!session?.parentID) return current;
    current = session.parentID;
  }
  return current;
}

async function rootAgent(ctx, rootID) {
  if (ROOT_AGENTS.has(rootID)) return ROOT_AGENTS.get(rootID);
  let session;
  try {
    session = await ctx.session.get({ sessionID: rootID });
  } catch {
    return "";
  }
  if (typeof session?.agent !== "string") return "";
  ROOT_AGENTS.set(rootID, session.agent);
  return session.agent;
}

async function isForgeSession(ctx, rootID) {
  return isForgePrimary(await rootAgent(ctx, rootID));
}

async function sessionDirectory(ctx, sessionID) {
  try {
    const session = await ctx.session.get({ sessionID });
    return session?.location?.directory ?? ctx.location.directory;
  } catch {
    return ctx.location.directory;
  }
}

function forgeRoot(directory) {
  return path.join(directory, ".forge");
}

function planPath(directory, slug) {
  return path.join(forgeRoot(directory), slug, "feature-list.json");
}

function readPlan(directory, slug) {
  if (!slug) return null;
  const file = planPath(directory, slug);
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return null;
  }
  const cached = PLAN_CACHE.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.plan;
  try {
    const plan = JSON.parse(readFileSync(file, "utf8"));
    if (plan && typeof plan === "object" && !plan.slug) plan.slug = slug;
    PLAN_CACHE.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, plan });
    return plan;
  } catch {
    return null;
  }
}

function writePlanAtomic(directory, slug, plan) {
  const file = boundedFilePath(directory, path.join(".forge", slug, "feature-list.json"));
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    renameSync(temporary, file);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {}
    throw error;
  }
}

function draftPath(directory, slug) {
  return path.join(forgeRoot(directory), slug, "draft", "feature-list.json");
}

function draftDirectory(directory, slug) {
  return path.join(forgeRoot(directory), slug, "draft");
}

function readPlanResult(directory, slug) {
  return readJsonResult(planPath(directory, slug));
}

function readDraft(directory, slug) {
  return readJsonResult(draftPath(directory, slug));
}

function artifactExists(directory, slug) {
  try {
    statSync(planPath(directory, slug));
    return true;
  } catch {}
  try {
    statSync(draftPath(directory, slug));
    return true;
  } catch {}
  return false;
}

function discoverSlugs(directory) {
  try {
    const entries = readdirSync(forgeRoot(directory), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => isSafeSlug(name) && artifactExists(directory, name));
  } catch {
    return [];
  }
}

async function resolveSlug(ctx, rootID, directory, requested) {
  if (requested) return { slug: requested, ambiguous: false };
  let stored;
  let project;
  try {
    stored = await ctx.storage.get(slugKey(rootID));
  } catch {
    stored = null;
  }
  try {
    project = await ctx.storage.get(projectSlugKey(directory));
  } catch {
    project = null;
  }
  if (typeof stored === "string") {
    if (artifactExists(directory, stored)) return { slug: stored, ambiguous: false };
    const approval = await getApproval(ctx, directory, stored);
    if (approval) return { slug: stored, ambiguous: false };
  }
  if (typeof project === "string") {
    if (artifactExists(directory, project)) return { slug: project, ambiguous: false };
    const approval = await getApproval(ctx, directory, project);
    if (approval) return { slug: project, ambiguous: false };
  }
  const slugs = discoverSlugs(directory);
  if (slugs.length === 1) return { slug: slugs[0], ambiguous: false };
  if (slugs.length > 1) return { slug: null, ambiguous: true };
  return { slug: null, ambiguous: false };
}

async function getSlug(ctx, rootID, directory) {
  const resolved = await resolveSlug(ctx, rootID, directory, "");
  if (resolved.slug) {
    try {
      await ctx.storage.set(slugKey(rootID), resolved.slug);
    } catch {}
  }
  return resolved.slug;
}

async function getApproval(ctx, directory, slug) {
  try {
    const value = await ctx.storage.get(approvalKey(directory, slug));
    return value && typeof value.planHash === "string" ? value : null;
  } catch {
    return null;
  }
}

function emptyProvenance(slug) {
  return { version: 1, slug, planHash: null, features: {}, updatedAt: new Date().toISOString() };
}

async function getProvenance(ctx, directory, slug) {
  try {
    const value = await ctx.storage.get(provenanceKey(directory, slug));
    if (value && value.version === 1 && value.features && typeof value.features === "object") return value;
  } catch {}
  return emptyProvenance(slug);
}

async function saveProvenance(ctx, directory, slug, provenance) {
  provenance.updatedAt = new Date().toISOString();
  await ctx.storage.set(provenanceKey(directory, slug), provenance);
}

async function getRecords(ctx, directory, slug) {
  try {
    const value = await ctx.storage.get(recordsKey(directory, slug));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

async function appendRecord(ctx, directory, slug, record) {
  const records = await getRecords(ctx, directory, slug);
  await ctx.storage.set(recordsKey(directory, slug), appendBoundedRecord(records, record, 200));
}

function historyEntry(record) {
  if (!record) return null;
  return {
    contract: record.contract ?? null,
    state: record.state ?? null,
    evidence: record.evidence ?? null,
    closure: record.closure ?? null,
    tasks: record.tasks ?? {},
    retiredAt: new Date().toISOString(),
  };
}

function mergeHostFeature(feature, record, previousPlanHash) {
  if (!record) return null;
  const contract = featureFingerprint(feature);
  if (record.contract !== contract) return null;
  return {
    contract,
    state: record.state,
    evidence: record.evidence ?? null,
    closure: record.closure ?? null,
    tasks: { ...(record.tasks ?? {}) },
    history: [...(record.history ?? []), ...(record.closure && previousPlanHash ? [] : [])],
  };
}

function applyHostProgress(plan, provenance) {
  const next = JSON.parse(JSON.stringify(plan));
  const features = {};
  for (const feature of next.features ?? []) {
    const record = provenance.features?.[feature.id];
    const contract = featureFingerprint(feature);
    if (record && record.contract === contract) {
      const tasks = {};
      for (const task of feature.tasks ?? []) {
        const taskRecord = record.tasks?.[task.id];
        if (taskRecord && taskRecord.contract === taskFingerprint(task)) {
          task.state = taskRecord.state ?? "not_started";
          task.notes = taskRecord.notes ?? null;
          tasks[task.id] = { contract: taskFingerprint(task), state: task.state, notes: task.notes };
        } else {
          task.state = "not_started";
          task.notes = null;
          tasks[task.id] = { contract: taskFingerprint(task), state: task.state, notes: null };
        }
      }
      const history = [...(record.history ?? [])];
      if (record.contract !== contract) history.push(historyEntry(record));
      features[feature.id] = {
        contract,
        state: record.state ?? "not_started",
        evidence: record.evidence ?? null,
        closure: record.closure ?? null,
        tasks,
        history,
      };
      feature.state = features[feature.id].state;
      feature.evidence = features[feature.id].evidence;
    } else {
      feature.state = "not_started";
      feature.evidence = null;
      const tasks = {};
      for (const task of feature.tasks ?? []) {
        task.state = "not_started";
        task.notes = null;
        tasks[task.id] = { contract: taskFingerprint(task), state: task.state, notes: null };
      }
      features[feature.id] = { contract, state: "not_started", evidence: null, closure: null, tasks, history: record ? [historyEntry(record)] : [] };
    }
  }
  return { plan: next, features };
}

async function inspectGovernance(ctx, rootID, directory, requestedSlug = "") {
  const resolved = await resolveSlug(ctx, rootID, directory, requestedSlug);
  if (resolved.ambiguous) return { status: "ambiguous", slug: null, plan: null, draft: null, approval: null };
  const slug = resolved.slug;
  if (!slug) return { status: "cheap", slug: null, plan: null, draft: null, approval: null };
  const planResult = readPlanResult(directory, slug);
  const draftResult = readDraft(directory, slug);
  const approval = await getApproval(ctx, directory, slug);
  if (planResult.exists && !planResult.ok) return { status: "malformed", slug, plan: null, draft: null, approval };
  if (draftResult.exists && !draftResult.ok) return { status: "malformed", slug, plan: null, draft: null, approval };
  const plan = planResult.ok ? planResult.value : null;
  const draft = draftResult.ok ? draftResult.value : null;
  if (plan && typeof plan === "object" && !plan.slug) plan.slug = slug;
  if (draft && typeof draft === "object" && !draft.slug) draft.slug = slug;
  if (approval) {
    if (!plan) return { status: "missing", slug, plan: null, draft, approval };
    if (approval.planHash !== planHash(plan)) return { status: "stale", slug, plan, draft, approval };
    return { status: "approved", slug, plan, draft, approval };
  }
  if (!plan && draft) return { status: "draft-only", slug, plan: null, draft, approval };
  if (!plan && !draft) return { status: "cheap", slug: null, plan: null, draft: null, approval };
  if (plan && isManagedPlan(plan)) return { status: "unapproved", slug, plan, draft, approval };
  if (plan && draft) return { status: "draft-only", slug, plan, draft, approval };
  return { status: "legacy", slug, plan, draft, approval };
}

function governanceDeny(governance) {
  const slug = governance.slug ?? "the active plan";
  if (governance.status === "ambiguous") {
    return { gate: "approval", reason: "Multiple Forge plans exist and no slug is selected.", next: "Ask the user to run `/forge:use <slug>` or name the slug explicitly." };
  }
  if (governance.status === "malformed") {
    return { gate: "approval", reason: `Plan ${slug} is malformed.`, next: "Ask the user to redraft the managed plan and approve it again." };
  }
  if (governance.status === "missing") {
    return { gate: "approval", reason: `Approved plan ${slug} is missing.`, next: "Restore the approved ledger or redraft and approve the plan." };
  }
  if (governance.status === "draft-only") {
    return { gate: "approval", reason: `Plan ${slug} has a draft but no native approval.`, next: `Ask the user to run /forge:approve ${slug}.` };
  }
  if (governance.status === "unapproved") {
    return { gate: "approval", reason: `Plan ${slug} is not approved.`, next: `Ask the user to run /forge:approve ${slug}.` };
  }
  if (governance.status === "stale") {
    return { gate: "approval", reason: `Plan ${slug} changed since its approval.`, next: `Ask the user to review the changed plan and run /forge:approve ${slug}.` };
  }
  return { gate: "approval", reason: `Plan ${slug} is not formally approved.`, next: `Ask the user to run /forge:approve ${slug}.` };
}

function formalToolDecision(agent, tool, input, directory, governance) {
  if (!BUILDER_AGENTS.has(agent) || !FORMAL_TOOLS.has(tool)) return null;
  if (governance.status === "cheap" || governance.status === "legacy") return null;
  if (governance.status !== "approved") return governanceDeny(governance);
  if (tool === "forge_task_state" || tool === FEATURE_STATE_TOOL) return null;
  if (tool === "shell" || tool === "execute") return null;
  const rawPaths = extractToolPaths(tool, input);
  if (rawPaths.length === 0) {
    return { gate: "scope", reason: `${tool} requires a canonical file path for an approved plan.`, next: "Use a planned file path." };
  }
  const planned = new Set(planFiles(governance.plan));
  for (const raw of rawPaths) {
    if (!isRelativePlanPath(raw) && !path.isAbsolute(raw)) {
      return { gate: "scope", reason: `${raw} is not a canonical project path.`, next: "Use a planned file path." };
    }
    let resolved;
    try {
      resolved = boundedFilePath(directory, raw);
    } catch (error) {
      return { gate: "scope", reason: String(error?.message ?? error), next: "Use a listed planned path inside the project." };
    }
    const relative = relativeTo(directory, resolved);
    if (relative === `.forge/${governance.slug}/feature-list.json` || relative === `.forge/${governance.slug}/verification.md`) {
      return { gate: "ledger", reason: `${relative} is owned by the mediated ledger tools.`, next: "Use forge_task_state or forge_feature_state." };
    }
    if (!planned.has(relative)) {
      return { gate: "scope", reason: `${relative} is outside tasks[].files for ${governance.slug}.`, next: "Update and re-approve the plan, or use a listed path." };
    }
  }
  return null;
}

async function getBuilderEntries(ctx, rootID, slug) {
  try {
    const value = await ctx.storage.get(buildersKey(rootID, slug));
    return Array.isArray(value) ? value.map(normalizeBuilderEntry).filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function getBuilders(ctx, rootID, slug) {
  return [...new Set((await getBuilderEntries(ctx, rootID, slug)).map((entry) => entry.sessionID))];
}

async function addBuilder(ctx, rootID, slug, sessionID, provenance = {}) {
  const entries = await getBuilderEntries(ctx, rootID, slug);
  const next = normalizeBuilderEntry({ sessionID, ...provenance });
  if (!next) return;
  const existing = entries.find((entry) =>
    entry.sessionID === next.sessionID &&
    entry.project === next.project &&
    entry.slug === next.slug &&
    entry.planHash === next.planHash &&
    entry.featureId === next.featureId);
  if (!existing) {
    await ctx.storage.set(buildersKey(rootID, slug), [...entries, next]);
    return;
  }
  const paths = [...new Set([...(existing.paths ?? []), ...(next.paths ?? [])])].sort();
  const merged = { ...existing, paths: paths.length > 0 ? paths : null };
  await ctx.storage.set(buildersKey(rootID, slug), entries.map((entry) => (entry === existing ? merged : entry)));
}

function builderFeaturePaths(plan, paths) {
  const affected = new Set((Array.isArray(paths) ? paths : []).map((item) => normalizePath(item)));
  const byFeature = new Map();
  for (const feature of plan?.features ?? []) {
    for (const task of feature?.tasks ?? []) {
      for (const file of task?.files ?? []) {
        const normalized = normalizePath(file);
        if (!affected.has(normalized)) continue;
        const list = byFeature.get(feature.id) ?? [];
        list.push(normalized);
        byFeature.set(feature.id, list);
      }
    }
  }
  return byFeature;
}

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function candidateHash(ctx, directory) {
  try {
    const result = await ctx.vcs.status({ location: { directory } });
    const data = result?.data ?? result ?? [];
    return hashJson(data);
  } catch {
    return null;
  }
}

function productContentIdentity(directory) {
  const root = realDirectory(directory);
  let listed;
  try {
    const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "buffer",
      timeout: 15000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    listed = output.toString("utf8").split("\0").filter(Boolean);
  } catch {
    return null;
  }
  const files = [...new Set(listed)].filter((item) => item !== ".forge" && !item.startsWith(".forge/")).sort();
  const hash = createHash("sha256");
  let count = 0;
  for (const relative of files) {
    const absolute = path.resolve(root, relative);
    if (!isInside(root, absolute)) return null;
    try {
      const parent = realpathSync(path.dirname(absolute));
      if (!isInside(root, parent)) return null;
    } catch (error) {
      if (error?.code !== "ENOENT") return null;
    }
    let info;
    try {
      info = lstatSync(absolute);
    } catch (error) {
      if (error?.code === "ENOENT") {
        hash.update(`D\0${relative}\0`);
        count += 1;
        continue;
      }
      return null;
    }
    if (info.isSymbolicLink()) {
      let target;
      try {
        target = readlinkSync(absolute);
      } catch {
        return null;
      }
      hash.update(`L\0${relative}\0${target}\0`);
      count += 1;
      continue;
    }
    if (info.isDirectory()) continue;
    if (!info.isFile()) return null;
    let content;
    try {
      content = readFileSync(absolute);
    } catch {
      return null;
    }
    hash.update(`F\0${relative}\0${info.mode & 0o777}\0${content.length}\0`);
    hash.update(content);
    hash.update("\0");
    count += 1;
  }
  return { digest: hash.digest("hex"), count };
}

function closureIsCurrent(closure, contentIdentity) {
  return Boolean(closure && closure.contentIdentity && contentIdentity && closure.contentIdentity === contentIdentity);
}

async function applySessionPermissions(ctx, sessionID, agent) {
  const rootID = await rootSession(ctx, sessionID);
  if (!(await isForgeSession(ctx, rootID))) return;
  const session = await ctx.session.get({ sessionID });
  const directory = session?.location?.directory ?? ctx.location.directory;
  const rules = sessionPermissionRules(agent ?? session?.agent, directory);
  if (rules.length === 0) return;
  const existing = Array.isArray(session?.permissions) ? session.permissions : [];
  const missing = rules.filter((rule) => !existing.some((item) => item.action === rule.action && item.resource === rule.resource && item.effect === rule.effect));
  if (missing.length === 0) return;
  await ctx.session.update({ sessionID, permissions: [...existing, ...missing] });
}

async function sendNotice(ctx, sessionID, text, resume = false) {
  try {
    await ctx.session.synthetic({ sessionID, text, resume, delivery: "queue" });
  } catch {
    return;
  }
}

function splitWords(value) {
  const words = [];
  let current = "";
  let quote = "";
  let escaped = false;
  for (const char of String(value ?? "")) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        words.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) words.push(current);
  return words;
}

function parseEvidenceContract(feature) {
  const text = String(feature?.verification ?? "");
  const marker = /\bforge-ai\s+evidence\s+(run|check)\b/.exec(text);
  if (!marker) return null;
  const words = splitWords(text.slice(marker.index));
  if (words[0] !== "forge-ai" || words[1] !== "evidence") return null;
  const args = words.slice(3);
  const parsed = { requires: [], command: [] };
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    if (word === "--") {
      parsed.command = args.slice(index + 1);
      break;
    }
    if (word === "--requires") {
      const value = args[++index];
      if (value) parsed.requires.push(value);
      continue;
    }
    if (word === "--slug" || word === "--check" || word === "--requirement" || word === "--timeout" || word === "--cwd") {
      const value = args[++index];
      if (value) parsed[word.slice(2)] = value;
    }
  }
  if (!parsed.slug || !parsed.check || !parsed.requirement || parsed.command.length === 0) return null;
  return parsed;
}

function evidenceContracts(plan) {
  const contracts = [];
  for (const feature of plan?.features ?? []) {
    const parsed = parseEvidenceContract(feature);
    if (parsed) contracts.push(parsed);
  }
  return contracts;
}

function resolveTrustedForgeAi(directory) {
  const project = realDirectory(directory);
  const candidates = [];
  const configured = process.env.FORGE_AI_BIN;
  if (configured && path.isAbsolute(configured)) candidates.push(configured);
  for (const entry of String(process.env.PATH ?? "").split(path.delimiter)) {
    if (entry) candidates.push(path.join(entry, "forge-ai"));
  }
  for (const candidate of candidates) {
    let real;
    try {
      real = realpathSync(candidate);
      if (!statSync(real).isFile()) continue;
      if (isInside(project, real)) continue;
      accessSync(real, constants.X_OK);
    } catch {
      continue;
    }
    return real;
  }
  return null;
}

function evidenceArgs(contract) {
  const args = [
    "evidence",
    "check",
    "--slug",
    contract.slug,
    "--check",
    contract.check,
    "--requirement",
    contract.requirement,
  ];
  for (const dependency of contract.requires) args.push("--requires", dependency);
  if (contract.timeout) args.push("--timeout", contract.timeout);
  if (contract.cwd) args.push("--cwd", contract.cwd);
  args.push("--", ...contract.command);
  return args;
}

function runEvidenceContract(directory, contract) {
  if (!contract) return { applicable: true, available: true, ok: false, message: "runtime feature has no forge-ai evidence contract" };
  const binary = resolveTrustedForgeAi(directory);
  if (!binary) return { applicable: true, available: false, ok: false, message: "no trusted forge-ai binary outside the worktree" };
  try {
    const output = execFileSync(binary, evidenceArgs(contract), { cwd: directory, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] });
    const receipt = /receipt=([^\s]+)/.exec(String(output ?? ""));
    return { applicable: true, available: true, ok: true, receipt: receipt ? receipt[1] : null, message: "" };
  } catch (error) {
    const detail = String(error?.stderr ?? error?.stdout ?? error?.message ?? "").trim();
    return { applicable: true, available: true, ok: false, receipt: null, message: detail || "evidence is not current" };
  }
}

async function runEvidenceChecks(directory, plan) {
  const contracts = evidenceContracts(plan);
  if (contracts.length === 0) return { applicable: false, available: true, ok: true, message: "" };
  const binary = resolveTrustedForgeAi(directory);
  if (!binary) return { applicable: true, available: false, ok: false, message: "no trusted forge-ai binary outside the worktree" };
  const failures = [];
  for (const contract of contracts) {
    try {
      execFileSync(binary, evidenceArgs(contract), { cwd: directory, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      const detail = String(error?.stderr ?? error?.stdout ?? error?.message ?? "").trim();
      failures.push(`${contract.slug}/${contract.check}: ${detail || "evidence is not current"}`);
    }
  }
  return { applicable: true, available: true, ok: failures.length === 0, message: failures.join("\n") };
}

function approvalStatus(approval, plan) {
  if (!approval || !plan) return "no";
  return approval.planHash === planHash(plan) ? "yes" : "stale";
}

function closureSummary(plan, provenance, approval, contentIdentity) {
  let host = 0;
  let fileOnly = 0;
  let stale = 0;
  let last = null;
  const planCurrent = Boolean(plan && approval && approval.planHash === planHash(plan));
  const identity = contentIdentity?.digest ?? null;
  for (const feature of plan?.features ?? []) {
    const record = provenance?.features?.[feature.id];
    const matching = record?.state === "passing" && record.contract === featureFingerprint(feature);
    const current = matching && record.closure && planCurrent && closureIsCurrent(record.closure, identity);
    if (current) {
      host += 1;
      const recordedAt = record.closure?.recordedAt;
      if (recordedAt && (!last || recordedAt > last)) last = recordedAt;
    } else if (matching) {
      stale += 1;
    } else if (feature.state === "passing") {
      fileOnly += 1;
    }
  }
  return { host, fileOnly, stale, last };
}

async function statusObject(ctx, rootID, directory, requestedSlug) {
  const enabled = await isForgeSession(ctx, rootID);
  if (!enabled) {
    return {
      enabled: false,
      slug: null,
      planHash: null,
      approved: "no",
      plannedFiles: 0,
      lastVerified: null,
      candidate: null,
    };
  }
  const slug = requestedSlug || await getSlug(ctx, rootID, directory);
  const plan = slug ? readPlan(directory, slug) : null;
  const approval = slug ? await getApproval(ctx, directory, slug) : null;
  const provenance = slug ? await getProvenance(ctx, directory, slug) : emptyProvenance("");
  const candidate = await candidateHash(ctx, directory);
  const contentIdentity = productContentIdentity(directory);
  const closure = closureSummary(plan, provenance, approval, contentIdentity);
  return {
    enabled,
    slug: slug ?? null,
    planHash: plan ? planHash(plan).slice(0, 12) : null,
    approved: approvalStatus(approval, plan),
    plannedFiles: plan ? planFiles(plan).length : 0,
    lastVerified: closure.last ? String(closure.last).slice(0, 19) : null,
    candidate: candidate ? candidate.slice(0, 12) : null,
  };
}

async function statusText(ctx, rootID, directory, requestedSlug) {
  const status = await statusObject(ctx, rootID, directory, requestedSlug);
  const provenance = status.slug ? await getProvenance(ctx, directory, status.slug) : emptyProvenance("");
  const plan = status.slug ? readPlan(directory, status.slug) : null;
  const approval = status.slug ? await getApproval(ctx, directory, status.slug) : null;
  const contentIdentity = productContentIdentity(directory);
  const closure = closureSummary(plan, provenance, approval, contentIdentity);
  return [
    `runtime: ${status.enabled ? "active" : "inactive"}`,
    `slug: ${status.slug ?? "none"}`,
    `plan: ${status.planHash ?? "none"}`,
    `approved: ${status.approved}`,
    `planned files: ${status.plannedFiles}`,
    `host verified passing: ${closure.host}`,
    `file-only passing (not authority): ${closure.fileOnly}`,
    `stale host closure (not current): ${closure.stale}`,
    `last verified: ${status.lastVerified ?? "none"}`,
    `candidate: ${status.candidate ?? "unknown"}`,
  ].join("\n");
}

function commandText(prompt) {
  return String(prompt?.text ?? "").trim();
}

function commandArgument(prompt) {
  return commandText(prompt).split(/\s+/).filter(Boolean)[0] ?? "";
}

async function approveSlug(ctx, rootID, directory, slug) {
  if (!isSafeSlug(slug)) return { ok: false, message: `Invalid slug ${slug}.` };
  const draftResult = readDraft(directory, slug);
  if (!draftResult.exists) return { ok: false, message: `No Planner-registered managed draft for ${slug}.` };
  if (!draftResult.ok) return { ok: false, message: `Draft for ${slug} is malformed: ${draftResult.error}` };
  const validation = validateManagedPlan(draftResult.value, slug);
  if (!validation.ok) return { ok: false, message: validation.error };
  const registration = await ctx.storage.get(draftRegistrationKey(directory, slug)).catch(() => null);
  const draftHash = hashJson(validation.plan);
  const planHashValue = planHash(validation.plan);
  if (!registration || registration.draftHash !== draftHash || registration.planHash !== planHashValue) {
    return { ok: false, message: `Draft ${slug} is not Planner-registered for this exact revision.` };
  }
  const planResult = readPlanResult(directory, slug);
  if (planResult.exists && !planResult.ok) return { ok: false, message: `Ledger for ${slug} is malformed: ${planResult.error}` };
  const canonical = planResult.ok ? planResult.value : null;
  const normalized = normalizeDraftProgress(validation.plan);
  const provenance = await getProvenance(ctx, directory, slug);
  const candidate = await candidateHash(ctx, directory);
  const contentIdentity = productContentIdentity(directory);
  const sanitized = { ...provenance, features: { ...(provenance.features ?? {}) }, history: [...(provenance.history ?? [])] };
  const draftById = new Map((normalized.features ?? []).map((feature) => [feature.id, feature]));
  for (const [featureId, record] of Object.entries(sanitized.features)) {
    const feature = draftById.get(featureId);
    if (!feature || record.contract !== featureFingerprint(feature)) {
      sanitized.history.push(historyEntry(record));
      delete sanitized.features[featureId];
      continue;
    }
    if (record.state !== "passing") continue;
    const staticOnly = isStaticOnlyPlan(normalized) && record.closure?.validationMode === "static-only";
    const runtime = !isStaticOnlyPlan(normalized) ? runEvidenceContract(directory, parseEvidenceContract(feature)) : null;
    const current = closureIsCurrent(record.closure, contentIdentity?.digest) && (staticOnly || (runtime && runtime.ok));
    if (!current) {
      sanitized.history.push(historyEntry(record));
      sanitized.features[featureId] = {
        ...record,
        state: "active",
        evidence: null,
        closure: null,
        history: [...(record.history ?? [])],
      };
    }
  }
  sanitized.history = sanitized.history.slice(-100);
  const applied = applyHostProgress(normalized, sanitized);
  const merged = applied.plan;
  merged.updatedAt = new Date().toISOString();
  const hash = planHash(merged);
  const semanticText = (plan) => {
    const copy = JSON.parse(JSON.stringify(plan));
    delete copy.updatedAt;
    return JSON.stringify(copy);
  };
  const canonicalSemantic = canonical ? semanticText(canonical) : null;
  let wrote = false;
  if (!canonical || semanticText(merged) !== canonicalSemantic) {
    const slugDirectory = ensureBoundedDirectory(directory, path.join(".forge", slug));
    writeJsonAtomic(path.join(slugDirectory, "feature-list.json"), merged);
    wrote = true;
  }
  await saveProvenance(ctx, directory, slug, {
    version: 1,
    slug,
    planHash: hash,
    candidate,
    features: applied.features,
    history: sanitized.history,
  });
  const previousApproval = await getApproval(ctx, directory, slug);
  const history = [...(previousApproval?.history ?? [])];
  if (previousApproval) {
    history.push({
      planHash: previousApproval.planHash,
      approvedAt: previousApproval.approvedAt,
      source: previousApproval.source ?? null,
      draftHash: previousApproval.draftHash ?? null,
    });
  }
  await ctx.storage.set(approvalKey(directory, slug), {
    version: 1,
    slug,
    project: realDirectory(directory),
    planHash: hash,
    draftHash,
    approvedAt: new Date().toISOString(),
    source: "draft",
    validationMode: merged.validationMode ?? null,
    risk: merged.risk ?? null,
    candidate,
    contentIdentity: contentIdentity?.digest ?? null,
    history: history.slice(-20),
  });
  await ctx.storage.set(projectSlugKey(directory), slug);
  await ctx.storage.set(slugKey(rootID), slug);
  const changed = canonical ? changedFeatureIds(canonical, merged) : (merged.features ?? []).map((feature) => feature.id);
  return {
    ok: true,
    hash,
    wrote,
    changed,
    source: "draft",
    message: `Approved ${slug} @ ${hash.slice(0, 8)} (draft).${wrote ? " Ledger re-derived from host provenance." : " Ledger unchanged."}${changed.length ? ` Changed features: ${changed.join(", ")}.` : ""}`,
  };
}

async function recordTaskProvenance(ctx, directory, slug, plan, featureId, taskId, state, notes) {
  const approval = await getApproval(ctx, directory, slug);
  if (!approval || approval.planHash !== planHash(plan) || !isManagedPlan(plan)) return;
  const feature = planFeature(plan, featureId);
  const task = (feature?.tasks ?? []).find((item) => item.id === taskId);
  if (!feature || !task) return;
  const provenance = await getProvenance(ctx, directory, slug);
  const contract = featureFingerprint(feature);
  let record = provenance.features?.[featureId];
  if (record && record.contract !== contract) {
    provenance.history = [...(provenance.history ?? []), historyEntry(record)].slice(-100);
    record = null;
  }
  if (!record) record = { contract, state: "not_started", evidence: null, closure: null, tasks: {}, history: [] };
  record.tasks = { ...(record.tasks ?? {}), [taskId]: { contract: taskFingerprint(task), state, notes: notes ?? null } };
  provenance.features = { ...(provenance.features ?? {}), [featureId]: record };
  provenance.planHash = approval.planHash;
  await saveProvenance(ctx, directory, slug, provenance);
}

async function trustedAdversarySession(ctx, sessionID) {
  if (typeof sessionID !== "string" || sessionID.length === 0) return false;
  try {
    const session = await ctx.session.get({ sessionID });
    return session?.agent === "forge-adversary" && typeof session?.parentID === "string" && session.parentID.length > 0;
  } catch {
    return false;
  }
}

async function validatePassingClosure(ctx, { rootID, directory, slug, canonical, featureId, feature, input, context, planHashValue, candidate, contentIdentity, records }) {
  if (!canonical) throw new Error("[forge:record] review.passing requires the approved canonical plan.");
  if (!contentIdentity) throw new Error("[forge:record] review.passing requires a readable product content identity.");
  if (!featureId) throw new Error("[forge:record] review.passing requires featureId.");
  const resolvedFeature = planFeature(canonical, featureId);
  if (!resolvedFeature) throw new Error(`[forge:record] Unknown feature ${featureId}.`);
  const evidence = typeof input?.evidence === "string" ? input.evidence : "";
  const delta = typeof input?.delta === "string" ? input.delta.trim() : "";
  const observations = typeof input?.observations === "string" ? input.observations.trim() : "";
  const objective = typeof input?.objective === "string" ? input.objective.trim() : "";
  const checkId = typeof input?.checkId === "string" ? input.checkId.trim() : "";
  if (!delta || !observations) throw new Error("[forge:record] review.passing requires delta and observations.");
  if (!isStableObjective(objective)) throw new Error("[forge:risk] review.passing requires a stable objective.");
  if (!isStableCheckId(checkId)) throw new Error("[forge:risk] review.passing requires a stable checkId.");
  if (!evidence || !evidence.startsWith(`.forge/${slug}/verification.md#`)) throw new Error("[forge:record] review.passing requires an evidence pointer under the feature verification record.");
  const verification = path.join(directory, ".forge", slug, "verification.md");
  try {
    statSync(verification);
  } catch {
    throw new Error(`[forge:record] Missing .forge/${slug}/verification.md.`);
  }
  const approval = await getApproval(ctx, directory, slug);
  if (!approval || approval.planHash !== planHashValue) throw new Error("[forge:record] review.passing requires the exact approved plan revision.");
  const risk = featureRisk(canonical, feature);
  const featureContract = featureFingerprint(feature);
  const target = {
    slug,
    featureId,
    planHash: planHashValue,
    featureContract,
    candidate,
    contentIdentity: contentIdentity.digest,
    project: realDirectory(directory),
    featureFiles: (resolvedFeature.tasks ?? []).flatMap((task) => task.files ?? []).map((file) => normalizePath(file)),
  };
  const builderEntries = await getBuilderEntries(ctx, rootID, slug);
  const builderOptions = { pathEquivalence: (left, right) => pathIdentityStatus(directory, left, right) };
  if (isRecordedBuilder(builderEntries, context.sessionID, target, builderOptions)) throw new Error("[forge:record] The builder session cannot certify its own feature.");
  if (!(await trustedAdversarySession(ctx, context.sessionID))) throw new Error("[forge:record] review.passing requires a genuine host Adversary session.");
  const confirmed = hasCurrentConfirmedFinding(records, planHashValue, featureId);
  if (confirmed) throw new Error(`[forge:record] A confirmed current finding blocks passing (${confirmed.id ?? "finding"}).`);
  const trusted = new Set([context.sessionID]);
  for (const record of records) {
    const sessionID = typeof record?.sessionID === "string" ? record.sessionID : "";
    if (!sessionID || trusted.has(sessionID)) continue;
    if (await trustedAdversarySession(ctx, sessionID)) trusted.add(sessionID);
  }
  const eligible = nonBuilderRecords(records.filter((record) => trusted.has(record?.sessionID)), builderEntries, target, builderOptions);
  const pending = {
    kind: "review",
    outcome: "passing",
    slug,
    featureId,
    planHash: planHashValue,
    featureContract,
    candidate,
    contentIdentity: target.contentIdentity,
    project: target.project,
    sessionID: context.sessionID,
    objective,
    checkId,
  };
  const checks = effectivePassedChecks(eligible, target, pending);
  const coverage = evaluateRiskCoverage(risk, checks);
  if (!coverage.ok) throw new Error(`[forge:risk] ${coverage.error}`);
  let receipt = null;
  if (isStaticOnlyPlan(canonical)) {
    if (approval.validationMode !== "static-only") throw new Error("[forge:record] static-only passing requires an approved static-only plan.");
  } else {
    const result = runEvidenceContract(directory, parseEvidenceContract(feature));
    if (!result.ok) throw new Error(`[forge:evidence] ${result.message}`);
    receipt = result.receipt ?? null;
  }
  return { risk, coverage, receipt, objective, checkId, featureContract, target };
}

async function recordFeatureProvenance(ctx, directory, slug, plan, featureId, state, evidence) {
  const approval = await getApproval(ctx, directory, slug);
  if (!approval || approval.planHash !== planHash(plan) || !isManagedPlan(plan)) return;
  const feature = planFeature(plan, featureId);
  if (!feature) return;
  const provenance = await getProvenance(ctx, directory, slug);
  const contract = featureFingerprint(feature);
  let record = provenance.features?.[featureId];
  if (record && record.contract !== contract) {
    provenance.history = [...(provenance.history ?? []), historyEntry(record)].slice(-100);
    record = null;
  }
  if (!record) record = { contract, state: "not_started", evidence: null, closure: null, tasks: {}, history: [] };
  record.state = state;
  record.evidence = evidence ?? null;
  if (state !== "passing") record.closure = null;
  provenance.features = { ...(provenance.features ?? {}), [featureId]: record };
  provenance.planHash = approval.planHash;
  await saveProvenance(ctx, directory, slug, provenance);
}

export default {
  ...Plugin.define({
    id: "forge-policy",
    async setup(ctx) {
      const major = Number(String(ctx.app.version ?? "").split(".")[0]);
      if (Number.isFinite(major) && major < 2) return;
      const registrations = [];
      const permissionEvents = new AbortController();
      registrations.push({ dispose: async () => permissionEvents.abort() });
      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({ types: ["session.created", "session.agent.selected"], signal: permissionEvents.signal })) {
            const sessionID = event?.data?.sessionID;
            const agent = event?.data?.agent;
            if (sessionID && agent) {
              ROOT_AGENTS.clear();
              await applySessionPermissions(ctx, sessionID, agent);
              ROOT_AGENTS.clear();
            }
          }
        } finally {
          ROOT_AGENTS.clear();
        }
      })().catch(() => {
        ROOT_AGENTS.clear();
      });

      registrations.push(await ctx.rpc.register(ForgeRpc, {
        status: async (input) => {
          const sessionID = typeof input?.sessionID === "string" ? input.sessionID : "";
          if (!sessionID) throw new Error("sessionID is required");
          const rootID = await rootSession(ctx, sessionID);
          const directory = await sessionDirectory(ctx, rootID);
          const requested = typeof input?.slug === "string" ? input.slug : "";
          return statusObject(ctx, rootID, directory, requested);
        },
      }));

      registrations.push(await ctx.tool.hook("execute.before", async (event) => {
        if (!toolAllowedForAgent(event.agent, event.tool)) {
          throw new Error(`[forge:role] ${event.agent} cannot call ${event.tool}.`);
        }
        const rootID = await rootSession(ctx, event.sessionID);
        const directory = await sessionDirectory(ctx, rootID);
        if (BUILDER_AGENTS.has(event.agent) && ["write", "edit", "patch"].includes(event.tool) && (await isForgeSession(ctx, rootID))) {
          const caseInsensitive = isCaseInsensitiveDirectory(directory);
          for (const raw of extractToolPaths(event.tool, event.input)) {
            try {
              const canonical = canonicalCandidate(realDirectory(directory), raw);
              const relative = relativeTo(realDirectory(directory), canonical);
              if (isCanonicalControlAlias(relative, caseInsensitive)) {
                throw new Error(`[forge:ledger] ${relative} is a formal control file. Use the mediated planner draft, approval, and adversary review path.`);
              }
            } catch (error) {
              if (String(error?.message ?? error).startsWith("[forge:ledger]")) throw error;
            }
          }
        }
        if (BUILDER_AGENTS.has(event.agent) && FORMAL_TOOLS.has(event.tool) && (await isForgeSession(ctx, rootID))) {
          const governance = await inspectGovernance(ctx, rootID, directory);
          const formal = formalToolDecision(event.agent, event.tool, event.input, directory, governance);
          if (formal) throw new Error(`[forge:${formal.gate}] ${formal.reason} Next: ${formal.next}`);
        }
        const slug = await getSlug(ctx, rootID, directory);
        const plan = slug ? readPlan(directory, slug) : null;
        const approval = slug ? await getApproval(ctx, directory, slug) : null;
        const builders = slug ? await getBuilders(ctx, rootID, slug) : [];
        const ledgerExists = slug ? existsSync(planPath(directory, slug)) : false;
        const decision = decideTool({
          agent: event.agent,
          tool: event.tool,
          input: event.input,
          cwd: directory,
          plan,
          approval,
          builders,
          sessionID: event.sessionID,
          ledgerExists,
        });
        if (decision.effect === "deny") {
          throw new Error(`[forge:${decision.gate}] ${decision.reason} Next: ${decision.next}`);
        }
      }));

      registrations.push(await ctx.tool.hook("execute.after", async (event) => {
        if (event.status !== "completed") return;
        const rootID = await rootSession(ctx, event.sessionID);
        const directory = await sessionDirectory(ctx, rootID);
        const slug = await getSlug(ctx, rootID, directory);
        if (!slug) return;
        const paths = extractToolPaths(event.tool, event.input).map((item) => relativeTo(directory, item));
        if (FILE_MUTATING_TOOLS.has(event.tool) && BUILDER_AGENTS.has(event.agent)) {
          const plan = readPlan(directory, slug);
          const provenance = {
            project: realDirectory(directory),
            slug,
            planHash: plan ? planHash(plan) : null,
          };
          const featurePaths = builderFeaturePaths(plan, paths);
          const observedPaths = [...new Set(paths.map((item) => normalizePath(item)).filter(Boolean))].sort();
          if (featurePaths.size === 0) {
            await addBuilder(ctx, rootID, slug, event.sessionID, { ...provenance, featureId: null, paths: observedPaths });
          } else {
            for (const [featureId, featureFiles] of featurePaths) {
              await addBuilder(ctx, rootID, slug, event.sessionID, { ...provenance, featureId, paths: featureFiles });
            }
          }
        }
        const counters = COUNTERS.get(rootID) ?? { reads: 0, searches: 0, edits: 0, tools: 0, notified: false };
        counters.tools += 1;
        if (event.tool === "read") counters.reads += 1;
        if (event.tool === "grep" || event.tool === "glob") counters.searches += 1;
        if (FILE_MUTATING_TOOLS.has(event.tool)) counters.edits += 1;
        COUNTERS.set(rootID, counters);
        if (!counters.notified && (counters.reads >= 8 || counters.searches >= 6 || counters.tools >= 20 || counters.edits >= 5)) {
          counters.notified = true;
          await sendNotice(ctx, event.sessionID, "[forge:context] Context budget crossed. Consider delegating or sharding the next bounded unit.");
        }
      }));

      registrations.push(await ctx.permission.hook("evaluate", async (event) => {
        if (event.effect === "deny") return;
        const rootID = await rootSession(ctx, event.sessionID);
        const decision = decidePermission({ action: event.action, resources: event.resources });
        if (decision.effect === "allow") return;
        if (decision.effect === "ask") {
          event.effect = decision.effect;
          event.message = `${decision.reason} ${decision.next ?? ""}`.trim();
          return;
        }
        const directory = await sessionDirectory(ctx, rootID);
        const slug = await getSlug(ctx, rootID, directory);
        const plan = slug ? readPlan(directory, slug) : null;
        if (!plan) {
          event.effect = "deny";
          event.message = "[forge:evidence] Delivery requires an approved plan and current evidence.";
          return;
        }
        const result = await runEvidenceChecks(directory, plan);
        if (!result.applicable) return;
        if (!result.available) {
          event.effect = "deny";
          event.message = `[forge:evidence] ${result.message}`;
          return;
        }
        if (!result.ok) {
          event.effect = "deny";
          event.message = `[forge:evidence] ${result.message}`;
        }
      }));

      registrations.push(await ctx.session.hook("context", async (event) => {
        visibleToolsForAgent(event.agent, event.tools);
        const rootID = await rootSession(ctx, event.sessionID);
        if (!(await isForgeSession(ctx, rootID))) return;
        await applySessionPermissions(ctx, event.sessionID, event.agent);
        if (event.agent !== "forge") delete event.tools.question;
        if (event.agent === "forge") {
          for (const name of GATE_TOOLS) delete event.tools[name];
          for (const name of LEDGER_TOOLS) delete event.tools[name];
          return;
        }
        if (event.agent === "forge-seeker" || event.agent === "forge-planner") {
          for (const name of ["write", "edit", "patch", "shell", "bash"]) delete event.tools[name];
          for (const name of LEDGER_TOOLS) delete event.tools[name];
        }
      }));

      registrations.push(await ctx.session.hook("experimental.idle", async (event) => {
        const rootID = await rootSession(ctx, event.sessionID);
        if (!(await isForgeSession(ctx, rootID))) return;
        const directory = await sessionDirectory(ctx, rootID);
        const slug = await getSlug(ctx, rootID, directory);
        if (!slug) return;
        const plan = readPlan(directory, slug);
        if (!plan) return;
        const backgroundVerify = (event.background ?? []).some((work) => work?.kind === "subagent" && VERIFIER_AGENTS.has(work.agent));
        if (backgroundVerify) return;
        const candidate = await candidateHash(ctx, directory);
        const verified = await ctx.storage.get(verifiedKey(rootID, slug));
        const nudged = await ctx.storage.get(nudgedKey(rootID, slug));
        const decision = decideIdle({
          hasPlan: true,
          candidateHash: candidate,
          lastVerifiedHash: verified?.hash ?? null,
          nudgedHash: typeof nudged === "string" ? nudged : null,
          hasBackgroundVerify: false,
        });
        if (!decision.nudge) return;
        await ctx.storage.set(nudgedKey(rootID, slug), decision.candidateHash);
        await sendNotice(ctx, event.sessionID, `[forge:verify] Unverified changes since ${String(decision.candidateHash).slice(0, 8)} for ${slug}. Dispatch verify/adversary or record evidence before claiming done.`, true);
      }));

      registrations.push(await ctx.command.transform((editor) => {
        for (const legacy of ["fast", "auto", "strict"]) {
          editor.add({
            name: `forge:${legacy}`,
            description: `Deprecated: Forge obligations are always on; /forge:${legacy} changes nothing`,
            execute: async ({ sessionID }) => {
              await sendNotice(ctx, sessionID, `[forge:migration] /forge:${legacy} is retired. Forge obligations are always on; there is no mode to set and no state was written.`);
            },
          });
        }
        editor.add({
          name: "forge:approve",
          description: "Approve the current Forge managed draft by project, slug, and content hash",
          execute: async ({ sessionID, prompt }) => {
            const rootID = await rootSession(ctx, sessionID);
            if (!(await isForgeSession(ctx, rootID))) {
              await sendNotice(ctx, sessionID, SCOPE_MESSAGE);
              return;
            }
            const directory = await sessionDirectory(ctx, rootID);
            const requested = commandArgument(prompt);
            const resolved = await resolveSlug(ctx, rootID, directory, requested);
            if (resolved.ambiguous) {
              await sendNotice(ctx, sessionID, "[forge:approval] Multiple Forge plans exist. Provide a slug: /forge:approve <slug>.");
              return;
            }
            const slug = resolved.slug;
            if (!slug) {
              await sendNotice(ctx, sessionID, "[forge:approval] No active feature slug. Run /forge:use <slug> first.");
              return;
            }
            const result = await approveSlug(ctx, rootID, directory, slug);
            await sendNotice(ctx, sessionID, `[forge:approval] ${result.message}`);
          },
        });
        editor.add({
          name: "forge:status",
          description: "Show the active Forge plan, approval, and evidence state",
          execute: async ({ sessionID, prompt }) => {
            const rootID = await rootSession(ctx, sessionID);
            const directory = await sessionDirectory(ctx, rootID);
            const requested = commandArgument(prompt);
            await sendNotice(ctx, sessionID, await statusText(ctx, rootID, directory, requested));
          },
        });
        editor.add({
          name: "forge:use",
          description: "Select the active Forge feature slug",
          execute: async ({ sessionID, prompt }) => {
            const rootID = await rootSession(ctx, sessionID);
            if (!(await isForgeSession(ctx, rootID))) {
              await sendNotice(ctx, sessionID, SCOPE_MESSAGE);
              return;
            }
            const slug = commandArgument(prompt);
            if (!slug) {
              await sendNotice(ctx, sessionID, "[forge:use] Provide a slug.");
              return;
            }
            await ctx.storage.set(slugKey(rootID), slug);
            await sendNotice(ctx, sessionID, `[forge:use] Active slug: ${slug}`);
          },
        });
      }));

      registrations.push(await ctx.tool.transform((editor) => {
        editor.add({
          name: "forge_status",
          description: "Read the active Forge plan, approval, planned files, and evidence freshness.",
          options: { codemode: false },
          input: {
            type: "object",
            properties: { slug: { type: "string" } },
            additionalProperties: false,
          },
          execute: async (input, context) => {
            const rootID = await rootSession(ctx, context.sessionID);
            const directory = await sessionDirectory(ctx, rootID);
            const requested = typeof input?.slug === "string" ? input.slug : "";
            return { content: await statusText(ctx, rootID, directory, requested) };
          },
        });
        editor.add({
          name: "forge_use",
          description: "Select the active Forge feature slug for this session.",
          options: { codemode: false },
          input: {
            type: "object",
            properties: { slug: { type: "string" } },
            required: ["slug"],
            additionalProperties: false,
          },
          execute: async (input, context) => {
            const rootID = await rootSession(ctx, context.sessionID);
            if (!(await isForgeSession(ctx, rootID))) throw new Error(SCOPE_MESSAGE);
            const slug = typeof input?.slug === "string" ? input.slug.trim() : "";
            if (!slug) return { content: "Missing slug." };
            await ctx.storage.set(slugKey(rootID), slug);
            return { content: `Active slug: ${slug}` };
          },
        });
        editor.add({
          name: PLANNER_DRAFT_TOOL,
          description: "Write a managed Forge plan draft under .forge/<slug>/draft; planner child only.",
          options: { codemode: false },
          input: {
            type: "object",
            properties: {
              slug: { type: "string" },
              plan: { type: "object" },
              content: { type: "string" },
            },
            required: ["slug"],
            additionalProperties: false,
          },
          execute: async (input, context) => {
            const rootID = await rootSession(ctx, context.sessionID);
            if (!(await isForgeSession(ctx, rootID))) throw new Error(SCOPE_MESSAGE);
            const session = await ctx.session.get({ sessionID: context.sessionID });
            const agent = context.agent ?? session?.agent;
            if (agent !== "forge-planner") throw new Error("[forge:draft] Only forge-planner can write a managed draft.");
            if (!session?.parentID) throw new Error("[forge:draft] The planner must be a child of a root forge session.");
            const slug = String(input?.slug ?? "").trim();
            if (!isSafeSlug(slug)) throw new Error(`[forge:draft] Invalid slug ${slug}.`);
            let plan = input?.plan;
            if (!plan && typeof input?.content === "string") {
              try {
                plan = JSON.parse(input.content);
              } catch {
                throw new Error("[forge:draft] content must be a JSON plan.");
              }
            }
            const validation = validateManagedPlan(plan, slug);
            if (!validation.ok) throw new Error(`[forge:draft] ${validation.error}`);
            const normalized = normalizeDraftProgress(validation.plan);
            normalized.updatedAt = new Date().toISOString();
            const directory = await sessionDirectory(ctx, rootID);
            const directoryPath = ensureBoundedDirectory(directory, path.join(".forge", slug, "draft"));
            writeJsonAtomic(path.join(directoryPath, "feature-list.json"), normalized);
            await ctx.storage.set(draftRegistrationKey(directory, slug), {
              version: 1,
              slug,
              project: realDirectory(directory),
              draftHash: hashJson(normalized),
              planHash: planHash(normalized),
              registeredAt: new Date().toISOString(),
              sessionID: context.sessionID,
            });
            await ctx.storage.set(slugKey(rootID), slug);
            return { content: `Draft ${slug} written to .forge/${slug}/draft/feature-list.json (planHash ${planHash(normalized).slice(0, 8)}). No product files were written.` };
          },
        });
        editor.add({
          name: ADVERSARY_RECORD_TOOL,
          description: "Record a finding, request, evidence pointer, or explicit review outcome under .forge/<slug>/adversary; never executes requested checks.",
          options: { codemode: false },
          input: {
            type: "object",
            properties: {
              slug: { type: "string" },
              kind: { type: "string" },
              featureId: { type: "string" },
              summary: { type: "string" },
              objective: { type: "string" },
              checkId: { type: "string" },
              requestedCheck: { type: "string" },
              evidence: { type: "string" },
              outcome: { type: "string" },
              delta: { type: "string" },
              observations: { type: "string" },
              confirmed: { type: "boolean" },
              stale: { type: "boolean" },
            },
            required: ["kind", "summary"],
            additionalProperties: false,
          },
          execute: async (input, context) => {
            const rootID = await rootSession(ctx, context.sessionID);
            if (!(await isForgeSession(ctx, rootID))) throw new Error(SCOPE_MESSAGE);
            const session = await ctx.session.get({ sessionID: context.sessionID });
            const agent = context.agent ?? session?.agent;
            if (agent !== "forge-adversary") throw new Error("[forge:record] Only forge-adversary can record.");
            if (!session?.parentID) throw new Error("[forge:record] The adversary must be a child of a root forge session.");
            const kind = String(input?.kind ?? "");
            if (!RECORD_KINDS.includes(kind)) throw new Error(`[forge:record] kind must be ${RECORD_KINDS.join(", ")}.`);
            const rawOutcome = typeof input?.outcome === "string" ? input.outcome.trim() : "";
            const outcome = kind === "review" ? rawOutcome : kind === "evidence" && rawOutcome ? rawOutcome : null;
            if (kind === "review" && !REVIEW_OUTCOMES.includes(outcome)) throw new Error("[forge:record] review outcome must be passing or blocked.");
            if (kind === "evidence" && outcome && !CHECK_OUTCOMES.includes(outcome)) throw new Error(`[forge:record] evidence outcome must be ${CHECK_OUTCOMES.join(", ")}.`);
            if (kind === "evidence" && outcome) {
              if (!isStableObjective(input?.objective)) throw new Error("[forge:risk] an evidence check requires a stable objective.");
              if (!isStableCheckId(input?.checkId)) throw new Error("[forge:risk] an evidence check requires a stable checkId.");
            }
            const summary = String(input?.summary ?? "").trim();
            if (!summary) throw new Error("[forge:record] summary is required.");
            const directory = await sessionDirectory(ctx, rootID);
            const requested = typeof input?.slug === "string" ? input.slug.trim() : "";
            const resolved = await resolveSlug(ctx, rootID, directory, requested);
            if (resolved.ambiguous) throw new Error("[forge:record] Multiple Forge plans exist; provide a slug.");
            const slug = resolved.slug;
            if (!slug) throw new Error("[forge:record] No active feature slug.");
            const planResult = readPlanResult(directory, slug);
            const draftResult = readDraft(directory, slug);
            const canonical = planResult.ok ? planResult.value : null;
            const plan = canonical ?? (draftResult.ok ? draftResult.value : null);
            if (!plan) throw new Error(`[forge:record] No plan or draft for ${slug} in ${directory} (${planResult.error ?? "missing"}).`);
            const featureId = typeof input?.featureId === "string" ? input.featureId.trim() : "";
            if (featureId && !planFeature(plan, featureId)) throw new Error(`[forge:record] Unknown feature ${featureId}.`);
            const planHashValue = planHash(plan);
            const candidate = await candidateHash(ctx, directory);
            const contentIdentity = productContentIdentity(directory);
            const records = await getRecords(ctx, directory, slug);
            const evidence = typeof input?.evidence === "string" ? input.evidence : null;
            const delta = typeof input?.delta === "string" ? input.delta.trim() : "";
            const observations = typeof input?.observations === "string" ? input.observations.trim() : "";
            const feature = featureId ? planFeature(plan, featureId) : null;
            const featureContract = feature ? featureFingerprint(feature) : null;
            let closure = null;
            if (kind === "review" && outcome === "passing") {
              const closureCheck = await validatePassingClosure(ctx, {
                rootID,
                directory,
                slug,
                canonical,
                featureId,
                feature,
                input,
                context,
                planHashValue,
                candidate,
                contentIdentity,
                records,
              });
              const updated = applyFeatureState(canonical, featureId, "passing", evidence);
              if (!updated.ok) throw new Error(`[forge:ledger] ${updated.error}`);
              writePlanAtomic(directory, slug, updated.plan);
              const provenance = await getProvenance(ctx, directory, slug);
              const contract = featureFingerprint(feature);
              let record = provenance.features?.[featureId];
              if (record && record.contract !== contract) {
                provenance.history = [...(provenance.history ?? []), historyEntry(record)].slice(-100);
                record = null;
              }
              if (!record) record = { contract, state: "not_started", evidence: null, closure: null, tasks: {}, history: [] };
              closure = {
                planHash: planHashValue,
                candidate,
                contentIdentity: contentIdentity.digest,
                receipt: closureCheck.receipt,
                risk: closureCheck.risk,
                coverageSessions: closureCheck.coverage.sessions,
                coverageChecks: closureCheck.coverage.checks,
                validationMode: canonical.validationMode ?? null,
                recordedAt: new Date().toISOString(),
                sessionID: context.sessionID,
                reviewId: null,
              };
              record.state = "passing";
              record.evidence = evidence;
              record.closure = closure;
              provenance.features = { ...(provenance.features ?? {}), [featureId]: record };
              provenance.planHash = planHashValue;
              provenance.candidate = candidate;
              provenance.contentIdentity = contentIdentity.digest;
              await saveProvenance(ctx, directory, slug, provenance);
              await ctx.storage.set(verifiedKey(rootID, slug), { hash: contentIdentity.digest, at: new Date().toISOString() });
            }
            const record = {
              version: 1,
              kind,
              outcome,
              confirmed: kind === "finding" ? input?.confirmed === true : false,
              stale: kind === "finding" ? input?.stale === true : false,
              slug,
              featureId: featureId || null,
              featureContract,
              project: realDirectory(directory),
              summary,
              objective: typeof input?.objective === "string" ? input.objective : null,
              checkId: typeof input?.checkId === "string" ? input.checkId : null,
              requestedCheck: typeof input?.requestedCheck === "string" ? input.requestedCheck : null,
              evidence,
              delta: delta || null,
              observations: observations || null,
              planHash: planHashValue,
              candidate,
              contentIdentity: contentIdentity?.digest ?? null,
              sessionID: context.sessionID,
              createdAt: new Date().toISOString(),
              closure,
            };
            const id = createHash("sha256").update(JSON.stringify(record)).digest("hex").slice(0, 16);
            record.id = id;
            if (record.closure) {
              record.closure.reviewId = id;
              const provenance = await getProvenance(ctx, directory, slug);
              const featureRecord = provenance.features?.[featureId];
              if (featureRecord?.closure) {
                featureRecord.closure.reviewId = id;
                await saveProvenance(ctx, directory, slug, provenance);
              }
            }
            const recordDirectory = ensureBoundedDirectory(directory, path.join(".forge", slug, "adversary", "records"));
            writeJsonAtomic(path.join(recordDirectory, `${id}.json`), record);
            await appendRecord(ctx, directory, slug, record);
            if (kind === "review" && outcome === "passing") {
              return { content: `Review passing accepted for ${slug}/${featureId} at .forge/${slug}/adversary/records/${id}.json.` };
            }
            if (kind === "review") {
              return { content: `Review ${outcome} recorded for ${slug}/${featureId} at .forge/${slug}/adversary/records/${id}.json. Feature not passing.` };
            }
            return { content: `Recorded ${kind} for ${slug} at .forge/${slug}/adversary/records/${id}.json. No check was executed.` };
          },
        });
        editor.add({
          name: "forge_task_state",
          description: "Update a task state in the active feature ledger.",
          options: { codemode: false },
          input: {
            type: "object",
            properties: {
              slug: { type: "string" },
              featureId: { type: "string" },
              taskId: { type: "string" },
              state: { type: "string" },
            },
            required: ["featureId", "taskId", "state"],
            additionalProperties: false,
          },
          execute: async (input, context) => {
            const rootID = await rootSession(ctx, context.sessionID);
            if (!(await isForgeSession(ctx, rootID))) throw new Error(SCOPE_MESSAGE);
            if (!BUILDER_AGENTS.has(context.agent)) {
              throw new Error("[forge:ledger] Only builders can update task state.");
            }
            const directory = await sessionDirectory(ctx, rootID);
            const slug = typeof input?.slug === "string" && input.slug ? input.slug : await getSlug(ctx, rootID, directory);
            if (!slug) throw new Error("[forge:ledger] No active feature slug.");
            const plan = readPlan(directory, slug);
            if (!plan) throw new Error(`[forge:ledger] No .forge/${slug}/feature-list.json.`);
            const result = applyTaskState(plan, input.featureId, input.taskId, input.state);
            if (!result.ok) throw new Error(`[forge:ledger] ${result.error}`);
            const task = (planFeature(result.plan, input.featureId)?.tasks ?? []).find((item) => item.id === input.taskId);
            writePlanAtomic(directory, slug, result.plan);
            await recordTaskProvenance(ctx, directory, slug, result.plan, input.featureId, input.taskId, input.state, task?.notes ?? null);
            return { content: `Task ${input.taskId} -> ${input.state}` };
          },
        });
        editor.add({
          name: "forge_feature_state",
          description: "Update non-passing feature state in the active ledger; risk-gated passing is admitted only by forge_adversary_record review.passing.",
          options: { codemode: false },
          input: {
            type: "object",
            properties: {
              slug: { type: "string" },
              featureId: { type: "string" },
              state: { type: "string" },
              evidence: { type: "string" },
            },
            required: ["featureId", "state"],
            additionalProperties: false,
          },
          execute: async (input, context) => {
            const rootID = await rootSession(ctx, context.sessionID);
            if (!(await isForgeSession(ctx, rootID))) throw new Error(SCOPE_MESSAGE);
            if (context.agent === "forge-adversary") {
              throw new Error("[forge:ledger] forge-adversary cannot use forge_feature_state. Use forge_adversary_record review.");
            }
            if (input.state === "passing") {
              throw new Error("[forge:ledger] passing is admitted only by the risk-gated forge_adversary_record review.passing.");
            }
            if (!BUILDER_AGENTS.has(context.agent)) {
              throw new Error("[forge:ledger] Only builders can update non-passing feature state.");
            }
            const directory = await sessionDirectory(ctx, rootID);
            const slug = typeof input?.slug === "string" && input.slug ? input.slug : await getSlug(ctx, rootID, directory);
            if (!slug) throw new Error("[forge:ledger] No active feature slug.");
            const plan = readPlan(directory, slug);
            if (!plan) throw new Error(`[forge:ledger] No .forge/${slug}/feature-list.json.`);
            const result = applyFeatureState(plan, input.featureId, input.state, input.evidence);
            if (!result.ok) throw new Error(`[forge:ledger] ${result.error}`);
            writePlanAtomic(directory, slug, result.plan);
            await recordFeatureProvenance(ctx, directory, slug, result.plan, input.featureId, input.state, null);
            return { content: `Feature ${input.featureId} -> ${input.state}` };
          },
        });
      }));

      return async () => {
        for (const registration of registrations) {
          try {
            await registration.dispose();
          } catch {
            continue;
          }
        }
      };
    },
  }),
  async server() {
    return {};
  },
};
