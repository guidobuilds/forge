import assert from 'node:assert/strict';
import test from 'node:test';

const policy = await import(new URL('../../assets/opencode-plugin/policy.js', import.meta.url).href);
const {
  applyFeatureState,
  applyTaskState,
  decideIdle,
  decidePermission,
  decideTool,
  effectivePassedChecks,
  evaluateRiskCoverage,
  featureRisk,
  isForgePrimary,
  isRecordedBuilder,
  nonBuilderRecords,
  planFiles,
  planHash,
  sessionPermissionRules,
} = policy;

const plan = {
  schemaVersion: 1,
  slug: 'demo',
  goal: 'demo',
  impact: 'bounded change',
  entities: ['src/app.ts'],
  integrations: [],
  architectureDelta: { kind: 'none' },
  risk: 'moderate',
  validationMode: 'runtime',
  features: [
    {
      id: 'f1',
      behavior: 'works',
      verification: 'pnpm test',
      state: 'active',
      tasks: [
        { id: 'f1-t1', files: ['src/app.ts', 'src/db.ts'], state: 'active', notes: null },
        { id: 'f2-t1', files: ['src/view.ts'], state: 'not_started', notes: null },
      ],
    },
  ],
};

const approval = { planHash: planHash(plan), approvedAt: '2026-01-01T00:00:00.000Z' };

function tool(overrides: Record<string, unknown> = {}) {
  return {
    agent: 'forge-worker',
    tool: 'edit',
    input: { path: 'src/app.ts' },
    cwd: '/repo',
    plan,
    approval,
    builders: [],
    sessionID: 'ses_builder',
    ...overrides,
  };
}

test('plan hash ignores progress fields and changes with scope', () => {
  const changed = JSON.parse(JSON.stringify(plan));
  changed.features[0].state = 'passing';
  changed.features[0].tasks[0].state = 'done';
  changed.features[0].tasks[0].notes = 'done';
  assert.equal(planHash(changed), planHash(plan));
  changed.features[0].tasks[0].files.push('src/extra.ts');
  assert.notEqual(planHash(changed), planHash(plan));
  assert.deepEqual(planFiles(plan).sort(), ['src/app.ts', 'src/db.ts', 'src/view.ts']);
});

test('the runtime exposes no mode constants, storage normalizer, or bypass state', () => {
  assert.equal(policy.MODES, undefined);
  assert.equal(policy.DEFAULT_MODE, undefined);
  assert.equal(policy.isMode, undefined);
  assert.equal(policy.normalizeMode, undefined);
  const ignored = decideTool(tool({ mode: 'fast', agent: 'forge-planner' }));
  assert.equal(ignored.gate, 'role');
});

test('isForgePrimary only accepts the forge primary agent', () => {
  assert.equal(isForgePrimary('forge'), true);
  assert.equal(isForgePrimary('build'), false);
  assert.equal(isForgePrimary('forge-worker'), false);
  assert.equal(isForgePrimary('forge-adversary'), false);
  assert.equal(isForgePrimary(''), false);
  assert.equal(isForgePrimary(undefined), false);
});

test('read-only agents cannot mutate or spawn without any mode setting', () => {
  assert.equal(decideTool(tool({ agent: 'forge-planner' })).gate, 'role');
  assert.equal(decideTool(tool({ agent: 'forge-seeker', tool: 'shell', input: { command: 'ls' } })).gate, 'role');
  assert.equal(decideTool(tool({ agent: 'forge-planner', tool: 'subagent', input: {} })).gate, 'role');
});

test('forge and workers may spawn; terminals may not', () => {
  assert.equal(decideTool(tool({ agent: 'forge', tool: 'subagent', input: {} })).effect, 'allow');
  assert.equal(decideTool(tool({ agent: 'forge-worker', tool: 'subagent', input: {} })).effect, 'allow');
  assert.equal(decideTool(tool({ agent: 'forge-worker-leaf', tool: 'subagent', input: {} })).gate, 'role');
});

test('adversary writes stay inside the feature directory', () => {
  const inside = decideTool(tool({ agent: 'forge-adversary', input: { path: '.forge/demo/adversary/repro.ts' } }));
  const outside = decideTool(tool({ agent: 'forge-adversary', input: { path: 'src/app.ts' } }));
  assert.equal(inside.effect, 'allow');
  assert.equal(outside.gate, 'role');
});

