// Forge TUI entry for OpenCode 2. Loaded from the same plugin directory as the
// server entry (index.js): `<config>/plugins/forge-policy/tui.js`.
//
// Its job is the one thing OpenCode's native UI does not offer: choosing a
// provider/model per Forge agent from inside the TUI. `/models` only changes the
// current session; agents read `model` from their own definition.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const FORGE_AGENT_IDS = ["forge", "forge-worker", "forge-seeker", "forge-planner", "forge-adversary"];
// Disabled on OpenCode: installed never, so never offered.
const DISABLED_AGENT_IDS = new Set(["forge-worker-leaf"]);
export const CUSTOM_VALUE = "__forge_custom__";

export function forgeHome(env = process.env) {
  return env.HOME || os.homedir();
}

export function openCodeConfigRoot(home = forgeHome()) {
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, "opencode");
  return path.join(home, ".config", "opencode");
}

export function agentSearchDirectories(projectDirectory, home = forgeHome()) {
  const directories = [];
  if (projectDirectory) directories.push({ scope: "project", directory: path.join(projectDirectory, ".opencode", "agents") });
  directories.push({ scope: "user", directory: path.join(openCodeConfigRoot(home), "agents") });
  return directories;
}

export function parseAgentFrontmatter(content) {
  const match = /^---(\r?\n)([\s\S]*?)\r?\n---/.exec(content);
  const frontmatter = match ? match[2] : "";
  return {
    description: readScalar(frontmatter, "description"),
    mode: readScalar(frontmatter, "mode"),
    model: readScalar(frontmatter, "model")
  };
}

function readScalar(frontmatter, key) {
  const match = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(frontmatter);
  if (!match) return undefined;
  return unquote(match[1].trim());
}

function unquote(value) {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) return value.slice(1, -1);
  return value;
}

// Replace the top-level `model:` line, or insert it where Forge's renderer puts
// it (after `mode`, else after `description`, else first). Keeping that order is
// what makes a later `forge-ai update` render byte-identical content.
export function setAgentModel(content, model) {
  const match = /^---(\r?\n)([\s\S]*?)\r?\n---/.exec(content);
  if (!match) throw new Error("agent file has no frontmatter");
  const eol = match[1];
  const lines = match[2].split(/\r?\n/);
  const modelIndex = lines.findIndex((line) => /^model\s*:/.test(line));
  const nextLine = `model: ${model}`;
  if (modelIndex >= 0) {
    lines[modelIndex] = nextLine;
  } else {
    const modeIndex = lines.findIndex((line) => /^mode\s*:/.test(line));
    const descriptionIndex = lines.findIndex((line) => /^description\s*:/.test(line));
    const at = modeIndex >= 0 ? modeIndex + 1 : descriptionIndex >= 0 ? descriptionIndex + 1 : 0;
    lines.splice(at, 0, nextLine);
  }
  return `---${eol}${lines.join(eol)}${eol}---${content.slice(match[0].length)}`;
}

export function listInstalledAgents(projectDirectory, home = forgeHome()) {
  const found = new Map();
  for (const { scope, directory } of agentSearchDirectories(projectDirectory, home)) {
    let names;
    try {
      names = readdirSync(directory);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".md")) continue;
      const id = name.slice(0, -3);
      if (!FORGE_AGENT_IDS.includes(id) || DISABLED_AGENT_IDS.has(id) || found.has(id)) continue;
      const file = path.join(directory, name);
      let content;
      try {
        content = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const frontmatter = parseAgentFrontmatter(content);
      found.set(id, { id, file, scope, description: frontmatter.description, mode: frontmatter.mode, model: frontmatter.model, content });
    }
  }
  return FORGE_AGENT_IDS.filter((id) => found.has(id)).map((id) => found.get(id));
}

export function normalizeModels(rawModels, providers = []) {
  const providerNames = new Map();
  for (const provider of providers) {
    if (provider && typeof provider.id === "string") providerNames.set(provider.id, typeof provider.name === "string" ? provider.name : provider.id);
  }
  const models = [];
  const seen = new Set();
  for (const raw of rawModels ?? []) {
    const providerID = typeof raw?.providerID === "string" ? raw.providerID : typeof raw?.provider === "string" ? raw.provider : undefined;
    const modelID = typeof raw?.modelID === "string" ? raw.modelID : typeof raw?.id === "string" ? raw.id : undefined;
    if (!providerID || !modelID) continue;
    const value = `${providerID}/${modelID}`;
    if (seen.has(value)) continue;
    seen.add(value);
    models.push({
      value,
      providerID,
      providerName: providerNames.get(providerID) ?? providerID,
      name: typeof raw.name === "string" && raw.name ? raw.name : modelID,
      variants: Array.isArray(raw.variants) ? raw.variants.map((variant) => variant?.id).filter((id) => typeof id === "string" && id) : []
    });
  }
  return models;
}

export function modelOptions(models, current) {
  const options = [];
  if (current && !models.some((model) => model.value === current)) {
    options.push({ title: `Current · ${current}`, value: current, description: current });
  }
  for (const model of models) {
    options.push({ title: `${model.providerName} · ${model.name}`, value: model.value, description: model.value, category: model.providerName });
    for (const variant of model.variants) {
      const value = `${model.value}#${variant}`;
      options.push({ title: `↳ ${model.name} (${variant})`, value, description: value, category: model.providerName });
    }
  }
  options.push({ title: "Custom…", value: CUSTOM_VALUE, description: "Type provider/model#variant" });
  return dedupeOptions(options);
}

