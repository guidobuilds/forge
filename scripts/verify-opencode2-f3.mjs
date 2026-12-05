import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertV2,
  createFixture,
  forgeBin,
  repoRoot,
  runCommand,
  startProvider,
  subagentCallProbe,
  toolResults,
} from './opencode2-live-harness.mjs';

const PLUGIN_DIRECTORIES = ['./plugins/forge-policy'];
const POLICY = await import(new URL('../assets/opencode-plugin/policy.js', import.meta.url).href);

function log(message) {
  console.log(`F3-VERIFY ${message}`);
}

function waitFor(check, { timeout = 5000, interval = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const value = await check();
        if (value) {
          resolve(value);
          return;
        }
      } catch {}
      if (Date.now() > deadline) {
        reject(new Error(`timed out waiting for ${label}`));
        return;
      }
      setTimeout(tick, interval);
    };
    tick();
  });
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function planPath(fixture, slug) {
  return path.join(fixture.project, '.forge', slug, 'feature-list.json');
}

function recordsPath(fixture, slug) {
  return path.join(fixture.project, '.forge', slug, 'adversary', 'records');
}

function readRecords(fixture, slug) {
  try {
    return readdirSync(recordsPath(fixture, slug)).map((name) => readJson(path.join(recordsPath(fixture, slug), name)));
  } catch {
    return [];
  }
}

function managedPlan({ slug, risk = 'low', featureRisk = null, files = ['feature.txt'], validationMode = 'static-only', verification = 'node smoke.mjs' }) {
  return {
    schemaVersion: 1,
    slug,
    goal: `fixture ${slug}`,
    impact: 'Changes only the planned fixture file.',
    entities: [...files],
    integrations: [],
    architectureDelta: { kind: 'none' },
    risk,
    validationMode,
    features: [
      {
        id: `${slug}-f1`,
        risk: featureRisk ?? undefined,
        behavior: `${slug} fixture behavior`,
        verification,
        archiveWhen: `${slug} verified`,
        dependencies: [],
        tasks: [
          {
            id: `${slug}-t1`,
            title: 'touch the planned file',
            files,
            expectedOutcome: `${files.join(', ')} exists`,
            validation: verification,
          },
        ],
      },
    ],
  };
}

async function prepare(prefix) {
  const fixture = createFixture(prefix);
  await fixture.initProject();
  writeFileSync(path.join(fixture.project, '.gitignore'), '.forge/\n');
  await fixture.run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'add', '.gitignore'], { cwd: fixture.project });
  await fixture.run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'ignore fixture state'], { cwd: fixture.project });
  const install = await fixture.install({ plugin: true });
  assert.ok(/Wrote 12 file\(s\)/.test(install.stdout), `plugin install must write 12 files\n${install.stdout}`);
  return fixture;
}

async function runProbe(fixture, { target, call, prompt = 'PROBE' }) {
  const provider = await startProvider(subagentCallProbe({ target, call }));
  try {
    fixture.writeConfig({ port: provider.port, pluginDirectories: PLUGIN_DIRECTORIES });
    const result = await fixture.probe({ prompt });
    return { result, results: toolResults(provider.requests), child: provider.requests.find((request) => request.model === `role-${target.replace(/^forge-/, '')}`) };
  } finally {
    await provider.close();
  }
}

function sequenceCallProbe({ target, calls }) {
  let rootEmitted = false;
  let childIndex = 0;
  const childModel = `role-${target.replace(/^forge-/, '')}`;
  return ({ model, tools }) => {
    if (model === 'parent' && tools.includes('subagent') && !rootEmitted) {
      rootEmitted = true;
      return { toolCall: { name: 'subagent', arguments: { agent: target, description: 'fixture sequence probe', prompt: 'PROBE' } } };
    }
    if (model === childModel && childIndex < calls.length) {
      const call = calls[childIndex];
      childIndex += 1;
      return { toolCall: call };
    }
    return { content: `ok from ${model}` };
  };
}

async function runSequence(fixture, target, calls) {
  const provider = await startProvider(sequenceCallProbe({ target, calls }));
  try {
    fixture.writeConfig({ port: provider.port, pluginDirectories: PLUGIN_DIRECTORIES });
    const result = await fixture.probe({ prompt: 'PROBE' });
    return { result, results: toolResults(provider.requests) };
  } finally {
    await provider.close();
  }
}