test('implementation edits require a matching approval when a plan exists', () => {
  assert.equal(decideTool(tool()).effect, 'allow');
  const stale = decideTool(tool({ approval: { planHash: 'stale', approvedAt: '' } }));
  assert.equal(stale.gate, 'approval');
  assert.equal(decideTool(tool({ approval: null })).gate, 'approval');
});

test('baseline always rejects direct builder ledger writes', () => {
  const decision = decideTool(tool({ input: { path: '.forge/demo/feature-list.json' } }));
  assert.equal(decision.gate, 'ledger');
});

test('critical paths require a plan before the first edit', () => {
  const decision = decideTool(tool({ plan: null, approval: null, input: { path: 'auth/session.ts' } }));
  assert.equal(decision.gate, 'risk');
});

test('planned work stays allowed without creating a mode escalation', () => {
  const decision = decideTool(tool({ input: { path: 'src/app.ts' } }));
  assert.equal(decision.effect, 'allow');
  assert.equal(decision.escalate, undefined);
});

test('planned-file scope is always enforced', () => {
  const decision = decideTool(tool({ input: { path: 'src/other.ts' } }));
  assert.equal(decision.gate, 'scope');
});

test('direct ledger writes are always denied', () => {
  const decision = decideTool(tool({ input: { path: '.forge/demo/feature-list.json' } }));
  assert.equal(decision.gate, 'ledger');
});

test('builder shell writes to the ledger are always blocked', () => {
  const decision = decideTool(tool({ tool: 'shell', input: { command: 'printf x > .forge/demo/feature-list.json' } }));
  assert.equal(decision.gate, 'self-cert');
});

test('raw passing writes are never the transition path', () => {
  const builder = decideTool(tool({ tool: 'shell', input: { command: 'printf %s \'{"state":"passing"}\' > .forge/demo/feature-list.json' } }));
  const verifier = decideTool(tool({ agent: 'forge-adversary', sessionID: 'ses_verify', input: { path: '.forge/demo/feature-list.json', content: '{}' } }));
  const sameSession = decideTool(tool({ agent: 'forge-adversary', sessionID: 'ses_builder', builders: ['ses_builder'], tool: 'shell', input: { command: 'printf x > .forge/demo/feature-list.json' } }));
  assert.equal(builder.gate, 'self-cert');
  assert.equal(verifier.gate, 'ledger');
  assert.equal(sameSession.gate, 'self-cert');
});

test('delivery commands require evidence checks and destructive commands ask the human', () => {
  assert.equal(decidePermission({ action: 'shell', resources: ['git push origin main'] }).effect, 'check-evidence');
  assert.equal(decidePermission({ action: 'shell', resources: ['rm -rf build'] }).effect, 'ask');
  assert.equal(decidePermission({ action: 'read', resources: ['rm -rf build'] }).effect, 'allow');
});

test('ledger tools apply valid task and feature transitions', () => {
  const task = applyTaskState(plan, 'f1', 'f1-t1', 'done');
  assert.equal(task.ok, true);
  if (task.ok) assert.equal(task.plan.features[0].tasks[0].state, 'done');
  assert.equal(applyTaskState(plan, 'missing', 'f1-t1', 'done').ok, false);
  assert.equal(applyTaskState(plan, 'f1', 'f1-t1', 'passing').ok, false);
  assert.equal(applyFeatureState(plan, 'f1', 'passing').ok, false);
  const passing = applyFeatureState(plan, 'f1', 'passing', 'verification.md#f1');
  assert.equal(passing.ok, true);
  if (passing.ok) assert.equal(passing.plan.features[0].evidence, 'verification.md#f1');
});

test('ledger writes always route through the mediated tools', () => {
  assert.equal(decideTool(tool({ input: { path: '.forge/demo/feature-list.json', content: '{}' }, ledgerExists: true })).gate, 'ledger');
  assert.equal(decideTool(tool({ tool: 'edit', input: { path: '.forge/demo/feature-list.json' }, ledgerExists: true })).gate, 'ledger');
  assert.equal(decideTool(tool({ tool: 'write', input: { path: '.forge/demo/feature-list.json', content: '{}' }, ledgerExists: false })).gate, 'ledger');
});

