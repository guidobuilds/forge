import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Plugin } from "@opencode/plugin";
import { ForgeRpc } from "./rpc.js";
import {
  BUILDER_AGENTS,
  FILE_MUTATING_TOOLS,
  READ_ONLY_AGENTS,
  VERIFIER_AGENTS,
  applyFeatureState,
  applyTaskState,
  decideIdle,
  decidePermission,
  decideTool,
  extractToolPaths,
  isForgePrimary,
  isPlanLedgerPath,
  isVerificationPath,
  normalizeMode,
  planFiles,
  planHash,
  relativeTo,
  sessionPermissionRules,
} from "./policy.js";

const MODE_KEY = "forge/mode";
const SLUG_KEY = "forge/slug";
const APPROVAL_KEY = "forge/approval";
const VERIFIED_KEY = "forge/verified";
const NUDGED_KEY = "forge/nudged";
const BUILDERS_KEY = "forge/builders";
const PLAN_CACHE = new Map();
const ROOT_AGENTS = new Map();
const COUNTERS = new Map();
const GATE_TOOLS = ["read", "write", "edit", "patch", "shell", "bash", "glob", "grep", "list", "webfetch"];
const LEDGER_TOOLS = ["forge_task_state", "forge_feature_state"];
const SCOPE_MESSAGE = "[forge:scope] Forge policy only applies when the primary agent is forge. Switch to the forge agent first.";

function modeKey(rootID) {
  return `${MODE_KEY}/${rootID}`;
}

function slugKey(rootID) {
  return `${SLUG_KEY}/${rootID}`;
}

