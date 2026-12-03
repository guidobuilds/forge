import { access } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Platform, Scope, SourceKind } from './model.js';

export function resolveOutputPath(platform: Platform, kind: SourceKind, scope: Scope, name: string, cwd = process.cwd(), home = os.homedir()): string {
  const base = scope === 'user' ? userBase(platform, kind, home) : projectBase(platform, kind, cwd);
  return path.join(base, outputFileName(platform, kind, name));
}

function outputFileName(platform: Platform, kind: SourceKind, name: string): string {
  if (kind === 'plugin') return path.join(name, 'index.js');
  return kind === 'agent' && platform === 'codex'
    ? `${name}.toml`
    : kind === 'agent'
      ? `${name}.md`
      : path.join(name, 'SKILL.md');
}

export function openCodeUserRoots(home: string): { v1: string; v2: string } {
  return { v1: path.join(home, '.config', 'opencode'), v2: path.join(home, '.opencode') };
}

export function resolveOpenCodeUserV2Path(kind: SourceKind, name: string, home: string): string {
  const base = userBase('opencode', kind, home, openCodeUserRoots(home).v2);
  return path.join(base, outputFileName('opencode', kind, name));
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function resolveOpenCodeUserConfigRoot(home: string): Promise<string> {
  const roots = openCodeUserRoots(home);
  if (await pathExists(roots.v1)) return roots.v1;
  if (await pathExists(roots.v2)) return roots.v2;
  return roots.v1;
}

function userBase(platform: Platform, kind: SourceKind, home: string, root?: string): string {
  if (platform === 'opencode') {
    const base = root ?? openCodeUserRoots(home).v1;
    if (kind === 'plugin') return path.join(base, 'plugins');
    return path.join(base, kind === 'agent' ? 'agents' : 'skills');
  }
  if (platform === 'claude') return path.join(home, '.claude', kind === 'agent' ? 'agents' : 'skills');
  if (platform === 'grok') return path.join(home, '.grok', kind === 'agent' ? 'agents' : 'skills');
  return kind === 'agent' ? path.join(home, '.codex', 'agents') : path.join(home, '.agents', 'skills');
}

function projectBase(platform: Platform, kind: SourceKind, cwd: string): string {
  if (platform === 'opencode') {
    if (kind === 'plugin') return path.join(cwd, '.opencode', 'plugins');
    return path.join(cwd, '.opencode', kind === 'agent' ? 'agents' : 'skills');
  }
  if (platform === 'claude') return path.join(cwd, '.claude', kind === 'agent' ? 'agents' : 'skills');
  if (platform === 'grok') return path.join(cwd, '.grok', kind === 'agent' ? 'agents' : 'skills');
  return kind === 'agent' ? path.join(cwd, '.codex', 'agents') : path.join(cwd, '.agents', 'skills');
}

const ALL_PLATFORMS: Platform[] = ['opencode', 'claude', 'codex', 'grok'];
const ALL_KINDS: SourceKind[] = ['agent', 'skill'];

function canonicalizePath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function allowedInstallRoots(scope: Scope, home: string, cwd: string, projectPath?: string): string[] {
  const roots: string[] = [];
  if (scope === 'user') {
    const canonicalHome = canonicalizePath(home);
    for (const platform of ALL_PLATFORMS) {
      for (const kind of ALL_KINDS) roots.push(userBase(platform, kind, canonicalHome));
    }
    roots.push(path.join(openCodeUserRoots(canonicalHome).v1, 'plugins', 'forge-policy'));
    roots.push(path.join(openCodeUserRoots(canonicalHome).v2, 'plugins', 'forge-policy'));
  } else {
    const canonicalProject = canonicalizePath(projectPath ?? cwd);
    for (const platform of ALL_PLATFORMS) {
      for (const kind of ALL_KINDS) roots.push(projectBase(platform, kind, canonicalProject));
    }
    roots.push(path.join(canonicalProject, '.opencode', 'plugins', 'forge-policy'));
  }
  return [...new Set(roots)];
}
