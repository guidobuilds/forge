import { agentAllowlistPattern } from './claude-known.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const toolNamePattern = /^[A-Za-z0-9_*-]+$/;
const patternBodyPattern = /^[^,\n]+$/;

export function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && (toolNamePattern.test(item) || agentAllowlistPattern.test(item))) ? value : undefined;
}

export function patternList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0 && patternBodyPattern.test(item)) ? value : undefined;
}

export function tomlString(value: string): string {
  return JSON.stringify(value);
}

const OPENCODE_PERMISSION_EFFECTS = new Set(['allow', 'deny', 'ask']);
const OPENCODE_PERMISSION_RULES_MAX = 64;

export function isOpenCodePermissions(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0 || value.length > OPENCODE_PERMISSION_RULES_MAX) return false;
  return value.every((rule) => {
    if (!isRecord(rule)) return false;
    const keys = Object.keys(rule);
    if (keys.length !== 3) return false;
    return typeof rule.action === 'string' && rule.action.length > 0
      && typeof rule.resource === 'string' && rule.resource.length > 0
      && typeof rule.effect === 'string' && OPENCODE_PERMISSION_EFFECTS.has(rule.effect);
  });
}
