import { access, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic, type ManifestLocation } from './manifest.js';
import type { Scope } from './model.js';
import { openCodeUserConfigRoot } from './paths.js';

// OpenCode V2 selects the primary agent for new sessions from the root `default_agent` key
// (https://opencode.ai/docs/agents#selection). Forge installs `forge` as `mode: primary`, but
// OpenCode still starts on `build` until the user points that key at it. These helpers edit the
// user's config in place: JSON is merged and re-serialized, JSONC is edited textually so comments
// and trailing commas survive. Anything that cannot be edited safely is reported, never guessed.
export type OpenCodeConfigChange = {
  path: string;
  status: 'created' | 'updated' | 'unchanged' | 'removed' | 'skipped';
  reason?: string;
};

export type OpenCodeConfigTarget = {
  path: string;
  // `opencode.json` and `opencode.jsonc` both present: OpenCode's precedence between them is not
  // documented, so Forge edits the `.json` one and reports the ambiguity instead of creating a
  // third file or silently picking the wrong one.
  hasBothFormats: boolean;
};

export type DefaultAgentRecord = {
  platform: 'opencode';
  agent: string;
  configPath: string;
};

export type OpenCodeDefaultAgentAction = {
  action: 'set' | 'remove';
  agent: string;
  configPath: string;
  recordPath: string;
  hasBothFormats: boolean;
};

export async function resolveOpenCodeConfigTarget(scope: Scope, cwd: string, home: string): Promise<OpenCodeConfigTarget> {
  const directory = scope === 'user' ? openCodeUserConfigRoot(home) : cwd;
  const jsonPath = path.join(directory, 'opencode.json');
  const jsoncPath = path.join(directory, 'opencode.jsonc');
  const [hasJson, hasJsonc] = await Promise.all([fileExists(jsonPath), fileExists(jsoncPath)]);
  if (hasJson) return { path: jsonPath, hasBothFormats: hasJsonc };
  if (hasJsonc) return { path: jsoncPath, hasBothFormats: false };
  return { path: jsonPath, hasBothFormats: false };
}

