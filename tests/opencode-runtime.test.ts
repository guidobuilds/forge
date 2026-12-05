import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const runtime = await import(new URL('../../assets/opencode-plugin/policy.js', import.meta.url).href);

test('rpc status schema matches the no-modes status shape', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'forge-rpc-schema-'));
  try {
    const stub = path.join(root, 'stub-rpc.mjs');
    await writeFile(stub, 'export const Rpc = { define: (config) => config };\n');
    const source = await readFile(new URL('../../assets/opencode-plugin/rpc.js', import.meta.url), 'utf8');
    const file = path.join(root, 'rpc.mjs');
    await writeFile(file, source.replace('"@opencode/plugin/rpc"', JSON.stringify(pathToFileURL(stub).href)));
    const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
    const schema = mod.ForgeRpc.methods.status.output;
    assert.equal('mode' in schema.properties, false);
    assert.equal(schema.required.includes('mode'), false);
    assert.deepEqual(schema.required, ['enabled', 'slug', 'planHash', 'approved', 'plannedFiles', 'lastVerified', 'candidate']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
const {
  ADVERSARY_ALLOWED_TOOLS,
  AGENT_TOOL_ALLOWLISTS,
  PLANNER_DRAFT_TOOL,
  ADVERSARY_RECORD_TOOL,
  appendBoundedRecord,
  effectivePassedChecks,
  evaluateRiskCoverage,
  featureRisk,
  hasCurrentConfirmedFinding,
  changedFeatureIds,
  isCanonicalControlAlias,
  isCanonicalControlRelative,
  isManagedPlan,
  isRecordedBuilder,
  nonBuilderRecords,
  isSafeSlug,
  isStaticOnlyPlan,
  isStableCheckId,
  mergePlanProgress,
  RECORD_KINDS,
  REVIEW_OUTCOMES,
  toolAllowedForAgent,
  validateManagedPlan,
  visibleToolsForAgent,
} = runtime;

test('adversary runtime boundary allows read-only inspection and the single mediated record tool', () => {
  for (const tool of ['read', 'glob', 'grep', 'webfetch', 'websearch', 'skill', 'forge_status', ADVERSARY_RECORD_TOOL]) {
    assert.equal(toolAllowedForAgent('forge-adversary', tool), true, `${tool} must be allowed`);
  }
  for (const tool of ['shell', 'bash', 'edit', 'write', 'patch', 'execute', 'subagent', 'question', 'canary_mark', PLANNER_DRAFT_TOOL, 'forge_feature_state', 'forge_task_state']) {
    assert.equal(toolAllowedForAgent('forge-adversary', tool), false, `${tool} must be denied`);
  }
  assert.ok(ADVERSARY_ALLOWED_TOOLS.has('read'));
  assert.equal(ADVERSARY_ALLOWED_TOOLS.has('forge_feature_state'), false);
  assert.deepEqual([...RECORD_KINDS].sort(), ['evidence', 'finding', 'request', 'review']);
  assert.deepEqual([...REVIEW_OUTCOMES].sort(), ['blocked', 'passing']);
  assert.equal(isCanonicalControlRelative('.forge/demo/feature-list.json'), true);
  assert.equal(isCanonicalControlRelative('.forge/demo/verification.md'), true);
  assert.equal(isCanonicalControlRelative('.forge/demo/notes.md'), false);
  assert.equal(isCanonicalControlRelative('feature-list.json'), false);
  assert.equal(isCanonicalControlAlias('.FORGE/DEMO/Feature-List.JSON', false), false);
  assert.equal(isCanonicalControlAlias('.FORGE/DEMO/Feature-List.JSON', true), true);
  assert.equal(isCanonicalControlAlias('.FORGEX/DEMO/feature-list.json', true), false);
});

test('adversary tool visibility removes native execution tools but keeps fixture tools', () => {
  const tools: Record<string, unknown> = {
    read: {},
    glob: {},
    grep: {},
    webfetch: {},
    websearch: {},
    skill: {},
    forge_status: {},
    forge_use: {},
    forge_task_state: {},
    forge_feature_state: {},
    [ADVERSARY_RECORD_TOOL]: {},
    [PLANNER_DRAFT_TOOL]: {},
    canary_mark: {},
    edit: {},
    write: {},
    patch: {},
    shell: {},
    bash: {},
    execute: {},
    subagent: {},
    question: {},
  };
  const visible = visibleToolsForAgent('forge-adversary', tools);
  assert.deepEqual(Object.keys(visible).sort(), ['canary_mark', ADVERSARY_RECORD_TOOL, 'forge_status', 'glob', 'grep', 'read', 'skill', 'webfetch', 'websearch'].sort());
  assert.equal(visible.shell, undefined);
  assert.equal(visible.execute, undefined);
  assert.equal(visible.subagent, undefined);
  assert.equal(visible[PLANNER_DRAFT_TOOL], undefined);
  assert.equal(visible.forge_feature_state, undefined);
  assert.deepEqual(visible.canary_mark, {});
});

test('root visibility preserves only question and subagent', () => {
  const visible = visibleToolsForAgent('forge', {
    question: {},
    subagent: {},
    read: {},
    shell: {},
    forge_status: {},
  });
  assert.deepEqual(Object.keys(visible).sort(), ['question', 'subagent']);
});

test('planner and seeker visibility keeps their static read-only catalogs', () => {
  const planner = visibleToolsForAgent('forge-planner', {
    read: {},
    glob: {},
    grep: {},
    webfetch: {},
    edit: {},
    shell: {},
    execute: {},
    question: {},
    [PLANNER_DRAFT_TOOL]: {},
  });
  assert.deepEqual(Object.keys(planner).sort(), ['glob', 'grep', 'read', PLANNER_DRAFT_TOOL].sort());
  const seeker = visibleToolsForAgent('forge-seeker', {
    read: {},
    glob: {},
    grep: {},
    webfetch: {},
    websearch: {},
    edit: {},
    shell: {},
  });
  assert.deepEqual(Object.keys(seeker).sort(), ['glob', 'grep', 'read', 'webfetch', 'websearch']);
});

test('worker visibility keeps its builder catalog and removes unknown tools', () => {
  const worker = visibleToolsForAgent('forge-worker', {
    read: {},
    glob: {},
    grep: {},
    webfetch: {},
    websearch: {},
    skill: {},
    edit: {},
    write: {},
    patch: {},
    shell: {},
    bash: {},
    execute: {},
    question: {},
    subagent: {},
    forge_status: {},
    forge_use: {},
    forge_task_state: {},
    forge_feature_state: {},
    canary_mark: {},
  });
  assert.deepEqual(Object.keys(worker).sort(), [
    'bash',
    'edit',
    'execute',
    'forge_feature_state',
    'forge_status',
    'forge_task_state',
    'forge_use',
    'glob',
    'grep',
    'patch',
    'question',
    'read',
    'shell',
    'skill',
    'subagent',
    'webfetch',
    'websearch',
    'write',
  ]);
});

test('unknown agents and tools are left untouched by visibility', () => {
  const tools = { shell: {}, canary_mark: {} };
  const visible = visibleToolsForAgent('build', tools);
  assert.deepEqual(visible, tools);
  assert.equal(toolAllowedForAgent('build', 'shell'), true);
  assert.equal(toolAllowedForAgent('forge-adversary', 'canary_mark'), false);
  assert.ok(Object.isFrozen(AGENT_TOOL_ALLOWLISTS));
});

function managedPlan(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    slug: 'demo',
    goal: 'demo goal',
    updatedAt: '2026-12-04T00:00:00.000Z',
    impact: 'Adds a bounded feature.',
    entities: ['feature.txt'],
    integrations: [],
    architectureDelta: { kind: 'none' },
    risk: 'moderate',
    validationMode: 'runtime',
    features: [
      {
        id: 'demo-f1',
        behavior: 'feature file can be written after approval',
        verification: 'node scripts/verify.mjs',
        archiveWhen: 'feature.txt is verified',
        dependencies: [],
        state: 'passing',
        evidence: 'verification.md#demo-f1',
        tasks: [
          {
            id: 'demo-t1',
            title: 'write feature',
            files: ['feature.txt'],
            expectedOutcome: 'feature.txt exists',
            validation: 'node scripts/verify.mjs',
            state: 'done',
            notes: 'legacy progress',
          },
        ],
      },
    ],
    ...overrides,
  };
}

test('managed plans require the declared governance fields and strip supplied progress', () => {
  const valid = validateManagedPlan(managedPlan(), 'demo');
  assert.equal(valid.ok, true);
  if (valid.ok) {
    const normalized = runtime.normalizeDraftProgress(valid.plan);
    assert.equal(normalized.features?.[0]?.state, 'not_started');
    assert.equal(normalized.features?.[0]?.evidence, null);
    assert.equal(isManagedPlan(valid.plan), true);
    assert.equal(isStaticOnlyPlan(valid.plan), false);
  }
  assert.equal(validateManagedPlan(managedPlan({ impact: '' }), 'demo').ok, false);
  assert.equal(validateManagedPlan(managedPlan({ risk: 'unknown' }), 'demo').ok, false);
  assert.equal(validateManagedPlan(managedPlan({ validationMode: 'unknown' }), 'demo').ok, false);
  assert.equal(validateManagedPlan(managedPlan({ slug: 'other' }), 'demo').ok, false);
  assert.equal(validateManagedPlan(managedPlan({ features: [] }), 'demo').ok, false);
  assert.equal(validateManagedPlan(managedPlan({ architectureDelta: undefined }), 'demo').ok, false);
  assert.equal(isSafeSlug('demo'), true);
  assert.equal(isSafeSlug('../escape'), false);
  assert.equal(isSafeSlug('Demo'), false);
});

test('identical draft progress is preserved and substantive changes reset only the changed feature', () => {
  const previous = managedPlan();
  const identical = managedPlan({ features: JSON.parse(JSON.stringify(previous.features)) });
  const merged = mergePlanProgress(previous, identical);
  assert.equal(merged.features?.[0]?.state, 'passing');
  assert.equal(merged.features?.[0]?.tasks?.[0]?.state, 'done');
  assert.deepEqual(changedFeatureIds(previous, identical), []);

  const changed = runtime.normalizeDraftProgress(managedPlan({
    features: [
      ...JSON.parse(JSON.stringify(previous.features)),
      {
        id: 'demo-f2',
        behavior: 'second feature',
        verification: 'node scripts/verify.mjs',
        archiveWhen: 'second feature verified',
        dependencies: [],
        state: 'passing',
        evidence: 'verification.md#demo-f2',
        tasks: [
          {
            id: 'demo-t2',
            title: 'write second',
            files: ['second.txt'],
            expectedOutcome: 'second.txt exists',
            validation: 'node scripts/verify.mjs',
            state: 'done',
            notes: null,
          },
        ],
      },
    ],
  }));
  const mergedChanged = mergePlanProgress(previous, changed);
  assert.equal(mergedChanged.features?.[0]?.state, 'passing');
  assert.equal(mergedChanged.features?.[1]?.state, 'not_started');
  assert.deepEqual(changedFeatureIds(previous, changed), ['demo-f2']);
});


test('risk-gated closure counts distinct current checks and independent host sessions only', () => {
  const target = { featureId: 'demo-f1', planHash: 'plan-1', featureContract: 'contract-1', candidate: 'candidate-1', contentIdentity: 'identity-1', project: '/repo' };
  const record = (overrides: Record<string, unknown> = {}) => ({
    kind: 'evidence',
    featureId: 'demo-f1',
    planHash: 'plan-1',
    featureContract: 'contract-1',
    candidate: 'candidate-1',
    contentIdentity: 'identity-1',
    project: '/repo',
    objective: 'objective-a',
    checkId: 'check-a',
    outcome: 'passing',
    sessionID: 'ses-adversary-a',
    ...overrides,
  });
  const review = (overrides: Record<string, unknown> = {}) => record({ kind: 'review', outcome: 'passing', ...overrides });

  assert.equal(isStableCheckId('check-a'), true);
  assert.equal(isStableCheckId('check a'), false);
  assert.equal(featureRisk({ risk: 'moderate' }, { tasks: [{ files: ['auth/session.ts'] }] }), 'high');
  assert.equal(featureRisk({ risk: 'low' }, { risk: 'unexpected', tasks: [] }), 'high');
  assert.equal(featureRisk({}, { tasks: [] }), 'high');

  assert.equal(evaluateRiskCoverage('low', effectivePassedChecks([], target, review())).ok, true);
  assert.equal(evaluateRiskCoverage('low', []).ok, false);

  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record()], target, review({ objective: 'objective-b', checkId: 'check-b' }))).ok, true);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([], target, review())).ok, false);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record()], target, review({ objective: 'Objective-A', checkId: 'check-b' }))).ok, false);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record({ sessionID: 'ses-adversary-b' })], target, review({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);

  assert.equal(evaluateRiskCoverage('high', effectivePassedChecks([record({ sessionID: 'ses-adversary-a' })], target, review({ sessionID: 'ses-adversary-b', objective: 'objective-b', checkId: 'check-b' }))).ok, true);
  assert.equal(evaluateRiskCoverage('high', effectivePassedChecks([record({ sessionID: 'ses-adversary-a' })], target, review({ sessionID: 'ses-adversary-a', objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(evaluateRiskCoverage('high', effectivePassedChecks([], target, review())).ok, false);

  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record({ outcome: 'failed' })], target, review({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record({ outcome: 'inconclusive' })], target, review({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record({ candidate: 'candidate-0' })], target, review({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record({ featureContract: 'contract-0' })], target, review({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([record({ contentIdentity: 'identity-0' })], target, review({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);

  const confirmed = { kind: 'finding', confirmed: true, stale: false, planHash: 'plan-1', featureId: 'demo-f1', id: 'confirmed-1' };
  assert.equal(hasCurrentConfirmedFinding([confirmed], 'plan-1', 'demo-f1')?.id, 'confirmed-1');
  assert.equal(hasCurrentConfirmedFinding([confirmed], 'plan-2', 'demo-f1'), null);
  assert.equal(hasCurrentConfirmedFinding([{ ...confirmed, stale: true }], 'plan-1', 'demo-f1'), null);
});

test('builder-origin checks are excluded from moderate/high coverage even after a role change', () => {
  const target = { slug: 'demo', featureId: 'demo-f1', planHash: 'plan-1', featureContract: 'contract-1', candidate: 'candidate-1', contentIdentity: 'identity-1', project: '/repo' };
  const record = (overrides: Record<string, unknown> = {}) => ({
    kind: 'evidence',
    featureId: 'demo-f1',
    planHash: 'plan-1',
    featureContract: 'contract-1',
    candidate: 'candidate-1',
    contentIdentity: 'identity-1',
    project: '/repo',
    objective: 'objective-a',
    checkId: 'check-a',
    outcome: 'passing',
    sessionID: 'ses-builder',
    ...overrides,
  });
  const review = (overrides: Record<string, unknown> = {}) => record({ kind: 'review', outcome: 'passing', ...overrides });
  const builder = [{ sessionID: 'ses-builder', project: '/repo', slug: 'demo', planHash: 'plan-1', featureId: 'demo-f1' }];

  assert.equal(isRecordedBuilder(builder, 'ses-builder', target), true);
  assert.equal(isRecordedBuilder(builder, 'ses-genuine', target), false);

  const revisedTarget = { ...target, planHash: 'plan-2', featureFiles: ['src/a.ts'] };
  const revisedBuilder = [{ sessionID: 'ses-builder', project: '/repo', slug: 'demo', planHash: 'plan-1', featureId: 'demo-f1', paths: ['src/a.ts'] }];
  assert.equal(isRecordedBuilder(revisedBuilder, 'ses-builder', revisedTarget), true, 'same feature survives a plan revision');
  assert.equal(isRecordedBuilder(revisedBuilder, 'ses-builder', { ...revisedTarget, featureId: 'demo-old' }), true, 'renamed feature with retained path stays builder');
  assert.equal(isRecordedBuilder(revisedBuilder, 'ses-builder', { ...revisedTarget, featureId: 'demo-old', featureFiles: ['src/b.ts'] }), false, 'disjoint paths remain eligible');
  assert.equal(isRecordedBuilder(revisedBuilder, 'ses-builder', { ...revisedTarget, featureId: 'demo-renamed', featureFiles: ['src/A.ts'] }, { pathEquivalence: () => true }), true, 'case alias with host equivalence stays builder');
  assert.equal(isRecordedBuilder(revisedBuilder, 'ses-builder', { ...revisedTarget, featureId: 'demo-renamed', featureFiles: ['src/A.ts'] }, { pathEquivalence: () => 'unknown' }), true, 'unresolved alias is conservative');
  assert.equal(isRecordedBuilder(revisedBuilder, 'ses-builder', { ...revisedTarget, featureId: 'demo-renamed', featureFiles: ['src/A.ts'] }, { pathEquivalence: () => false }), false, 'proven distinct case stays eligible');
  assert.equal(isRecordedBuilder([{ sessionID: 'ses-builder', featureId: 'demo-old', paths: ['src/b.ts'] }], 'ses-builder', revisedTarget), false);
  assert.equal(isRecordedBuilder([{ sessionID: 'ses-builder' }], 'ses-builder', revisedTarget), true, 'missing provenance fails safe');
  assert.equal(isRecordedBuilder([{ sessionID: 'ses-builder', featureId: null, paths: ['src/b.ts'] }], 'ses-builder', { ...revisedTarget, featureId: 'demo-f2' }), false);

  const revisedBuilderRecords = [
    record({ planHash: 'plan-2', objective: 'revised builder a', checkId: 'revised-builder-a' }),
    record({ planHash: 'plan-2', objective: 'revised builder b', checkId: 'revised-builder-b' }),
  ];
  const revisedEligible = nonBuilderRecords(revisedBuilderRecords, revisedBuilder, revisedTarget);
  assert.equal(revisedEligible.length, 0);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks(revisedEligible, revisedTarget, review({ planHash: 'plan-2', sessionID: 'ses-genuine', objective: 'genuine revised', checkId: 'genuine-revised' }))).ok, false);
  assert.equal(evaluateRiskCoverage('high', effectivePassedChecks(nonBuilderRecords([record({ planHash: 'plan-2', objective: 'builder only', checkId: 'builder-only' })], revisedBuilder, revisedTarget), revisedTarget, review({ planHash: 'plan-2', sessionID: 'ses-genuine', objective: 'genuine revised', checkId: 'genuine-revised' }))).ok, false);

  const builderStrategy = [record({ objective: 'builder objective a', checkId: 'builder-a' }), record({ objective: 'builder objective b', checkId: 'builder-b' })];
  const moderateEligible = nonBuilderRecords(builderStrategy, builder, target);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks(moderateEligible, target, review({ sessionID: 'ses-genuine', objective: 'genuine review', checkId: 'genuine-review' }))).ok, false);

  const highEligible = nonBuilderRecords([record({ objective: 'builder objective', checkId: 'builder-check' })], builder, target);
  assert.equal(evaluateRiskCoverage('high', effectivePassedChecks(highEligible, target, review({ sessionID: 'ses-genuine', objective: 'genuine review', checkId: 'genuine-review' }))).ok, false);

  const genuineModerate = effectivePassedChecks([record({ sessionID: 'ses-genuine', objective: 'genuine objective a', checkId: 'genuine-a' })], target, review({ sessionID: 'ses-genuine', objective: 'genuine objective b', checkId: 'genuine-b' }));
  assert.equal(evaluateRiskCoverage('moderate', genuineModerate).ok, true);
  const genuineHigh = effectivePassedChecks([record({ sessionID: 'ses-genuine-a', objective: 'genuine a', checkId: 'genuine-a' })], target, review({ sessionID: 'ses-genuine-b', objective: 'genuine b', checkId: 'genuine-b' }));
  assert.equal(evaluateRiskCoverage('high', genuineHigh).ok, true);
});

test('active confirmed findings survive bounded record retention', () => {
  const finding = { kind: 'finding', confirmed: true, stale: false, planHash: 'plan-1', featureId: 'demo-f1', id: 'finding-1' };
  let records: Array<Record<string, unknown>> = [];
  records = appendBoundedRecord(records, finding, 3);
  for (let index = 0; index < 20; index += 1) {
    records = appendBoundedRecord(records, { kind: 'evidence', planHash: 'plan-1', featureId: 'demo-f1', id: `evidence-${index}` }, 3);
  }
  assert.equal(records.length <= 4, true);
  assert.ok(records.some((record) => record.id === 'finding-1'));
  assert.equal(hasCurrentConfirmedFinding(records, 'plan-1', 'demo-f1')?.id, 'finding-1');
  records = appendBoundedRecord(records, { kind: 'finding', confirmed: true, stale: true, planHash: 'plan-1', featureId: 'demo-f1', id: 'stale-finding' }, 3);
  assert.equal(hasCurrentConfirmedFinding(records, 'plan-1', 'demo-f1')?.id, 'finding-1');
});

type SessionRecord = Record<string, unknown> & { agent?: string; parentID?: string; location?: { directory?: string } };

async function createRuntimeHost(options: {
  sessions?: Record<string, SessionRecord>;
  getSession?: (sessionID: string, calls: { sessionGet: number }) => SessionRecord | Promise<SessionRecord>;
  streamThrows?: boolean;
  storage?: Record<string, unknown>;
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'forge-runtime-'));
  const pluginDir = path.join(root, 'plugin');
  await mkdir(pluginDir, { recursive: true });
  const stubPlugin = path.join(root, 'stub-plugin.mjs');
  const stubRpc = path.join(root, 'stub-rpc.mjs');
  await writeFile(stubPlugin, 'export const Plugin = { define: (config) => config };\n');
  await writeFile(stubRpc, 'export const Rpc = { define: (config) => config };\n');
  const policy = await readFile(new URL('../../assets/opencode-plugin/policy.js', import.meta.url), 'utf8');
  const rpc = (await readFile(new URL('../../assets/opencode-plugin/rpc.js', import.meta.url), 'utf8')).replace(
    '"@opencode/plugin/rpc"',
    JSON.stringify(pathToFileURL(stubRpc).href),
  );
  const index = (await readFile(new URL('../../assets/opencode-plugin/index.js', import.meta.url), 'utf8')).replace(
    '"@opencode/plugin"',
    JSON.stringify(pathToFileURL(stubPlugin).href),
  );
  await writeFile(path.join(pluginDir, 'policy.js'), policy);
  await writeFile(path.join(pluginDir, 'rpc.js'), rpc);
  await writeFile(path.join(pluginDir, 'index.js'), index);
  const moduleUrl = `${pathToFileURL(path.join(pluginDir, 'index.js')).href}?v=${Date.now()}-${Math.random()}`;
  const module = await import(moduleUrl);

  const calls = { sessionGet: 0, storageGet: 0, storageSet: 0, vcs: 0, update: 0, subscribe: 0, synthetic: [] as string[] };
  const hooks: {
    tool: Record<string, (event: Record<string, unknown>) => Promise<unknown>>;
    session: Record<string, (event: Record<string, unknown>) => Promise<unknown>>;
    permission: Record<string, (event: Record<string, unknown>) => Promise<unknown>>;
  } = { tool: {}, session: {}, permission: {} };
  let rpcHandlers: Record<string, (input: Record<string, unknown>) => Promise<unknown>> = {};
  const commands: Record<string, { execute: (input: Record<string, unknown>) => Promise<unknown> }> = {};
  const tools: Record<string, { execute: (input: Record<string, unknown>, context: Record<string, unknown>) => Promise<{ content?: string }> }> = {};
  const directory = path.join(root, 'project');
  await mkdir(directory, { recursive: true });
  const sessions = options.sessions ?? {};
  const ctx = {
    app: { version: '2.4.3' },
    location: { directory },
    session: {
      get: async (input: { sessionID: string }) => {
        calls.sessionGet += 1;
        if (options.getSession) return options.getSession(input.sessionID, calls);
        const session = sessions[input.sessionID];
        if (!session) throw new Error(`unknown session ${input.sessionID}`);
        return session;
      },
      synthetic: async (payload: { text?: string }) => {
        calls.synthetic.push(String(payload?.text ?? ''));
      },
      update: async () => {
        calls.update += 1;
        throw new Error('session.update must not be called');
      },
      hook: async (name: string, handler: (event: Record<string, unknown>) => Promise<unknown>) => {
        hooks.session[name] = handler;
        return { dispose: async () => {} };
      },
    },
    tool: {
      hook: async (name: string, handler: (event: Record<string, unknown>) => Promise<unknown>) => {
        hooks.tool[name] = handler;
        return { dispose: async () => {} };
      },
      transform: async (callback: (editor: { add: (item: { name: string; execute: (input: Record<string, unknown>, context: Record<string, unknown>) => Promise<{ content?: string }> }) => void }) => unknown) => {
        await callback({ add: (item) => { tools[item.name] = item; } });
        return { dispose: async () => {} };
      },
    },
    permission: {
      hook: async (name: string, handler: (event: Record<string, unknown>) => Promise<unknown>) => {
        hooks.permission[name] = handler;
        return { dispose: async () => {} };
      },
    },
    rpc: {
      register: async (_definition: unknown, handlers: Record<string, (input: Record<string, unknown>) => Promise<unknown>>) => {
        rpcHandlers = handlers;
        return { dispose: async () => {} };
      },
    },
    command: {
      transform: async (callback: (editor: { add: (item: { name: string; execute: (input: Record<string, unknown>) => Promise<unknown> }) => void }) => unknown) => {
        await callback({ add: (item) => { commands[item.name] = item; } });
        return { dispose: async () => {} };
      },
    },
    storage: {
      get: async (key: string) => {
        calls.storageGet += 1;
        return options.storage ? options.storage[key] ?? null : null;
      },
      set: async () => {
        calls.storageSet += 1;
      },
    },
    vcs: {
      status: async () => {
        calls.vcs += 1;
        return [];
      },
    },
    event: {
      subscribe: (..._args: unknown[]) => {
        calls.subscribe += 1;
        if (options.streamThrows) throw new Error('event stream failed');
        return (async function* () {})();
      },
    },
  };
  const dispose = await module.default.setup(ctx);
  return {
    calls,
    hooks,
    commands,
    tools,
    directory,
    rpc: () => rpcHandlers,
    dispose: async () => {
      if (typeof dispose === 'function') await dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('inactive roots return before plan, storage, vcs, permission, or stream work', async () => {
  const host = await createRuntimeHost({ sessions: { root: { agent: 'build' } } });
  try {
    await assert.doesNotReject(host.hooks.tool['execute.before']({ agent: 'build', tool: 'edit', input: { path: 'src/a.ts' }, sessionID: 'root' }));
    await host.hooks.tool['execute.after']({ status: 'completed', agent: 'build', tool: 'edit', input: { path: 'src/a.ts' }, sessionID: 'root' });
    const permission: Record<string, unknown> = { sessionID: 'root', action: 'shell', resources: ['git push origin main'], effect: 'allow' };
    await host.hooks.permission.evaluate(permission);
    assert.equal(permission.effect, 'allow');
    const contextEvent: Record<string, unknown> = {
      sessionID: 'root',
      agent: 'build',
      tools: { read: {}, shell: {}, canary_mark: {}, forge_use: {}, forge_task_state: {}, forge_feature_state: {}, forge_planner_draft: {}, forge_adversary_record: {}, forge_status: {} },
    };
    await host.hooks.session.context(contextEvent);
    const status = (await host.rpc().status({ sessionID: 'root' })) as { enabled: boolean };
    const noticeBefore = host.calls.synthetic.length;
    await host.commands['forge:status'].execute({ sessionID: 'root', prompt: { text: '' } });
    const toolStatus = await host.tools.forge_status.execute({}, { sessionID: 'root' });
    assert.equal(host.calls.storageGet, 0);
    assert.equal(host.calls.storageSet, 0);
    assert.equal(host.calls.vcs, 0);
    assert.equal(host.calls.update, 0);
    assert.equal(host.calls.subscribe, 0);
    assert.equal(status.enabled, false);
    assert.deepEqual(Object.keys(contextEvent.tools as Record<string, unknown>).sort(), ['canary_mark', 'forge_status', 'read', 'shell']);
    assert.match(String(toolStatus.content), /runtime: inactive/);
    assert.match(host.calls.synthetic[noticeBefore], /runtime: inactive/);
  } finally {
    await host.dispose();
  }
});

test('active forge roots keep role mediation, root question/subagent, and storage', async () => {
  const host = await createRuntimeHost({
    sessions: {
      root: { agent: 'forge' },
      planner: { agent: 'forge-planner', parentID: 'root' },
      worker: { agent: 'forge-worker', parentID: 'root' },
      adversary: { agent: 'forge-adversary', parentID: 'root' },
    },
  });
  try {
    const rootTools: Record<string, unknown> = { question: {}, subagent: {}, read: {}, shell: {}, forge_status: {}, forge_task_state: {}, forge_feature_state: {}, forge_use: {} };
    await host.hooks.session.context({ sessionID: 'root', agent: 'forge', tools: rootTools });
    assert.deepEqual(Object.keys(rootTools).sort(), ['question', 'subagent']);

    const plannerTools: Record<string, unknown> = { read: {}, glob: {}, grep: {}, forge_status: {}, forge_planner_draft: {}, edit: {}, shell: {}, forge_task_state: {} };
    await host.hooks.session.context({ sessionID: 'planner', agent: 'forge-planner', tools: plannerTools });
    assert.deepEqual(Object.keys(plannerTools).sort(), ['forge_planner_draft', 'forge_status', 'glob', 'grep', 'read']);

    const workerTools: Record<string, unknown> = { read: {}, edit: {}, write: {}, shell: {}, forge_task_state: {}, forge_status: {}, canary_mark: {} };
    await host.hooks.session.context({ sessionID: 'worker', agent: 'forge-worker', tools: workerTools });
    assert.equal(workerTools.canary_mark, undefined);
    assert.ok(workerTools.edit && workerTools.shell && workerTools.forge_task_state);

    await assert.rejects(host.hooks.tool['execute.before']({ agent: 'forge-planner', tool: 'edit', input: { path: 'src/a.ts' }, sessionID: 'planner' }), /\[forge:role\]/);
    assert.equal(host.calls.storageGet, 0);
    await host.hooks.tool['execute.before']({ agent: 'forge-worker', tool: 'edit', input: { path: 'src/a.ts' }, sessionID: 'worker' });
    assert.ok(host.calls.storageGet > 0);
    assert.equal(host.calls.update, 0);
  } finally {
    await host.dispose();
  }
});

test('root scope is reread on every call and transient failures never stick', async () => {
  let mode = 'forge';
  let failures = 4;
  const host = await createRuntimeHost({
    getSession: async (sessionID) => {
      if (sessionID !== 'root') throw new Error(`unknown session ${sessionID}`);
      if (failures > 0) {
        failures -= 1;
        throw new Error('transient session read failure');
      }
      return { agent: mode };
    },
  });
  try {
    const failing = (await host.rpc().status({ sessionID: 'root' })) as { enabled: boolean };
    assert.equal(failing.enabled, false);
    const active = (await host.rpc().status({ sessionID: 'root' })) as { enabled: boolean };
    assert.equal(active.enabled, true);
    mode = 'build';
    const switched = (await host.rpc().status({ sessionID: 'root' })) as { enabled: boolean };
    assert.equal(switched.enabled, false);
    mode = 'forge';
    const restored = (await host.rpc().status({ sessionID: 'root' })) as { enabled: boolean };
    assert.equal(restored.enabled, true);
    assert.ok(host.calls.sessionGet >= 8);
    assert.equal(host.calls.subscribe, 0);
  } finally {
    await host.dispose();
  }
});

test('a failing event stream cannot break setup or stale the scope gate', async () => {
  const host = await createRuntimeHost({ sessions: { root: { agent: 'forge' } }, streamThrows: true });
  try {
    assert.equal(host.calls.subscribe, 0);
    const active = (await host.rpc().status({ sessionID: 'root' })) as { enabled: boolean };
    assert.equal(active.enabled, true);
    const contextEvent: Record<string, unknown> = { sessionID: 'root', agent: 'forge', tools: { question: {}, subagent: {}, read: {} } };
    await host.hooks.session.context(contextEvent);
    assert.deepEqual(Object.keys(contextEvent.tools as Record<string, unknown>).sort(), ['question', 'subagent']);
  } finally {
    await host.dispose();
  }
});