function approvalKey(rootID, slug) {
  return `${APPROVAL_KEY}/${rootID}/${slug}`;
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

async function getMode(ctx, rootID) {
  if (!(await isForgeSession(ctx, rootID))) return "fast";
  try {
    return normalizeMode(await ctx.storage.get(modeKey(rootID)));
  } catch {
    return "fast";
  }
}

async function setMode(ctx, rootID, mode) {
  if (!(await isForgeSession(ctx, rootID))) {
    throw new Error(SCOPE_MESSAGE);
  }
  await ctx.storage.set(modeKey(rootID), normalizeMode(mode));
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
  const file = planPath(directory, slug);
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

function discoverSlug(directory) {
  try {
    const entries = readdirSync(forgeRoot(directory), { withFileTypes: true });
    const slugs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => {
        try {
          statSync(planPath(directory, name));
          return true;
        } catch {
          return false;
        }
      });
    return slugs.length === 1 ? slugs[0] : null;
  } catch {
    return null;
  }
}

async function getSlug(ctx, rootID, directory) {
  try {
    const stored = await ctx.storage.get(slugKey(rootID));
    if (typeof stored === "string" && readPlan(directory, stored)) return stored;
  } catch {
    return discoverSlug(directory);
  }
  const discovered = discoverSlug(directory);
  if (discovered) await ctx.storage.set(slugKey(rootID), discovered);
  return discovered;
}

async function getApproval(ctx, rootID, slug) {
  try {
    const value = await ctx.storage.get(approvalKey(rootID, slug));
    return value && typeof value.planHash === "string" ? value : null;
  } catch {
    return null;
  }
}

async function getBuilders(ctx, rootID, slug) {
  try {
    const value = await ctx.storage.get(buildersKey(rootID, slug));
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

async function addBuilder(ctx, rootID, slug, sessionID) {
  const builders = await getBuilders(ctx, rootID, slug);
  if (builders.includes(sessionID)) return;
  await ctx.storage.set(buildersKey(rootID, slug), [...builders, sessionID]);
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

async function runEvidenceChecks(directory, plan) {
  const contracts = evidenceContracts(plan);
  if (contracts.length === 0) return { applicable: false, available: true, ok: true, message: "" };
  const binary = process.env.FORGE_AI_BIN || "forge-ai";
  const failures = [];
  for (const contract of contracts) {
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
    try {
      execFileSync(binary, args, { cwd: directory, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      if (error?.code === "ENOENT") return { applicable: true, available: false, ok: false, message: `${binary} is not available` };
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

async function statusObject(ctx, rootID, directory, requestedSlug) {
  const enabled = await isForgeSession(ctx, rootID);
  if (!enabled) {
    return {
      enabled: false,
      mode: "fast",
      slug: null,
      planHash: null,
      approved: "no",
      plannedFiles: 0,
      lastVerified: null,
      candidate: null,
    };
  }
  const mode = await getMode(ctx, rootID);
  const slug = requestedSlug || await getSlug(ctx, rootID, directory);
  const plan = slug ? readPlan(directory, slug) : null;
  const approval = slug ? await getApproval(ctx, rootID, slug) : null;
  const verified = slug ? await ctx.storage.get(verifiedKey(rootID, slug)) : null;
  const candidate = await candidateHash(ctx, directory);
  return {
    enabled,
    mode,
    slug: slug ?? null,
    planHash: plan ? planHash(plan).slice(0, 12) : null,
    approved: approvalStatus(approval, plan),
    plannedFiles: plan ? planFiles(plan).length : 0,
    lastVerified: verified?.hash ? String(verified.hash).slice(0, 12) : null,
    candidate: candidate ? candidate.slice(0, 12) : null,
  };
}

async function statusText(ctx, rootID, directory, requestedSlug) {
  const status = await statusObject(ctx, rootID, directory, requestedSlug);
  return [
    `runtime: ${status.enabled ? "active" : "inactive"}`,
    `mode: ${status.mode}`,
    `slug: ${status.slug ?? "none"}`,
    `plan: ${status.planHash ?? "none"}`,
    `approved: ${status.approved}`,
    `planned files: ${status.plannedFiles}`,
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
        const rootID = await rootSession(ctx, event.sessionID);
        const mode = await getMode(ctx, rootID);
        if (mode === "fast") return;
        const directory = await sessionDirectory(ctx, rootID);
        const slug = await getSlug(ctx, rootID, directory);
        const plan = slug ? readPlan(directory, slug) : null;
        const approval = slug ? await getApproval(ctx, rootID, slug) : null;
        const builders = slug ? await getBuilders(ctx, rootID, slug) : [];
        const ledgerExists = slug ? existsSync(planPath(directory, slug)) : false;
        const decision = decideTool({
          mode,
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
        if (decision.escalate) {
          await setMode(ctx, rootID, decision.escalate);
          await sendNotice(ctx, event.sessionID, `[forge:risk] Escalated to ${decision.escalate}.`);
        }
      }));

      registrations.push(await ctx.tool.hook("execute.after", async (event) => {
        if (event.status !== "completed") return;
        const rootID = await rootSession(ctx, event.sessionID);
        const mode = await getMode(ctx, rootID);
        if (mode === "fast") return;
        const directory = await sessionDirectory(ctx, rootID);
        const slug = await getSlug(ctx, rootID, directory);
        if (!slug) return;
        const paths = extractToolPaths(event.tool, event.input).map((item) => relativeTo(directory, item));
        if (FILE_MUTATING_TOOLS.has(event.tool) && BUILDER_AGENTS.has(event.agent)) {
          await addBuilder(ctx, rootID, slug, event.sessionID);
        }
        if (VERIFIER_AGENTS.has(event.agent) && paths.some((item) => isVerificationPath(item, slug) || isPlanLedgerPath(item, slug))) {
          const hash = await candidateHash(ctx, directory);
          if (hash) await ctx.storage.set(verifiedKey(rootID, slug), { hash, at: new Date().toISOString() });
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
        const mode = await getMode(ctx, rootID);
        const decision = decidePermission({ mode, action: event.action, resources: event.resources });
        if (decision.effect === "allow") return;
        if (decision.effect === "ask" || decision.effect === "deny") {
          event.effect = decision.effect;
          event.message = `${decision.reason} ${decision.next ?? ""}`.trim();
          return;
        }
        const directory = await sessionDirectory(ctx, rootID);
        const slug = await getSlug(ctx, rootID, directory);
        const plan = slug ? readPlan(directory, slug) : null;
        if (!plan) {
          if (mode === "strict") {
            event.effect = "deny";
            event.message = "[forge:evidence] Strict mode requires a persisted plan before delivery.";
          }
          return;
        }
        const result = await runEvidenceChecks(directory, plan);
        if (!result.applicable) return;
        if (!result.available) {
          if (mode === "strict") {
            event.effect = "deny";
            event.message = `[forge:evidence] ${result.message}`;
          }
          return;
        }
        if (!result.ok) {
          event.effect = "deny";
          event.message = `[forge:evidence] ${result.message}`;
        }
      }));

      registrations.push(await ctx.session.hook("context", async (event) => {
        const rootID = await rootSession(ctx, event.sessionID);
        const mode = await getMode(ctx, rootID);
        if (mode === "fast") return;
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
        const mode = await getMode(ctx, rootID);
        if (mode === "fast") return;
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
          mode,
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
        for (const mode of ["fast", "auto", "strict"]) {
          editor.add({
            name: `forge:${mode}`,
            description: `Set Forge policy mode to ${mode} for this session`,
            execute: async ({ sessionID }) => {
              const rootID = await rootSession(ctx, sessionID);
              try {
                await setMode(ctx, rootID, mode);
              } catch (error) {
                await sendNotice(ctx, sessionID, String(error?.message ?? error));
                return;
              }
              await sendNotice(ctx, sessionID, `[forge:mode] ${mode}`);
            },
          });
        }
        editor.add({
          name: "forge:approve",
          description: "Approve the current Forge plan by content hash",
          execute: async ({ sessionID, prompt }) => {
            const rootID = await rootSession(ctx, sessionID);
            if (!(await isForgeSession(ctx, rootID))) {
              await sendNotice(ctx, sessionID, SCOPE_MESSAGE);
              return;
            }
            const directory = await sessionDirectory(ctx, rootID);
            const requested = commandArgument(prompt);
            const slug = requested || await getSlug(ctx, rootID, directory);
            if (!slug) {
              await sendNotice(ctx, sessionID, "[forge:approval] No active feature slug. Run /forge:use <slug> first.");
              return;
            }
            const plan = readPlan(directory, slug);
            if (!plan) {
              await sendNotice(ctx, sessionID, `[forge:approval] No .forge/${slug}/feature-list.json.`);
              return;
            }
            const hash = planHash(plan);
            await ctx.storage.set(slugKey(rootID), slug);
            await ctx.storage.set(approvalKey(rootID, slug), { planHash: hash, approvedAt: new Date().toISOString() });
            await sendNotice(ctx, sessionID, `[forge:approval] Approved ${slug} @ ${hash.slice(0, 8)}.`);
          },
        });
        editor.add({
          name: "forge:status",
          description: "Show Forge mode, active plan, approval, and evidence state",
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
          description: "Read Forge mode, active plan, approval, planned files, and evidence freshness.",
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
            if (!BUILDER_AGENTS.has(context.agent) && !VERIFIER_AGENTS.has(context.agent)) {
              throw new Error("[forge:ledger] Only builders and verifiers can update task state.");
            }
            const directory = await sessionDirectory(ctx, rootID);
            const slug = typeof input?.slug === "string" && input.slug ? input.slug : await getSlug(ctx, rootID, directory);
            if (!slug) throw new Error("[forge:ledger] No active feature slug.");
            const plan = readPlan(directory, slug);
            if (!plan) throw new Error(`[forge:ledger] No .forge/${slug}/feature-list.json.`);
            const result = applyTaskState(plan, input.featureId, input.taskId, input.state);
            if (!result.ok) throw new Error(`[forge:ledger] ${result.error}`);
            writePlanAtomic(directory, slug, result.plan);
            return { content: `Task ${input.taskId} -> ${input.state}` };
          },
        });
        editor.add({
          name: "forge_feature_state",
          description: "Update a feature state in the active ledger; passing requires an independent verify session and evidence.",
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
            const passing = input.state === "passing";
            if (passing && !VERIFIER_AGENTS.has(context.agent)) {
              throw new Error("[forge:ledger] Only an independent verify session can set a feature to passing.");
            }
            if (!passing && !BUILDER_AGENTS.has(context.agent) && !VERIFIER_AGENTS.has(context.agent)) {
              throw new Error("[forge:ledger] Only builders and verifiers can update feature state.");
            }
            const directory = await sessionDirectory(ctx, rootID);
            const slug = typeof input?.slug === "string" && input.slug ? input.slug : await getSlug(ctx, rootID, directory);
            if (!slug) throw new Error("[forge:ledger] No active feature slug.");
            const builders = await getBuilders(ctx, rootID, slug);
            if (passing && builders.includes(context.sessionID)) {
              throw new Error("[forge:ledger] The builder session cannot certify its own feature.");
            }
            const plan = readPlan(directory, slug);
            if (!plan) throw new Error(`[forge:ledger] No .forge/${slug}/feature-list.json.`);
            if (passing) {
              const verification = path.join(directory, ".forge", slug, "verification.md");
              try {
                statSync(verification);
              } catch {
                throw new Error(`[forge:ledger] Missing .forge/${slug}/verification.md.`);
              }
              const evidence = await runEvidenceChecks(directory, plan);
              if (evidence.applicable && !evidence.ok) throw new Error(`[forge:evidence] ${evidence.message}`);
            }
            const result = applyFeatureState(plan, input.featureId, input.state, input.evidence);
            if (!result.ok) throw new Error(`[forge:ledger] ${result.error}`);
            writePlanAtomic(directory, slug, result.plan);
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
