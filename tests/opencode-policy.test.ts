import assert from 'node:assert/strict';
import test from 'node:test';

const policy = await import(new URL('../../assets/opencode-plugin/policy.js', import.meta.url).href);
const {
  applyFeatureState,
  applyTaskState,
  decideIdle,
  decidePermission,
  decideTool,
  isForgePrimary,
  normalizeMode,
  planFiles,
  planHash,
  sessionPermissionRules,
} = policy;

const plan = {
  slug: 'demo',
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
    mode: 'auto' as const,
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

test('normalizeMode keeps known modes and defaults to fast', () => {
  assert.equal(normalizeMode('auto'), 'auto');
  assert.equal(normalizeMode('strict'), 'strict');
  assert.equal(normalizeMode('nope'), 'fast');
});

test('isForgePrimary only accepts the forge primary agent', () => {
  assert.equal(isForgePrimary('forge'), true);
  assert.equal(isForgePrimary('build'), false);
  assert.equal(isForgePrimary('forge-worker'), false);
  assert.equal(isForgePrimary('forge-adversary'), false);
  assert.equal(isForgePrimary(''), false);
  assert.equal(isForgePrimary(undefined), false);
});

test('fast mode does not gate read-only agents at runtime', () => {
  const decision = decideTool(tool({ mode: 'fast', agent: 'forge-planner' }));
  assert.equal(decision.effect, 'allow');
});

test('read-only agents cannot mutate or spawn', () => {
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

test('plan ledger writes by a builder do not require approval', () => {
  const decision = decideTool(tool({ input: { path: '.forge/demo/feature-list.json' } }));
  assert.equal(decision.effect, 'allow');
});

test('critical paths require a plan before the first edit', () => {
  const decision = decideTool(tool({ plan: null, approval: null, input: { path: 'auth/session.ts' } }));
  assert.equal(decision.gate, 'risk');
});

test('elevated paths escalate auto mode without blocking', () => {
  const decision = decideTool(tool({ input: { path: 'package-lock.json' } }));
  assert.equal(decision.effect, 'allow');
  assert.equal(decision.escalate, 'strict');
});

test('strict mode enforces tasks[].files scope', () => {
  const decision = decideTool(tool({ mode: 'strict', input: { path: 'src/other.ts' } }));
  assert.equal(decision.gate, 'scope');
});

test('strict mode denies direct ledger writes', () => {
  const decision = decideTool(tool({ mode: 'strict', input: { path: '.forge/demo/feature-list.json' } }));
  assert.equal(decision.gate, 'ledger');
});

test('strict mode blocks builder shell writes to the ledger', () => {
  const decision = decideTool(tool({ mode: 'strict', tool: 'shell', input: { command: 'printf x > .forge/demo/feature-list.json' } }));
  assert.equal(decision.gate, 'self-cert');
});

test('only an independent verifier can set passing', () => {
  const content = JSON.stringify({ features: [{ state: 'passing' }] });
  const builder = decideTool(tool({ input: { path: '.forge/demo/feature-list.json', content } }));
  const verifier = decideTool(tool({ agent: 'forge-adversary', sessionID: 'ses_verify', input: { path: '.forge/demo/feature-list.json', content } }));
  const sameSession = decideTool(tool({ agent: 'forge-adversary', sessionID: 'ses_builder', builders: ['ses_builder'], input: { path: '.forge/demo/feature-list.json', content } }));
  assert.equal(builder.gate, 'self-cert');
  assert.equal(verifier.effect, 'allow');
  assert.equal(sameSession.gate, 'self-cert');
});

test('delivery commands require evidence checks; destructive commands ask or deny', () => {
  assert.equal(decidePermission({ mode: 'auto', action: 'shell', resources: ['git push origin main'] }).effect, 'check-evidence');
  assert.equal(decidePermission({ mode: 'auto', action: 'shell', resources: ['rm -rf build'] }).effect, 'ask');
  assert.equal(decidePermission({ mode: 'strict', action: 'shell', resources: ['rm -rf build'] }).effect, 'deny');
  assert.equal(decidePermission({ mode: 'fast', action: 'shell', resources: ['rm -rf build'] }).effect, 'allow');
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

test('strict mode routes ledger writes through the ledger tools', () => {
  assert.equal(decideTool(tool({ mode: 'strict', input: { path: '.forge/demo/feature-list.json', content: '{}' }, ledgerExists: true })).gate, 'ledger');
  assert.equal(decideTool(tool({ mode: 'strict', tool: 'edit', input: { path: '.forge/demo/feature-list.json' }, ledgerExists: true })).gate, 'ledger');
  assert.equal(decideTool(tool({ mode: 'strict', tool: 'write', input: { path: '.forge/demo/feature-list.json', content: '{}' }, ledgerExists: false })).effect, 'allow');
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

test('idle nudges once per candidate and never in fast mode', () => {
  assert.equal(decideIdle({ mode: 'fast', hasPlan: true, candidateHash: 'a', lastVerifiedHash: null, nudgedHash: null, hasBackgroundVerify: false }).nudge, false);
  assert.equal(decideIdle({ mode: 'auto', hasPlan: true, candidateHash: 'a', lastVerifiedHash: null, nudgedHash: null, hasBackgroundVerify: false }).nudge, true);
  assert.equal(decideIdle({ mode: 'auto', hasPlan: true, candidateHash: 'a', lastVerifiedHash: 'a', nudgedHash: null, hasBackgroundVerify: false }).nudge, false);
  assert.equal(decideIdle({ mode: 'auto', hasPlan: true, candidateHash: 'a', lastVerifiedHash: null, nudgedHash: 'a', hasBackgroundVerify: false }).nudge, false);
});
