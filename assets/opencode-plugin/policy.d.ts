export type Mode = "fast" | "auto" | "strict";
export type Risk = "normal" | "elevated" | "critical";

export interface Plan {
  slug: string;
  features?: Array<{
    state?: string;
    evidence?: unknown;
    tasks?: Array<{ files?: string[]; state?: string; notes?: unknown }>;
  }>;
}

export interface Approval {
  planHash: string;
  approvedAt: string;
}

export interface ToolDecision {
  effect: "allow" | "deny";
  gate?: string;
  reason?: string;
  next?: string;
  escalate?: Mode;
}

export interface PermissionDecision {
  effect: "allow" | "deny" | "ask" | "check-evidence";
  reason?: string;
  next?: string;
}

export const MODES: readonly Mode[];
export const DEFAULT_MODE: Mode;
export const MUTATING_TOOLS: Set<string>;
export const FILE_MUTATING_TOOLS: Set<string>;
export const READ_ONLY_AGENTS: Set<string>;
export const BUILDER_AGENTS: Set<string>;
export const VERIFIER_AGENTS: Set<string>;
export const SPAWN_AGENTS: Set<string>;
export const CRITICAL_PATHS: readonly RegExp[];
export const ELEVATED_PATHS: readonly RegExp[];
export const DELIVERY_PATTERNS: readonly RegExp[];
export const DESTRUCTIVE_PATTERNS: readonly RegExp[];

export function isMode(value: unknown): value is Mode;
export function isForgePrimary(agent: string): boolean;
export function normalizeMode(value: unknown): Mode;
export function normalizePath(value: unknown): string;
export function relativeTo(cwd: string, value: unknown): string;
export function matchesAny(value: unknown, patterns: readonly RegExp[]): boolean;
export function classifyRisk(paths: readonly string[], commands?: readonly string[]): Risk;
export function isDeliveryCommand(resources: readonly string[]): boolean;
export function isDestructiveCommand(resources: readonly string[]): boolean;
export function writesLedger(command: string): boolean;
export const TASK_STATES: readonly string[];
export const FEATURE_STATES: readonly string[];
export function applyTaskState(
  plan: Plan,
  featureId: string,
  taskId: string,
  state: string,
): { ok: true; plan: Plan } | { ok: false; error: string };
export function applyFeatureState(
  plan: Plan,
  featureId: string,
  state: string,
  evidence?: string,
): { ok: true; plan: Plan } | { ok: false; error: string };
export function sessionPermissionRules(
  agent: string,
  directory: string,
): Array<{ action: string; resource: string; effect: string }>;
export function extractToolPaths(tool: string, input: unknown): string[];
export function planFiles(plan: Plan | null | undefined): string[];
export function normalizePlan(plan: Plan | null | undefined): Plan;
export function planHash(plan: Plan | null | undefined): string;
export function isForgePath(value: unknown, slug: string): boolean;
export function isPlanLedgerPath(value: unknown, slug: string): boolean;
export function isVerificationPath(value: unknown, slug: string): boolean;
export function isAdversaryPath(value: unknown, slug: string): boolean;
export function decideTool(input: {
  mode: Mode;
  agent: string;
  tool: string;
  input: unknown;
  cwd: string;
  plan: Plan | null;
  approval: Approval | null;
  builders?: readonly string[];
  sessionID: string;
  ledgerExists?: boolean;
}): ToolDecision;
export function decidePermission(input: {
  mode: Mode;
  action: string;
  resources: readonly string[];
}): PermissionDecision;
export function decideIdle(input: {
  mode: Mode;
  hasPlan: boolean;
  candidateHash: string | null;
  lastVerifiedHash: string | null;
  nudgedHash: string | null;
  hasBackgroundVerify: boolean;
}): { nudge: boolean; candidateHash?: string };