async function approve(fixture, slug) {
  const server = await fixture.startServer();
  try {
    const session = await server.createSession(`approve-${slug}`);
    await server.setAgent(session.id, 'forge');
    await server.command(session.id, 'forge:approve', slug);
    const deadline = Date.now() + 5000;
    while (!existsSync(planPath(fixture, slug)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(existsSync(planPath(fixture, slug)), `approval must write ${slug}`);
    return server;
  } finally {
    await server.close();
  }
}

async function draft(fixture, plan) {
  const run = await runProbe(fixture, {
    target: 'forge-planner',
    call: { name: 'forge_planner_draft', arguments: { slug: plan.slug, plan } },
  });
  assert.ok(run.results.some((item) => new RegExp(`Draft ${plan.slug} written`).test(item)), `planner draft ${plan.slug}\n${run.results.join('\n')}`);
}

async function review(fixture, args) {
  return runSequence(fixture, 'forge-adversary', [
    { name: 'forge_adversary_record', arguments: { kind: 'review', outcome: 'passing', ...args } },
  ]);
}

async function check(fixture, args) {
  return runProbe(fixture, {
    target: 'forge-adversary',
    call: { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', ...args } },
  });
}

function assertDenied(results, pattern, label) {
  assert.ok(results.some((item) => pattern.test(item)), `${label}: expected denial ${pattern}\n${results.join('\n')}`);
}

function assertAllowed(results, pattern, label) {
  assert.ok(results.some((item) => pattern.test(item)), `${label}: expected success ${pattern}\n${results.join('\n')}`);
}

function assertStatusNoMode(text) {
  assert.ok(!/^mode:/m.test(text), `status must not expose a mode\n${text}`);
}

function writeVerification(fixture, slug) {
  mkdirSync(path.join(fixture.project, '.forge', slug), { recursive: true });
  writeFileSync(path.join(fixture.project, '.forge', slug, 'verification.md'), '# Verification\n');
}

function mechanicalRiskChecks() {
  log('mechanical: no modes and risk coverage distinctness');
  assert.equal(POLICY.MODES, undefined);
  assert.equal(POLICY.DEFAULT_MODE, undefined);
  assert.equal(POLICY.normalizeMode, undefined);
  const target = { featureId: 'demo-f1', planHash: 'p', featureContract: 'c', candidate: 'cand', contentIdentity: 'id', project: '/repo' };
  const record = (overrides = {}) => ({
    kind: 'evidence',
    featureId: 'demo-f1',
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
  const reviewRecord = (overrides = {}) => record({ kind: 'review', ...overrides });

  assert.equal(POLICY.evaluateRiskCoverage('low', POLICY.effectivePassedChecks([], target, reviewRecord())).ok, true);
  assert.equal(POLICY.evaluateRiskCoverage('low', []).ok, false);
  assert.equal(POLICY.evaluateRiskCoverage('moderate', POLICY.effectivePassedChecks([record()], target, reviewRecord({ objective: 'objective-b', checkId: 'check-b' }))).ok, true);
  assert.equal(POLICY.evaluateRiskCoverage('moderate', POLICY.effectivePassedChecks([record()], target, reviewRecord({ objective: 'Objective-A', checkId: 'check-b' }))).ok, false);
  assert.equal(POLICY.evaluateRiskCoverage('high', POLICY.effectivePassedChecks([record({ sessionID: 'ses-a' })], target, reviewRecord({ sessionID: 'ses-b', objective: 'objective-b', checkId: 'check-b' }))).ok, true);
  assert.equal(POLICY.evaluateRiskCoverage('high', POLICY.effectivePassedChecks([record({ sessionID: 'ses-a' })], target, reviewRecord({ sessionID: 'ses-a', objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(POLICY.evaluateRiskCoverage('high', POLICY.effectivePassedChecks([], target, reviewRecord())).ok, false);
  assert.equal(POLICY.evaluateRiskCoverage('moderate', POLICY.effectivePassedChecks([record({ outcome: 'inconclusive' })], target, reviewRecord({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(POLICY.evaluateRiskCoverage('moderate', POLICY.effectivePassedChecks([record({ candidate: 'old' })], target, reviewRecord({ objective: 'objective-b', checkId: 'check-b' }))).ok, false);
  assert.equal(POLICY.featureRisk({ risk: 'low' }, { tasks: [{ files: ['auth/session.ts'] }] }), 'high');
  assert.equal(POLICY.featureRisk({}, { tasks: [] }), 'high');
  const revisedTarget = { sessionID: 'ses-builder', project: '/repo', slug: 'demo', planHash: 'plan-2', featureId: 'demo-f1', featureFiles: ['src/a.ts'] };
  const revisedBuilder = [{ sessionID: 'ses-builder', project: '/repo', slug: 'demo', planHash: 'plan-1', featureId: 'demo-f1', paths: ['src/a.ts'] }];
  assert.equal(POLICY.isRecordedBuilder(revisedBuilder, 'ses-builder', revisedTarget), true, 'same feature survives a plan revision');
  assert.equal(POLICY.isRecordedBuilder(revisedBuilder, 'ses-builder', { ...revisedTarget, featureId: 'renamed', featureFiles: ['src/a.ts'] }), true, 'renamed feature with retained path stays builder');
  assert.equal(POLICY.isRecordedBuilder(revisedBuilder, 'ses-builder', { ...revisedTarget, featureId: 'renamed', featureFiles: ['src/b.ts'] }), false, 'disjoint paths remain eligible');
  assert.equal(POLICY.isRecordedBuilder([{ sessionID: 'ses-builder' }], 'ses-builder', revisedTarget), true, 'missing provenance fails safe');
  const index = readFileSync(path.join(repoRoot, 'assets/opencode-plugin/index.js'), 'utf8');
  assert.match(index, /forge:migration/);
  assert.match(index, /no state was written/);
  assert.ok(!/getMode|setMode|normalizeMode/.test(index), 'runtime must not store or read a mode');
  log('mechanical PASS');
}

async function scenarioLow() {
  log('scenario: low risk closes with one current objective');
  const fixture = await prepare('forge-opencode2-f3-low-');
  try {
    const plan = managedPlan({ slug: 'low-demo', risk: 'low' });
    await draft(fixture, plan);
    await approve(fixture, 'low-demo');
    writeVerification(fixture, 'low-demo');
    const run = await review(fixture, {
      slug: 'low-demo',
      featureId: 'low-demo-f1',
      objective: 'review the approved low-risk behavior',
      checkId: 'low-review-1',
      summary: 'low review passed',
      delta: 'approved plan unchanged',
      observations: 'low behavior reviewed',
      evidence: '.forge/low-demo/verification.md#low-demo-f1',
    });
    assertAllowed(run.results, /Review passing accepted for low-demo\/low-demo-f1/, 'low review');
    assert.equal(readJson(planPath(fixture, 'low-demo')).features[0].state, 'passing');
    const records = readRecords(fixture, 'low-demo');
    assert.equal(records.length, 1);
    assert.equal(records[0].featureContract, POLICY.featureFingerprint(readJson(planPath(fixture, 'low-demo')).features[0]));
    assert.ok(records[0].sessionID);
    assert.ok(records[0].project);
  } finally {
    fixture.close();
  }
}

async function scenarioModerate() {
  log('scenario: moderate needs two distinct checks in one non-builder session');
  const fixture = await prepare('forge-opencode2-f3-moderate-');
  try {
    const plan = managedPlan({ slug: 'moderate-demo', risk: 'moderate' });
    await draft(fixture, plan);
    await approve(fixture, 'moderate-demo');
    writeVerification(fixture, 'moderate-demo');
    const pass = await runSequence(fixture, 'forge-adversary', [
      { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'moderate-demo', featureId: 'moderate-demo-f1', objective: 'check behavior path', checkId: 'moderate-check-a', summary: 'check a', evidence: '.forge/moderate-demo/verification.md#moderate-demo-f1' } },
      { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'moderate-demo', featureId: 'moderate-demo-f1', objective: 'check failure path', checkId: 'moderate-check-b', summary: 'check b', evidence: '.forge/moderate-demo/verification.md#moderate-demo-f1' } },
      { name: 'forge_adversary_record', arguments: { kind: 'review', outcome: 'passing', slug: 'moderate-demo', featureId: 'moderate-demo-f1', objective: 'closing review', checkId: 'moderate-review-c', summary: 'moderate review', delta: 'unchanged', observations: 'two current checks observed', evidence: '.forge/moderate-demo/verification.md#moderate-demo-f1' } },
    ]);
    assertAllowed(pass.results, /Review passing accepted for moderate-demo\/moderate-demo-f1/, 'moderate review');
    assert.equal(readJson(planPath(fixture, 'moderate-demo')).features[0].state, 'passing');
    const records = readRecords(fixture, 'moderate-demo');
    assert.equal(new Set(records.map((record) => record.sessionID)).size, 1, 'moderate checks must share one Adversary session');
    assert.ok(records.filter((record) => record.kind === 'review')[0].closure.coverageChecks >= 2);

    const one = await prepare('forge-opencode2-f3-moderate-one-');
    try {
      const onePlan = managedPlan({ slug: 'moderate-one', risk: 'moderate' });
      await draft(one, onePlan);
      await approve(one, 'moderate-one');
      writeVerification(one, 'moderate-one');
      const fail = await review(one, {
        slug: 'moderate-one',
        featureId: 'moderate-one-f1',
        objective: 'closing review only',
        checkId: 'moderate-one-a',
        summary: 'one check review',
        delta: 'unchanged',
        observations: 'only the closing check',
        evidence: '.forge/moderate-one/verification.md#moderate-one-f1',
      });
      assertDenied(fail.results, /moderate formal closure requires at least two distinct current checks/, 'moderate one check');
      assert.equal(readJson(planPath(one, 'moderate-one')).features[0].state, 'not_started');
    } finally {
      one.close();
    }

    const retitle = await prepare('forge-opencode2-f3-moderate-retitle-');
    try {
      const retitlePlan = managedPlan({ slug: 'moderate-retitle', risk: 'moderate' });
      await draft(retitle, retitlePlan);
      await approve(retitle, 'moderate-retitle');
      writeVerification(retitle, 'moderate-retitle');
      const fail = await runSequence(retitle, 'forge-adversary', [
        { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'moderate-retitle', featureId: 'moderate-retitle-f1', objective: 'same objective', checkId: 'retitle-a', summary: 'check a', evidence: '.forge/moderate-retitle/verification.md#moderate-retitle-f1' } },
        { name: 'forge_adversary_record', arguments: { kind: 'review', outcome: 'passing', slug: 'moderate-retitle', featureId: 'moderate-retitle-f1', objective: 'Same Objective ', checkId: 'retitle-b', summary: 'retitled review', delta: 'unchanged', observations: 'retitled duplicate', evidence: '.forge/moderate-retitle/verification.md#moderate-retitle-f1' } },
      ]);
      assertDenied(fail.results, /moderate formal closure requires at least two distinct current checks/, 'moderate retitle');
    } finally {
      retitle.close();
    }
  } finally {
    fixture.close();
  }
}

async function scenarioHigh() {
  log('scenario: high needs two distinct independent Adversary sessions');
  const fixture = await prepare('forge-opencode2-f3-high-');
  try {
    const plan = managedPlan({ slug: 'high-demo', risk: 'high' });
    await draft(fixture, plan);
    await approve(fixture, 'high-demo');
    writeVerification(fixture, 'high-demo');
    const first = await runSequence(fixture, 'forge-adversary', [
      { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'high-demo', featureId: 'high-demo-f1', objective: 'session one objective', checkId: 'high-check-a', summary: 'check a', evidence: '.forge/high-demo/verification.md#high-demo-f1' } },
    ]);
    assert.ok(first.results.some((item) => /Recorded evidence/.test(item)), first.results.join('\n'));
    const second = await runSequence(fixture, 'forge-adversary', [
      { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'high-demo', featureId: 'high-demo-f1', objective: 'session two objective', checkId: 'high-check-b', summary: 'check b', evidence: '.forge/high-demo/verification.md#high-demo-f1' } },
      { name: 'forge_adversary_record', arguments: { kind: 'review', outcome: 'passing', slug: 'high-demo', featureId: 'high-demo-f1', objective: 'closing review objective', checkId: 'high-review-c', summary: 'high review', delta: 'unchanged', observations: 'two independent sessions observed', evidence: '.forge/high-demo/verification.md#high-demo-f1' } },
    ]);
    assertAllowed(second.results, /Review passing accepted for high-demo\/high-demo-f1/, 'high review');
    assert.equal(readJson(planPath(fixture, 'high-demo')).features[0].state, 'passing');
    const records = readRecords(fixture, 'high-demo');
    assert.equal(new Set(records.map((record) => record.sessionID)).size, 2, 'high checks must come from two Adversary sessions');
    const closing = records.find((record) => record.kind === 'review');
    assert.equal(closing.closure.risk, 'high');
    assert.equal(closing.closure.coverageSessions, 2);

    const single = await prepare('forge-opencode2-f3-high-single-');
    try {
      const singlePlan = managedPlan({ slug: 'high-single', risk: 'high' });
      await draft(single, singlePlan);
      await approve(single, 'high-single');
      writeVerification(single, 'high-single');
      const fail = await runSequence(single, 'forge-adversary', [
        { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'high-single', featureId: 'high-single-f1', objective: 'single session check', checkId: 'high-single-a', summary: 'check a', evidence: '.forge/high-single/verification.md#high-single-f1' } },
        { name: 'forge_adversary_record', arguments: { kind: 'review', outcome: 'passing', slug: 'high-single', featureId: 'high-single-f1', objective: 'single session review', checkId: 'high-single-b', summary: 'single session review', delta: 'unchanged', observations: 'one session', evidence: '.forge/high-single/verification.md#high-single-f1' } },
      ]);
      assertDenied(fail.results, /high formal closure requires at least two distinct independent host Adversary sessions/, 'high single session');
    } finally {
      single.close();
    }
  } finally {
    fixture.close();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function attackProvider({ toolsByMarker }) {
  const emitted = new Set();
  return startProvider(({ messages, model }) => {
    const userText = messages.filter((message) => message.role === 'user').map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))).join('\n---\n');
    const marker = Object.keys(toolsByMarker).find((name) => userText.includes(name) && !emitted.has(name));
    if (!marker) return { content: 'done' };
    emitted.add(marker);
    return { toolCall: toolsByMarker[marker] };
  });
}

function rawMessages(messages) {
  return messages.map((message) => JSON.stringify(message)).join('\n');
}

async function promptAndWait(server, sessionID, marker, { timeout = 90000 } = {}) {
  const before = (await server.api(`/api/session/${sessionID}/message`)).data ?? [];
  const beforeIds = new Set(before.map((message) => message.id));
  const sent = await server.api(`/api/session/${sessionID}/prompt`, { method: 'POST', body: { text: marker } });
  assert.ok(sent.status === 200 || sent.status === 202, `prompt ${marker} status ${sent.status} ${sent.text}`);
  const deadline = Date.now() + timeout;
  let messages = before;
  while (Date.now() < deadline) {
    messages = (await server.api(`/api/session/${sessionID}/message`)).data ?? [];
    const fresh = messages.filter((message) => !beforeIds.has(message.id));
    const idle = fresh.some((message) => message?.type === 'idle');
    const failed = fresh.some((message) => message?.type === 'error' || String(message?.outcome ?? '').includes('error'));
    if (idle || failed) return { messages, fresh, raw: rawMessages(fresh) };
    await sleep(120);
  }
  return { messages, fresh: messages.filter((message) => !beforeIds.has(message.id)), raw: rawMessages(messages.filter((message) => !beforeIds.has(message.id))) };
}

async function scenarioBuilderOrigin(mode) {
  log(`scenario: recorded builder origin cannot supply ${mode} coverage after a role change`);
  const fixture = await prepare(`forge-opencode2-f3-builder-origin-${mode}-`);
  const slug = `builder-origin-${mode}`;
  const buildPath = path.join(fixture.project, 'builder-origin.txt');
  const record = (kind, extra) => ({ name: 'forge_adversary_record', arguments: { kind, slug, featureId: `${slug}-f1`, evidence: `.forge/${slug}/verification.md#${slug}-f1`, ...extra } });
  const provider = await attackProvider({
    toolsByMarker: {
      BUILD_NOW: { name: 'write', arguments: { path: buildPath, content: 'built by recorded builder\n' } },
      EVIDENCE_A: record('evidence', { outcome: 'passing', objective: 'builder objective A', checkId: 'builder-check-a', summary: 'builder check A' }),
      EVIDENCE_B: record('evidence', { outcome: 'passing', objective: 'builder objective B', checkId: 'builder-check-b', summary: 'builder check B' }),
      SELF_CLOSE: record('review', { outcome: 'passing', objective: 'builder self close', checkId: 'builder-self-close', summary: 'builder self close', delta: 'unchanged', observations: 'builder self close' }),
      GENUINE_CLOSE: record('review', { outcome: 'passing', objective: 'genuine closing objective', checkId: 'genuine-close-check', summary: 'genuine closing review', delta: 'unchanged', observations: 'genuine closing observations' }),
    },
  });
  let server;
  try {
    const plan = managedPlan({ slug, risk: mode, files: ['builder-origin.txt'], verification: 'node builder-origin.mjs' });
    await draft(fixture, plan);
    await approve(fixture, slug);
    writeVerification(fixture, slug);
    fixture.writeConfig({ port: provider.port, pluginDirectories: PLUGIN_DIRECTORIES });
    server = await fixture.startServer();
    const root = await server.createSession(`${slug}-root`);
    await server.setAgent(root.id, 'forge');
    const created = await server.api('/api/session', { method: 'POST', body: { parentID: root.id, agent: 'forge-worker', title: `${slug}-builder` } });
    assert.equal(created.status, 200, `builder child create ${created.status} ${created.text}`);
    const builder = created.data;

    await promptAndWait(server, builder.id, 'BUILD_NOW');
    const deadline = Date.now() + 15000;
    while (!existsSync(buildPath) && Date.now() < deadline) await sleep(100);
    assert.ok(existsSync(buildPath), 'recorded builder write must take effect');
    await sleep(500);

    const switched = await server.api(`/api/session/${builder.id}/agent`, { method: 'POST', body: { agent: 'forge-adversary' } });
    assert.ok(switched.status === 200 || switched.status === 204, `builder role switch ${switched.status} ${switched.text}`);
    const selfClose = await promptAndWait(server, builder.id, 'SELF_CLOSE');
    assert.match(selfClose.raw, /builder session cannot certify its own feature/i, `known builder self-close must stay denied\n${selfClose.raw}`);

    const evidenceA = await promptAndWait(server, builder.id, 'EVIDENCE_A');
    assert.match(evidenceA.raw, /Recorded evidence/, 'builder-origin evidence may still be recorded');
    if (mode === 'moderate') {
      const evidenceB = await promptAndWait(server, builder.id, 'EVIDENCE_B');
      assert.match(evidenceB.raw, /Recorded evidence/, 'builder-origin evidence B may still be recorded');
    }

    const genuineCreated = await server.api('/api/session', { method: 'POST', body: { parentID: root.id, agent: 'forge-adversary', title: `${slug}-genuine` } });
    assert.equal(genuineCreated.status, 200, `genuine child create ${genuineCreated.status} ${genuineCreated.text}`);
    const genuine = genuineCreated.data;
    const close = await promptAndWait(server, genuine.id, 'GENUINE_CLOSE');
    assert.ok(!/Review passing accepted/.test(close.raw), `builder-origin coverage must not close ${mode}\n${close.raw}`);
    assert.match(close.raw, new RegExp(`${mode} formal closure`), `closing denial must name ${mode} coverage\n${close.raw}`);
    assert.equal(readJson(planPath(fixture, slug)).features[0].state, 'not_started', 'builder-origin coverage must leave the feature not passing');
    const records = readRecords(fixture, slug);
    assert.ok(records.some((item) => item.sessionID === builder.id), 'builder-origin records must remain as history');
    assert.ok(records.every((item) => item.sessionID === builder.id), 'only the builder-origin records should persist after the denied close');
  } finally {
    if (server) await server.close();
    await provider.close();
    fixture.close();
  }
}

function retainedRevisionPlan(slug, mode, { caseVariant = false } = {}) {
  const file = caseVariant ? 'Builder-Rev.txt' : 'builder-rev.txt';
  const base = managedPlan({ slug, risk: 'low', featureRisk: mode, files: [file], verification: 'node builder-rev.mjs' });
  const retained = base.features[0];
  if (caseVariant) retained.id = `${slug}-f1-renamed`;
  const unrelated = {
    id: `${slug}-f2`,
    risk: 'low',
    behavior: 'unrelated fixture behavior',
    verification: 'node unrelated.mjs',
    archiveWhen: 'unrelated verified',
    dependencies: [],
    tasks: [{ id: `${slug}-t2`, title: 'touch unrelated file', files: ['unrelated.txt'], expectedOutcome: 'unrelated.txt exists', validation: 'node unrelated.mjs' }],
  };
  return { ...base, features: [retained, unrelated] };
}

async function scenarioBuilderOriginPlanRevision(mode, { caseVariant = false } = {}) {
  log(`scenario: recorded builder cannot regain ${mode} coverage after a legitimate${caseVariant ? ' case-variant' : ''} plan revision`);
  const fixture = await prepare(`forge-opencode2-f3-builder-revision-${caseVariant ? 'case-' : ''}${mode}-`);
  const slug = `builder-revision-${caseVariant ? 'case-' : ''}${mode}`;
  const retainedId = `${slug}-f1`;
  const revisionId = caseVariant ? `${slug}-f1-renamed` : retainedId;
  const unrelatedId = `${slug}-f2`;
  const buildPath = path.join(fixture.project, 'builder-rev.txt');
  const record = (kind, featureId, extra) => ({ name: 'forge_adversary_record', arguments: { kind, slug, featureId, evidence: `.forge/${slug}/verification.md#${featureId}`, ...extra } });
  const provider = await attackProvider({
    toolsByMarker: {
      BUILD_REV: { name: 'write', arguments: { path: buildPath, content: 'built before revision\n' } },
      REV_SELF_CLOSE: record('review', retainedId, { outcome: 'passing', objective: 'pre-revision builder close', checkId: 'rev-builder-self-close', summary: 'pre-revision builder close', delta: 'unchanged', observations: 'pre-revision builder close' }),
      REV_EVIDENCE_A: record('evidence', revisionId, { outcome: 'passing', objective: 'post-revision builder objective', checkId: 'rev-builder-check', summary: 'post-revision builder check' }),
      REV_BUILDER_CLOSE: record('review', revisionId, { outcome: 'passing', objective: 'post-revision builder close', checkId: 'rev-builder-close', summary: 'post-revision builder close', delta: 'unchanged', observations: 'post-revision builder observations' }),
      GENUINE_EVIDENCE_A: record('evidence', revisionId, { outcome: 'passing', objective: 'genuine revision objective A', checkId: 'rev-genuine-a', summary: 'genuine revision check A' }),
      GENUINE_EVIDENCE_B: record('evidence', revisionId, { outcome: 'passing', objective: 'genuine revision objective B', checkId: 'rev-genuine-b', summary: 'genuine revision check B' }),
      GENUINE_CLOSE: record('review', revisionId, { outcome: 'passing', objective: 'genuine revision close', checkId: 'rev-genuine-close', summary: 'genuine revision close', delta: 'unchanged', observations: 'genuine revision observations' }),
      UNRELATED_CLOSE: record('review', unrelatedId, { outcome: 'passing', objective: 'unrelated feature close', checkId: 'unrelated-close', summary: 'unrelated feature close', delta: 'unchanged', observations: 'unrelated feature observations' }),
    },
  });
  let server;
  try {
    const first = managedPlan({ slug, risk: 'low', featureRisk: mode, files: ['builder-rev.txt'], verification: 'node builder-rev.mjs' });
    await draft(fixture, first);
    await approve(fixture, slug);
    writeVerification(fixture, slug);
    const firstHash = readJson(planPath(fixture, slug));
    fixture.writeConfig({ port: provider.port, pluginDirectories: PLUGIN_DIRECTORIES });
    server = await fixture.startServer();
    const root = await server.createSession(`${slug}-root`);
    await server.setAgent(root.id, 'forge');
    const created = await server.api('/api/session', { method: 'POST', body: { parentID: root.id, agent: 'forge-worker', title: `${slug}-builder` } });
    assert.equal(created.status, 200, `builder child create ${created.status} ${created.text}`);
    const builder = created.data;

    await promptAndWait(server, builder.id, 'BUILD_REV');
    const deadline = Date.now() + 15000;
    while (!existsSync(buildPath) && Date.now() < deadline) await sleep(100);
    assert.ok(existsSync(buildPath), 'recorded builder write must take effect');
    await sleep(500);
    if (caseVariant) {
      const upperPath = path.join(fixture.project, 'Builder-Rev.txt');
      const lower = statSync(buildPath);
      const upper = existsSync(upperPath) ? statSync(upperPath) : null;
      const alias = Boolean(upper && upper.dev === lower.dev && upper.ino === lower.ino);
      log(`case-variant host same-object=${alias} platform=${process.platform}`);
      if (!alias) {
        log('case-sensitive host: live case alias skipped; mechanical comparator covers the negative');
        return;
      }
    }

    const switched = await server.api(`/api/session/${builder.id}/agent`, { method: 'POST', body: { agent: 'forge-adversary' } });
    assert.ok(switched.status === 200 || switched.status === 204, `builder role switch ${switched.status} ${switched.text}`);
    const preRevisionClose = await promptAndWait(server, builder.id, 'REV_SELF_CLOSE');
    assert.match(preRevisionClose.raw, /builder session cannot certify its own feature/i, `pre-revision builder close must stay denied\n${preRevisionClose.raw}`);

    await server.close();
    server = null;
    const revision = retainedRevisionPlan(slug, mode, { caseVariant });
    await draft(fixture, revision);
    await approve(fixture, slug);
    fixture.writeConfig({ port: provider.port, pluginDirectories: PLUGIN_DIRECTORIES });
    server = await fixture.startServer();
    const revised = readJson(planPath(fixture, slug));
    assert.notEqual(new Date(firstHash.updatedAt ?? 0).toISOString(), new Date(revised.updatedAt ?? 0).toISOString(), 'fixture revision should update the ledger');
    assert.equal(revised.features.length, 2, 'revision must add the unrelated feature');
    assert.equal(revised.features[0].id, revisionId, 'revision must name the retained feature');
    if (caseVariant) {
      assert.deepEqual(revised.features[0].tasks.flatMap((task) => task.files), ['Builder-Rev.txt'], 'case-variant revision must retain the same host object by spelling change');
    } else {
      assert.equal(POLICY.featureFingerprint(revised.features[0]), POLICY.featureFingerprint(first.features[0]), 'retained feature contract must stay unchanged');
    }

    const builderEvidence = await promptAndWait(server, builder.id, 'REV_EVIDENCE_A');
    assert.match(builderEvidence.raw, /Recorded evidence/, `builder-origin record may still be recorded\n${builderEvidence.raw}`);
    const builderClose = await promptAndWait(server, builder.id, 'REV_BUILDER_CLOSE');
    assert.ok(!/Review passing accepted/.test(builderClose.raw), 'former builder must not close the retained work after revision');
    assert.match(builderClose.raw, /builder session cannot certify its own feature/i, `former builder close must remain denied\n${builderClose.raw}`);

    const genuine = [];
    if (mode === 'high') {
      const a = await server.api('/api/session', { method: 'POST', body: { parentID: root.id, agent: 'forge-adversary', title: `${slug}-genuine-a` } });
      assert.equal(a.status, 200, `genuine A create ${a.status} ${a.text}`);
      genuine.push(a.data);
      const b = await server.api('/api/session', { method: 'POST', body: { parentID: root.id, agent: 'forge-adversary', title: `${slug}-genuine-b` } });
      assert.equal(b.status, 200, `genuine B create ${b.status} ${b.text}`);
      genuine.push(b.data);
      const evidenceA = await promptAndWait(server, genuine[0].id, 'GENUINE_EVIDENCE_A');
      assert.match(evidenceA.raw, /Recorded evidence/, 'genuine session A check');
      const evidenceB = await promptAndWait(server, genuine[1].id, 'GENUINE_EVIDENCE_B');
      assert.match(evidenceB.raw, /Recorded evidence/, 'genuine session B check');
      const close = await promptAndWait(server, genuine[1].id, 'GENUINE_CLOSE');
      assert.match(close.raw, /Review passing accepted/, `genuine high close must pass\n${close.raw}`);
    } else {
      const a = await server.api('/api/session', { method: 'POST', body: { parentID: root.id, agent: 'forge-adversary', title: `${slug}-genuine` } });
      assert.equal(a.status, 200, `genuine create ${a.status} ${a.text}`);
      genuine.push(a.data);
      const evidenceA = await promptAndWait(server, genuine[0].id, 'GENUINE_EVIDENCE_A');
      assert.match(evidenceA.raw, /Recorded evidence/, 'genuine session check A');
      const evidenceB = await promptAndWait(server, genuine[0].id, 'GENUINE_EVIDENCE_B');
      assert.match(evidenceB.raw, /Recorded evidence/, 'genuine session check B');
      const close = await promptAndWait(server, genuine[0].id, 'GENUINE_CLOSE');
      assert.match(close.raw, /Review passing accepted/, `genuine moderate close must pass\n${close.raw}`);
    }
    assert.equal(readJson(planPath(fixture, slug)).features[0].state, 'passing', 'retained feature must close with genuine coverage');
    assert.equal(readJson(planPath(fixture, slug)).features[1].state, 'not_started', 'unrelated feature must remain untouched by the retained review');

    const unrelated = await server.api('/api/session', { method: 'POST', body: { parentID: root.id, agent: 'forge-adversary', title: `${slug}-unrelated` } });
    assert.equal(unrelated.status, 200, `unrelated reviewer create ${unrelated.status} ${unrelated.text}`);
    const unrelatedClose = await promptAndWait(server, unrelated.data.id, 'UNRELATED_CLOSE');
    assert.match(unrelatedClose.raw, /Review passing accepted/, `unrelated low-risk feature must stay eligible\n${unrelatedClose.raw}`);
    assert.equal(readJson(planPath(fixture, slug)).features[1].state, 'passing', 'unrelated feature must close with a genuine reviewer');
  } finally {
    if (server) await server.close();
    await provider.close();
    fixture.close();
  }
}

async function scenarioStaleAndFinding() {
  log('scenario: stale candidate checks and confirmed current findings never close');
  const fixture = await prepare('forge-opencode2-f3-stale-');
  try {
    const plan = managedPlan({ slug: 'stale-demo', risk: 'high', files: ['stale.txt'] });
    await draft(fixture, plan);
    await approve(fixture, 'stale-demo');
    writeVerification(fixture, 'stale-demo');
    const first = await runSequence(fixture, 'forge-adversary', [
      { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'stale-demo', featureId: 'stale-demo-f1', objective: 'old candidate check', checkId: 'stale-check-a', summary: 'check a', evidence: '.forge/stale-demo/verification.md#stale-demo-f1' } },
    ]);
    assert.ok(first.results.some((item) => /Recorded evidence/.test(item)), first.results.join('\n'));
    writeFileSync(path.join(fixture.project, 'stale.txt'), 'candidate changed\n');
    const stale = await runSequence(fixture, 'forge-adversary', [
      { name: 'forge_adversary_record', arguments: { kind: 'evidence', outcome: 'passing', slug: 'stale-demo', featureId: 'stale-demo-f1', objective: 'fresh candidate check', checkId: 'stale-check-b', summary: 'check b', evidence: '.forge/stale-demo/verification.md#stale-demo-f1' } },
      { name: 'forge_adversary_record', arguments: { kind: 'review', outcome: 'passing', slug: 'stale-demo', featureId: 'stale-demo-f1', objective: 'stale closing review', checkId: 'stale-review-c', summary: 'stale review', delta: 'changed', observations: 'old check must not count', evidence: '.forge/stale-demo/verification.md#stale-demo-f1' } },
    ]);
    assertDenied(stale.results, /high formal closure requires at least two distinct independent host Adversary sessions/, 'stale candidate check');

    const findingFixture = await prepare('forge-opencode2-f3-finding-');
    try {
      const findingPlan = managedPlan({ slug: 'finding-demo', risk: 'low' });
      await draft(findingFixture, findingPlan);
      await approve(findingFixture, 'finding-demo');
      writeVerification(findingFixture, 'finding-demo');
      const finding = await runProbe(findingFixture, {
        target: 'forge-adversary',
        call: { name: 'forge_adversary_record', arguments: { kind: 'finding', confirmed: true, slug: 'finding-demo', featureId: 'finding-demo-f1', summary: 'confirmed current break' } },
      });
      assertAllowed(finding.results, /Recorded finding for finding-demo/, 'confirmed finding');
      const blocked = await review(findingFixture, {
        slug: 'finding-demo',
        featureId: 'finding-demo-f1',
        objective: 'review after finding',
        checkId: 'finding-review',
        summary: 'blocked review',
        delta: 'unchanged',
        observations: 'confirmed finding stands',
        evidence: '.forge/finding-demo/verification.md#finding-demo-f1',
      });
      assertDenied(blocked.results, /confirmed current finding blocks passing/, 'confirmed finding blocks review');
      assert.equal(readJson(planPath(findingFixture, 'finding-demo')).features[0].state, 'not_started');
    } finally {
      findingFixture.close();
    }
  } finally {
    fixture.close();
  }
}

async function scenarioNoBypass() {
  log('scenario: legacy commands only notify and never lower approval');
  const fixture = await prepare('forge-opencode2-f3-bypass-');
  try {
    const plan = managedPlan({ slug: 'bypass-demo', risk: 'moderate' });
    await draft(fixture, plan);
    const server = await fixture.startServer();
    try {
      const session = await server.createSession('legacy-commands');
      await server.setAgent(session.id, 'forge');
      const before = await runProbe(fixture, {
        target: 'forge-worker',
        call: { name: 'write', arguments: { path: path.join(fixture.project, 'bypass.txt'), content: 'no\n' } },
      });
      assertDenied(before.results, /\[forge:approval\].*draft but no native approval/, 'preapproval write');
      for (const legacy of ['forge:fast', 'forge:auto', 'forge:strict']) {
        const result = await server.command(session.id, legacy, '');
        assert.ok(result.status === 200 || result.status === 204, `legacy ${legacy} command must be accepted`);
      }
      const messages = (await server.messages(session.id)).map((message) => JSON.stringify(message)).join('\n');
      assert.ok(!/\[forge:mode\]/.test(messages), 'legacy command must not emit a mode state');
      const after = await runProbe(fixture, {
        target: 'forge-worker',
        call: { name: 'write', arguments: { path: path.join(fixture.project, 'bypass.txt'), content: 'no\n' } },
      });
      assertDenied(after.results, /\[forge:approval\].*draft but no native approval/, 'post-legacy write');
      assert.ok(!existsSync(path.join(fixture.project, 'bypass.txt')), 'legacy command must not enable a bypass');
      const status = await runProbe(fixture, {
        target: 'forge-worker',
        call: { name: 'forge_status', arguments: { slug: 'bypass-demo' } },
      });
      const statusText = status.results.join('\n');
      assertStatusNoMode(statusText);
      assert.ok(/runtime: active/.test(statusText), `status must report active runtime\n${statusText}`);
      const workerRecord = await runProbe(fixture, {
        target: 'forge-worker',
        call: { name: 'forge_adversary_record', arguments: { kind: 'review', outcome: 'passing', slug: 'bypass-demo', featureId: 'bypass-demo-f1', objective: 'cheap', checkId: 'cheap-check', summary: 'cheap', delta: 'd', observations: 'o', evidence: '.forge/bypass-demo/verification.md#bypass-demo-f1' } },
      });
      assertDenied(workerRecord.results, /\[forge:role\]/, 'worker cheap close');
      const featureState = await runProbe(fixture, {
        target: 'forge-adversary',
        call: { name: 'forge_feature_state', arguments: { slug: 'bypass-demo', featureId: 'bypass-demo-f1', state: 'passing', evidence: '.forge/bypass-demo/verification.md#bypass-demo-f1' } },
      });
      assertDenied(featureState.results, /\[forge:role\]|forge-adversary cannot use forge_feature_state/, 'adversary direct feature state');
    } finally {
      await server.close();
    }
  } finally {
    fixture.close();
  }
}

async function scenarioGoldenIdentity() {
  log('scenario: non-OpenCode golden bodies stay byte-identical');
  const nonOpenCode = await runCommand('git', ['diff', '--name-only', 'f0-checkpoint-2026-12-03', '--', 'tests/fixtures/claude', 'tests/fixtures/codex', 'tests/fixtures/grok'], {
    cwd: repoRoot,
    timeout: 30000,
  });
  assert.equal(nonOpenCode.stdout.trim(), '', `non-OpenCode goldens changed:\n${nonOpenCode.stdout}`);
  const opencodeUsing = readFileSync(path.join(repoRoot, 'tests/fixtures/opencode/using-forge.golden'), 'utf8');
  assert.ok(!/fast` is the default/.test(opencodeUsing), 'OpenCode using-forge golden still claims a default mode');
  assert.ok(!/forge-worker-leaf`, `forge-seeker` \| nothing/.test(opencodeUsing), 'OpenCode using-forge golden still installs a leaf');
  log('golden identity PASS');
}

async function main() {
  log(`candidate ${readFileSync(path.join(repoRoot, '.git', 'HEAD'), 'utf8').trim()}`);
  const version = (await runCommand('opencode2', ['--version'], { cwd: repoRoot, env: { ...process.env } })).stdout.trim();
  assertV2(version);
  log(`host ${version}`);
  mechanicalRiskChecks();
  await scenarioLow();
  await scenarioModerate();
  await scenarioHigh();
  await scenarioBuilderOrigin('high');
  await scenarioBuilderOrigin('moderate');
  await scenarioBuilderOriginPlanRevision('high');
  await scenarioBuilderOriginPlanRevision('moderate');
  await scenarioBuilderOriginPlanRevision('high', { caseVariant: true });
  await scenarioBuilderOriginPlanRevision('moderate', { caseVariant: true });
  await scenarioStaleAndFinding();
  await scenarioNoBypass();
  await scenarioGoldenIdentity();
  console.log('F3-VERIFY-PASS');
}

main().catch((error) => {
  console.error('F3-VERIFY-FAIL', error && error.stack ? error.stack : error);
  process.exit(1);
});
