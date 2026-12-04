export type Risk = "normal" | "elevated" | "critical";

export interface Plan {
  schemaVersion?: number;
  slug: string;
  goal?: string;
  updatedAt?: string;
  impact?: string;
  entities?: string[];
  integrations?: string[];
  architectureDelta?: string | { kind: "none" };
  risk?: "low" | "moderate" | "high";
  validationMode?: "runtime" | "static-only";
  features?: Array<{
    id?: string;
    behavior?: string;
    verification?: string;
    archiveWhen?: string;
    risk?: "low" | "moderate" | "high";
    dependencies?: string[];
    state?: string;
    evidence?: unknown;
    tasks?: Array<{
      id?: string;
      title?: string;
      files?: string[];
      expectedOutcome?: string;
      validation?: string;
      state?: string;
      notes?: unknown;
    }>;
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
}

export interface PermissionDecision {
  effect: "allow" | "deny" | "ask" | "check-evidence";
  reason?: string;
  next?: string;
}

export const MUTATING_TOOLS: Set<string>;
export const FILE_MUTATING_TOOLS: Set<string>;
export const READ_ONLY_AGENTS: Set<string>;
export const BUILDER_AGENTS: Set<string>;
export const VERIFIER_AGENTS: Set<string>;
export const SPAWN_AGENTS: Set<string>;
export const PLANNER_DRAFT_TOOL: string;
export const ADVERSARY_RECORD_TOOL: string;
export const FEATURE_STATE_TOOL: string;
export const ADVERSARY_ALLOWED_TOOLS: Set<string>;
export const AGENT_TOOL_ALLOWLISTS: Readonly<Record<string, Set<string>>>;
export const PLAN_RISKS: readonly string[];
export const COVERAGE_RISKS: readonly string[];
export const CHECK_OUTCOMES: readonly string[];
export const VALIDATION_MODES: readonly string[];
export const RECORD_KINDS: readonly string[];
export const REVIEW_OUTCOMES: readonly string[];
export const SLUG_PATTERN: RegExp;
export const ID_PATTERN: RegExp;
export function toolAllowedForAgent(agent: string, tool: string): boolean;
export function visibleToolsForAgent<T extends Record<string, unknown>>(agent: string, tools: T): T;
export function isSafeSlug(value: unknown): boolean;
export function isSafeId(value: unknown): boolean;
export function isRelativePlanPath(value: unknown): boolean;
export function isCanonicalControlRelative(value: unknown): boolean;
export function isCanonicalControlAlias(value: unknown, caseInsensitive?: boolean): boolean;
export function canCloseReview(record: { kind?: string; outcome?: string } | null | undefined): boolean;
export function hasCurrentConfirmedFinding(records: Array<Record<string, unknown>>, planHash: string, featureId: string): Record<string, unknown> | null;
export function appendBoundedRecord(records: Array<Record<string, unknown>>, record: Record<string, unknown>, limit?: number): Array<Record<string, unknown>>;
export function isManagedPlan(plan: unknown): boolean;
export function isStaticOnlyPlan(plan: unknown): boolean;
export function validatePlanShape(plan: unknown, slug: string): { ok: true; plan: Plan } | { ok: false; error: string };
export function validateManagedPlan(plan: unknown, slug: string): { ok: true; plan: Plan } | { ok: false; error: string };
export function normalizeDraftProgress(plan: Plan): Plan;
export function featureFingerprint(feature: unknown): string;
export function featureRisk(plan: Plan | null | undefined, feature: unknown): "low" | "moderate" | "high";
export function isStableObjective(value: unknown): boolean;
export function isStableCheckId(value: unknown): boolean;
export function normalizeCheckKey(value: unknown): string;
export interface BuilderEntry {
  sessionID: string;
  project: string | null;
  slug: string | null;
  planHash: string | null;
  featureId: string | null;
  paths: string[] | null;
}
export function normalizeBuilderEntry(entry: unknown): BuilderEntry | null;
export interface BuilderPathOptions {
  pathEquivalence?: (left: string, right: string) => boolean | "unknown";
}
export function isRecordedBuilder(
  entries: unknown,
  sessionID: string,
  target?: Record<string, unknown>,
  options?: BuilderPathOptions,
): boolean;
export function nonBuilderRecords(
  records: Array<Record<string, unknown>>,
  entries: unknown,
  target?: Record<string, unknown>,
  options?: BuilderPathOptions,
): Array<Record<string, unknown>>;
export interface EffectiveCheck {
  id: string;
  sessionID: string;
  checkId: string;
  objective: string;
}
export function effectivePassedChecks(
  records: Array<Record<string, unknown>>,
  target: {
    featureId: string;
    planHash: string;
    featureContract: string;
    candidate: string | null;
    contentIdentity: string;
    project: string;
  },
  pending?: Record<string, unknown> | null,
): EffectiveCheck[];
export function evaluateRiskCoverage(
  risk: string,
  checks: EffectiveCheck[],
): { ok: true; risk: string; sessions: number; checks: number } | { ok: false; error: string };
export function taskFingerprint(task: unknown): string;
export function mergePlanProgress(previous: Plan | null | undefined, draft: Plan): Plan;
export function changedFeatureIds(previous: Plan | null | undefined, draft: Plan): string[];
export function planFeature(plan: Plan | null | undefined, featureId: string): { id?: string; state?: string; dependencies?: string[]; tasks?: unknown[] } | null;
export const CRITICAL_PATHS: readonly RegExp[];
export const ELEVATED_PATHS: readonly RegExp[];
export const DELIVERY_PATTERNS: readonly RegExp[];
export const DESTRUCTIVE_PATTERNS: readonly RegExp[];

export function isForgePrimary(agent: string): boolean;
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
  action: string;
  resources: readonly string[];
}): PermissionDecision;
export function decideIdle(input: {
  hasPlan: boolean;
  candidateHash: string | null;
  lastVerifiedHash: string | null;
  nudgedHash: string | null;
  hasBackgroundVerify: boolean;
}): { nudge: boolean; candidateHash?: string };