function dedupeOptions(options) {
  const seen = new Set();
  return options.filter((option) => {
    if (seen.has(option.value)) return false;
    seen.add(option.value);
    return true;
  });
}

export function applyAgentModel({ agent, model, home = forgeHome() }) {
  const nextContent = setAgentModel(agent.content, model);
  writeAtomic(agent.file, nextContent);
  const state = agentStateFiles(agent, home);
  if (state) {
    const manifest = readJson(state.manifestPath);
    if (manifest && Array.isArray(manifest.entries)) {
      const entry = manifest.entries.find((item) => item && item.path === agent.file);
      if (entry) {
        entry.checksum = sha256(nextContent);
        writeJsonAtomic(state.manifestPath, manifest);
      }
    }
    const preferences = readJson(state.preferencesPath) ?? {};
    const opencode = preferences.opencode && typeof preferences.opencode === "object" && !Array.isArray(preferences.opencode) ? preferences.opencode : {};
    opencode[agent.id] = model;
    preferences.opencode = opencode;
    writeJsonAtomic(state.preferencesPath, preferences);
  }
  return nextContent;
}

export function agentStateFiles(agent, home = forgeHome()) {
  const stateRoot = path.join(home, ".forge", "state");
  if (agent.scope === "user") {
    return {
      manifestPath: path.join(stateRoot, "user-manifest.json"),
      preferencesPath: path.join(stateRoot, "user-model-preferences.json")
    };
  }
  let names;
  try {
    names = readdirSync(path.join(stateRoot, "projects"));
  } catch {
    return undefined;
  }
  for (const name of names) {
    const manifestPath = path.join(stateRoot, "projects", name, "manifest.json");
    const manifest = readJson(manifestPath);
    if (manifest && Array.isArray(manifest.entries) && manifest.entries.some((entry) => entry && entry.path === agent.file)) {
      return { manifestPath, preferencesPath: path.join(path.dirname(manifestPath), "model-preferences.json") };
    }
  }
  return undefined;
}

export function setup(context) {
  const keymap = context?.keymap;
  const dialog = context?.ui?.dialog;
  if (typeof keymap?.layer !== "function") return;
  if (typeof dialog?.select !== "function") return;
  keymap.layer(() => ({
    mode: "global",
    priority: 10,
    commands: [
      {
        id: "forge.models",
        title: "Forge: choose agent models",
        group: "Forge",
        palette: true,
        slash: { name: "forge-models" },
        enabled: () => true,
        run: () => runModelPicker(context)
      }
    ],
    bindings: ["forge.models"]
  }));
}

async function runModelPicker(context) {
  const toast = (message, variant = "info") => {
    try {
      context.ui?.toast?.show({ message, variant, title: "Forge" });
    } catch {
      // A missing toast API must not abort the picker.
    }
  };
  const location = context.location ?? context.data?.location?.default?.();
  const projectDirectory = typeof location?.directory === "string" ? location.directory : process.cwd();
  const home = forgeHome();
  const agents = listInstalledAgents(projectDirectory, home);
  if (agents.length === 0) {
    toast("No Forge agents found. Install them with forge-ai install --platform opencode.", "warning");
    return;
  }
  const models = await loadModels(context, location);
  for (const agent of agents) {
    const options = modelOptions(models, agent.model);
    const choice = await context.ui.dialog.select({
      title: `Model for ${agent.id}`,
      current: agent.model,
      options,
      search: (query, items) => {
        const needle = String(query ?? "").trim().toLowerCase();
        if (!needle) return items;
        return items.filter((item) => `${item.title} ${item.description ?? ""} ${item.value}`.toLowerCase().includes(needle));
      }
    });
    if (choice === undefined) return;
    let model = choice;
    if (model === CUSTOM_VALUE) {
      const typed = await context.ui.dialog.prompt({ title: `Model for ${agent.id}`, placeholder: "provider/model#variant" });
      if (typed === undefined) return;
      model = String(typed).trim();
      if (!/^[^/\s]+\/.+/.test(model)) {
        toast(`Invalid model id: ${model}`, "error");
        return;
      }
    }
    if (!model || model === agent.model) continue;
    try {
      applyAgentModel({ agent, model, home });
      toast(`${agent.id} → ${model}`, "success");
    } catch (error) {
      toast(`Could not set ${agent.id}: ${error?.message ?? error}`, "error");
      return;
    }
  }
}

async function loadModels(context, location) {
  const modelApi = context.data?.location?.model;
  if (modelApi && typeof modelApi.list === "function") {
    try {
      if (typeof modelApi.sync === "function") await modelApi.sync(location);
      const raw = modelApi.list(location) ?? [];
      const providerApi = context.data?.location?.provider;
      let providers = [];
      if (providerApi && typeof providerApi.list === "function") {
        if (typeof providerApi.sync === "function") await providerApi.sync(location);
        providers = providerApi.list(location) ?? [];
      }
      const models = normalizeModels(raw, providers);
      if (models.length > 0) return models;
    } catch (error) {
      console.warn("[forge:models] could not read the model catalog:", error?.message ?? error);
    }
  }
  return [];
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function writeJsonAtomic(file, value) {
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

function writeAtomic(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, file);
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

export default { id: "forge-models", setup };