export async function setOpenCodeDefaultAgent(configPath: string, agent: string, options: { dryRun?: boolean } = {}): Promise<OpenCodeConfigChange> {
  let original: string | undefined;
  try {
    original = await readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (original === undefined || original.trim() === '') {
    if (!options.dryRun) {
      await mkdir(path.dirname(configPath), { recursive: true });
      await writeFileAtomic(configPath, createConfig(agent));
    }
    return { path: configPath, status: 'created' };
  }
  const planned = planSetDefaultAgent(original, agent);
  if (planned === undefined) {
    return { path: configPath, status: 'skipped', reason: 'the config is not a JSON object Forge can edit safely' };
  }
  if (planned === original) return { path: configPath, status: 'unchanged' };
  if (!options.dryRun) await writeFileAtomic(await resolveWriteTarget(configPath), planned);
  return { path: configPath, status: 'updated' };
}

export async function removeOpenCodeDefaultAgent(configPath: string, agent: string, options: { dryRun?: boolean } = {}): Promise<OpenCodeConfigChange> {
  let original: string | undefined;
  try {
    original = await readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { path: configPath, status: 'unchanged' };
  }
  const planned = planRemoveDefaultAgent(original, agent);
  if (planned === undefined) {
    return { path: configPath, status: 'skipped', reason: 'the config is not a JSON object Forge can edit safely' };
  }
  if (planned === original) return { path: configPath, status: 'unchanged' };
  if (!options.dryRun) await writeFileAtomic(await resolveWriteTarget(configPath), planned);
  return { path: configPath, status: 'removed' };
}

export async function previewOpenCodeDefaultAgent(action: OpenCodeDefaultAgentAction): Promise<OpenCodeConfigChange> {
  return applyOpenCodeDefaultAgent(action, { dryRun: true });
}

export async function applyOpenCodeDefaultAgent(action: OpenCodeDefaultAgentAction, options: { dryRun?: boolean } = {}): Promise<OpenCodeConfigChange> {
  return action.action === 'set'
    ? setOpenCodeDefaultAgent(action.configPath, action.agent, options)
    : removeOpenCodeDefaultAgent(action.configPath, action.agent, options);
}

export function defaultAgentRecordPath(location: ManifestLocation): string {
  // Beside the manifest, like model-preferences.json: ManifestEntry is rebuilt from scratch on
  // every run, so this decision cannot live inside it without being lost.
  return path.join(path.dirname(location.manifestPath), 'default-agent.json');
}

export async function loadDefaultAgentRecord(recordPath: string): Promise<DefaultAgentRecord | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(recordPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    if (error instanceof SyntaxError) {
      console.error(`state file corrupt at ${recordPath}; ignoring it.`);
      return undefined;
    }
    throw error;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (record.platform !== 'opencode' || typeof record.agent !== 'string' || typeof record.configPath !== 'string') return undefined;
  return { platform: 'opencode', agent: record.agent, configPath: record.configPath };
}

export async function saveDefaultAgentRecord(recordPath: string, record: DefaultAgentRecord | undefined): Promise<void> {
  if (!record) {
    await rm(recordPath, { force: true });
    return;
  }
  await mkdir(path.dirname(recordPath), { recursive: true });
  await writeFileAtomic(recordPath, `${JSON.stringify(record, null, 2)}\n`);
}

async function resolveWriteTarget(filePath: string): Promise<string> {
  // Follow a dotfile symlink so the edit lands in the tracked file instead of replacing the link.
  try {
    return await realpath(filePath);
  } catch {
    return filePath;
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function createConfig(agent: string): string {
  return `${JSON.stringify({ $schema: 'https://opencode.ai/config.json', default_agent: agent }, null, 2)}\n`;
}

function planSetDefaultAgent(content: string, agent: string): string | undefined {
  const parsed = tryParseObject(content);
  if (parsed) {
    if (parsed.default_agent === agent) return content;
    // Keep existing key order; a missing key is appended at the end.
    return `${JSON.stringify({ ...parsed, default_agent: agent }, null, 2)}\n`;
  }
  const existing = findJsonProperty(content, 'default_agent');
  if (existing) {
    if (existing.kind !== 'string') return undefined;
    if (existing.value === agent) return content;
    return `${content.slice(0, existing.valueStart)}${JSON.stringify(agent)}${content.slice(existing.valueEnd)}`;
  }
  const brace = findRootObjectBrace(content);
  if (brace < 0) return undefined;
  // JSONC accepts trailing commas, and this path only runs when the file is not strict JSON.
  return `${content.slice(0, brace + 1)}\n  "default_agent": ${JSON.stringify(agent)},${content.slice(brace + 1)}`;
}

function planRemoveDefaultAgent(content: string, agent: string): string | undefined {
  const parsed = tryParseObject(content);
  if (parsed) {
    if (parsed.default_agent !== agent) return content;
    const { default_agent: _removed, ...rest } = parsed;
    return `${JSON.stringify(rest, null, 2)}\n`;
  }
  const existing = findJsonProperty(content, 'default_agent');
  if (!existing || existing.kind !== 'string' || existing.value !== agent) return content;
  // Remove the whole line when the property owns it; otherwise remove just the property and a
  // following comma. A leftover trailing comma is valid JSONC.
  const lineStart = content.lastIndexOf('\n', existing.keyStart) + 1;
  const lineBreak = content.indexOf('\n', existing.valueEnd);
  const lineEnd = lineBreak === -1 ? content.length : lineBreak + 1;
  const before = content.slice(lineStart, existing.keyStart);
  const after = content.slice(existing.valueEnd, lineBreak === -1 ? content.length : lineBreak);
  if (/^[ \t]*$/.test(before) && /^[ \t]*,?[ \t\r]*$/.test(after)) {
    return `${content.slice(0, lineStart)}${content.slice(lineEnd)}`;
  }
  let end = existing.valueEnd;
  let index = end;
  while (index < content.length && (content[index] === ' ' || content[index] === '\t')) index += 1;
  if (content[index] === ',') end = index + 1;
  return `${content.slice(0, existing.keyStart)}${content.slice(end)}`;
}

function tryParseObject(content: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Not strict JSON; fall through to the JSONC text path.
  }
  return undefined;
}

type JsonProperty =
  | { kind: 'string'; keyStart: number; valueStart: number; valueEnd: number; value: string }
  | { kind: 'other'; keyStart: number };

function findJsonProperty(content: string, key: string): JsonProperty | undefined {
  let index = 0;
  let inLineComment = false;
  let inBlockComment = false;
  while (index < content.length) {
    const char = content[index];
    const next = content[index + 1];
    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      index += 1;
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 2;
      } else index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 2;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 2;
      continue;
    }
    if (char === '"') {
      const keyStart = index;
      const parsedKey = readJsonString(content, index);
      index = parsedKey.end;
      if (parsedKey.value !== key) continue;
      let cursor = index;
      while (cursor < content.length && /\s/.test(content[cursor])) cursor += 1;
      if (content[cursor] !== ':') continue;
      cursor += 1;
      while (cursor < content.length && /\s/.test(content[cursor])) cursor += 1;
      if (content[cursor] !== '"') return { kind: 'other', keyStart };
      const parsedValue = readJsonString(content, cursor);
      return { kind: 'string', keyStart, valueStart: cursor, valueEnd: parsedValue.end, value: parsedValue.value };
    }
    index += 1;
  }
  return undefined;
}

function findRootObjectBrace(content: string): number {
  let index = 0;
  let inLineComment = false;
  let inBlockComment = false;
  while (index < content.length) {
    const char = content[index];
    const next = content[index + 1];
    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      index += 1;
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 2;
      } else index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 2;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 2;
      continue;
    }
    if (char === '"') {
      index = readJsonString(content, index).end;
      continue;
    }
    if (char === '{') return index;
    if (!/\s/.test(char)) return -1;
    index += 1;
  }
  return -1;
}

function readJsonString(content: string, start: number): { end: number; value: string } {
  let index = start + 1;
  let raw = '';
  while (index < content.length) {
    const char = content[index];
    if (char === '\\') {
      raw += content.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char === '"') {
      let value = raw;
      try {
        value = JSON.parse(`"${raw}"`) as string;
      } catch {
        // Keep the raw text when the escape sequence is not valid JSON.
      }
      return { end: index + 1, value };
    }
    raw += char;
    index += 1;
  }
  return { end: content.length, value: raw };
}