test('runtime session rules scope adversary edits to .forge', () => {
  const editRules = sessionPermissionRules('forge-adversary', '/repo');
  assert.deepEqual(editRules.map((rule: { action: string; resource: string; effect: string }) => `${rule.action}:${rule.resource}:${rule.effect}`), [
    'edit:*:deny',
    'edit:/repo/.forge/**:allow',
    'edit:/repo/.forge:allow',
  ]);
  assert.deepEqual(sessionPermissionRules('forge-worker', '/repo'), []);
});

test('builder provenance survives plan revision through stable feature or retained paths and filters every contributing check', () => {
  const target = { sessionID: 'ses-builder', project: '/repo', slug: 'demo', planHash: 'plan-2', featureId: 'demo-f1', featureFiles: ['src/a.ts'] };
  const exact = [{ sessionID: 'ses-builder', project: '/repo', slug: 'demo', planHash: 'plan-1', featureId: 'demo-f1', paths: ['src/a.ts'] }];
  assert.equal(isRecordedBuilder(exact, 'ses-builder', target), true, 'same feature across revision stays builder');
  assert.equal(isRecordedBuilder(exact, 'ses-other', target), false);
  assert.equal(isRecordedBuilder(exact, 'ses-builder', { ...target, project: '/other' }), false);
  assert.equal(isRecordedBuilder(exact, 'ses-builder', { ...target, slug: 'other' }), false);

  const renamedOverlap = [{ sessionID: 'ses-builder', project: '/repo', slug: 'demo', planHash: 'plan-1', featureId: 'demo-old', paths: ['src/a.ts'] }];
  assert.equal(isRecordedBuilder(renamedOverlap, 'ses-builder', target), true, 'renamed feature with retained path stays builder');
  assert.equal(isRecordedBuilder(renamedOverlap, 'ses-builder', { ...target, featureId: 'demo-f2', featureFiles: ['src/other.ts'] }), false, 'disjoint paths and feature remain eligible');
  assert.equal(isRecordedBuilder([{ sessionID: 'ses-builder', featureId: 'demo-old', paths: ['src/other.ts'] }], 'ses-builder', target), false);
  assert.equal(isRecordedBuilder(renamedOverlap, 'ses-builder', { ...target, featureId: 'demo-renamed', featureFiles: ['src/A.ts'] }, { pathEquivalence: () => true }), true, 'host path equivalence proves retained file');
  assert.equal(isRecordedBuilder(renamedOverlap, 'ses-builder', { ...target, featureId: 'demo-renamed', featureFiles: ['src/A.ts'] }, { pathEquivalence: () => 'unknown' }), true, 'unresolved alias is conservative');
  assert.equal(isRecordedBuilder(renamedOverlap, 'ses-builder', { ...target, featureId: 'demo-renamed', featureFiles: ['src/A.ts'] }, { pathEquivalence: () => false }), false, 'proven distinct paths stay eligible');

  assert.equal(isRecordedBuilder(['ses-legacy'], 'ses-legacy', target), true);
  assert.equal(isRecordedBuilder([{ sessionID: 'ses-legacy' }], 'ses-legacy', target), true);
  assert.equal(isRecordedBuilder([{ sessionID: 'ses-builder', featureId: null }], 'ses-builder', { ...target, featureId: 'demo-f2' }), true);
  assert.equal(isRecordedBuilder([{ sessionID: 'ses-builder', featureId: null, paths: ['src/other.ts'] }], 'ses-builder', { ...target, featureId: 'demo-f2', featureFiles: ['src/a.ts'] }), false);

  const records = [
    { sessionID: 'ses-builder', id: 'builder-check' },
    { sessionID: 'ses-genuine', id: 'genuine-check' },
  ];
  const eligible = nonBuilderRecords(records, exact, target);
  assert.deepEqual(eligible.map((record: { id?: string }) => record.id), ['genuine-check']);
  assert.deepEqual(nonBuilderRecords(records, [], target).map((record: { id?: string }) => record.id), ['builder-check', 'genuine-check']);
});

test('idle nudges once per candidate without a mode bypass', () => {
  assert.equal(decideIdle({ hasPlan: true, candidateHash: 'a', lastVerifiedHash: null, nudgedHash: null, hasBackgroundVerify: false }).nudge, true);
  assert.equal(decideIdle({ hasPlan: true, candidateHash: 'a', lastVerifiedHash: 'a', nudgedHash: null, hasBackgroundVerify: false }).nudge, false);
  assert.equal(decideIdle({ hasPlan: true, candidateHash: 'a', lastVerifiedHash: null, nudgedHash: 'a', hasBackgroundVerify: false }).nudge, false);
  assert.equal(decideIdle({ hasPlan: false, candidateHash: 'a', lastVerifiedHash: null, nudgedHash: null, hasBackgroundVerify: false }).nudge, false);
});

test('risk coverage is driven by approved feature risk and only raised by mechanical signals', () => {
  const base = {
    risk: 'low' as const,
    features: [{ id: 'f1', tasks: [{ files: ['src/app.ts'] }] }],
  };
  assert.equal(featureRisk(base, base.features[0]), 'low');
  assert.equal(featureRisk({ risk: undefined, features: base.features }, base.features[0]), 'high');
  assert.equal(featureRisk(base, { id: 'f1', risk: 'high', tasks: [{ files: ['src/app.ts'] }] }), 'high');
  assert.equal(featureRisk(base, { id: 'f1', risk: 'unexpected', tasks: [{ files: ['src/app.ts'] }] }), 'high');
  assert.equal(featureRisk(base, { id: 'f1', tasks: [{ files: ['auth/session.ts'] }] }), 'high');
  assert.equal(featureRisk(base, { id: 'f1', tasks: [{ files: ['package-lock.json'] }] }), 'moderate');
  assert.equal(featureRisk({ risk: 'high', features: base.features }, { id: 'f1', risk: 'low', tasks: [{ files: ['src/app.ts'] }] }), 'high');
});

test('risk coverage requires current distinct checks and independent sessions by risk', () => {
  const target = { featureId: 'f1', planHash: 'p', featureContract: 'c', candidate: 'cand', contentIdentity: 'id', project: '/repo' };
  const check = (overrides: Record<string, unknown> = {}) => ({
    kind: 'evidence',
    featureId: 'f1',
    planHash: 'p',
    featureContract: 'c',
    candidate: 'cand',
    contentIdentity: 'id',
    project: '/repo',
    objective: 'objective-a',
    checkId: 'check-a',
    outcome: 'passing',
    sessionID: 'ses-a',
    ...overrides,
  });
  const review = (overrides: Record<string, unknown> = {}) => check({ kind: 'review', outcome: 'passing', ...overrides });

  const low = effectivePassedChecks([], target, review());
  assert.equal(evaluateRiskCoverage('low', low).ok, true);
  assert.equal(evaluateRiskCoverage('low', []).ok, false);

  const moderate = effectivePassedChecks([check({ objective: 'objective-a', checkId: 'check-a' })], target, review({ objective: 'objective-b', checkId: 'check-b' }));
  assert.equal(evaluateRiskCoverage('moderate', moderate).ok, true);
  assert.equal(evaluateRiskCoverage('moderate', effectivePassedChecks([], target, review())).ok, false);
  const retitled = effectivePassedChecks([check({ objective: 'Objective-A ', checkId: 'check-other' })], target, review({ objective: 'objective-a', checkId: 'check-b' }));
  assert.equal(evaluateRiskCoverage('moderate', retitled).ok, false);

  const high = effectivePassedChecks([check({ sessionID: 'ses-a' })], target, review({ sessionID: 'ses-b', objective: 'objective-b', checkId: 'check-b' }));
  assert.equal(evaluateRiskCoverage('high', high).ok, true);
  assert.equal(evaluateRiskCoverage('high', effectivePassedChecks([], target, review())).ok, false);

  const failed = effectivePassedChecks([check({ outcome: 'passing' }), check({ outcome: 'inconclusive' })], target, review({ objective: 'objective-b', checkId: 'check-b' }));
  assert.equal(evaluateRiskCoverage('moderate', failed).ok, false);
  const staleCandidate = effectivePassedChecks([check({ candidate: 'old' })], target, review({ objective: 'objective-b', checkId: 'check-b' }));
  assert.equal(evaluateRiskCoverage('moderate', staleCandidate).ok, false);
  const staleContract = effectivePassedChecks([check({ featureContract: 'old' })], target, review({ objective: 'objective-b', checkId: 'check-b' }));
  assert.equal(evaluateRiskCoverage('moderate', staleContract).ok, false);
});
