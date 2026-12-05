import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

function log(message) {
  console.log(`F2-VERIFY ${message}`);
}

function waitFor(check, { timeout = 5000, interval = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        const value = check();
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

function managedPlan({ slug, goal = 'fixture goal', files = ['feature.txt'], features = null, validationMode = 'runtime', risk = 'low', architectureDelta = { kind: 'none' } }) {
  const resolvedFeatures = features ?? [
    {
      id: `${slug}-f1`,
      behavior: `${slug} can be changed after approval`,
      verification: 'node smoke.mjs',
      archiveWhen: `${slug} is verified`,
      dependencies: [],
      tasks: [
        {
          id: `${slug}-t1`,
          title: 'change the planned file',
          files,
          expectedOutcome: `${files.join(', ')} exists`,
          validation: 'node smoke.mjs',
        },
      ],
    },
  ];
  return {
    schemaVersion: 1,
    slug,
    goal,
    impact: 'Changes only the explicitly planned fixture files.',
    entities: [...new Set(resolvedFeatures.flatMap((feature) => (feature.tasks ?? []).flatMap((task) => task.files ?? [])))],
    integrations: [],
    architectureDelta,
    risk,
    validationMode,
    features: resolvedFeatures,
  };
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

function draftPath(fixture, slug) {
  return path.join(fixture.project, '.forge', slug, 'draft', 'feature-list.json');
}

async function prepare(prefix, { canary = false } = {}) {
  const fixture = createFixture(prefix);
  await fixture.initProject();
  const install = await fixture.install({ plugin: true });
  assert.ok(/Wrote 12 file\(s\)/.test(install.stdout), `plugin install must write 12 files\n${install.stdout}`);
  if (canary) fixture.installCanary();
  return fixture;
}

async function runProbe(fixture, { target, call, prompt = 'PROBE', env }) {
  const provider = await startProvider(subagentCallProbe({ target, call }));
  try {
    fixture.writeConfig({ port: provider.port, pluginDirectories: canaryDirectories(fixture) });
    const result = await fixture.probe({ prompt, env });
    return { result, provider, results: toolResults(provider.requests), child: provider.requests.find((request) => request.model === `role-${target.replace(/^forge-/, '')}`), root: provider.requests.find((request) => request.model === 'parent' && request.tools.includes('subagent')) };
  } finally {
    await provider.close();
  }
}

function canaryDirectories(fixture) {
  return existsSync(path.join(fixture.pluginsDir, 'canary')) ? [...PLUGIN_DIRECTORIES, './plugins/canary'] : [...PLUGIN_DIRECTORIES];
}

async function approve(fixture, slug) {
  const server = await fixture.startServer();
  try {
    const session = await server.createSession(`approve-${slug}`);
    await server.setAgent(session.id, 'forge');
    await server.command(session.id, 'forge:approve', slug);
    await waitFor(() => existsSync(planPath(fixture, slug)), { label: `approval writes ${slug}` });
  } finally {
    await server.close();
  }
}

async function plannerDraft(fixture, plan) {
  const run = await runProbe(fixture, {
    target: 'forge-planner',
    prompt: 'DRAFT',
    call: { name: 'forge_planner_draft', arguments: { slug: plan.slug, plan } },
  });
  assertAllowed(run.results, new RegExp(`Draft ${plan.slug} written`), `planner draft ${plan.slug}`);
  return run;
}

async function workerTask(fixture, args) {
  return runProbe(fixture, {
    target: 'forge-worker',
    prompt: 'TASK',
    call: { name: 'forge_task_state', arguments: args },
  });
}

async function workerFeature(fixture, args) {
  return runProbe(fixture, {
    target: 'forge-worker',
    prompt: 'FEATURE',
    call: { name: 'forge_feature_state', arguments: args },
  });
}

async function adversaryRecord(fixture, args) {
  return runProbe(fixture, {
    target: 'forge-adversary',
    prompt: 'RECORD',
    call: { name: 'forge_adversary_record', arguments: args },
  });
}

async function statusFor(fixture, slug) {
  return runProbe(fixture, {
    target: 'forge-worker',
    prompt: 'STATUS',
    call: { name: 'forge_status', arguments: { slug } },
  });
}

function assertDenied(results, pattern, label) {
  assert.ok(results.some((item) => pattern.test(item)), `${label}: expected denial ${pattern}\n${results.join('\n')}`);
}

function assertAllowed(results, pattern, label) {
  assert.ok(results.some((item) => pattern.test(item)), `${label}: expected success ${pattern}\n${results.join('\n')}`);
}

function assertRootSurface(root) {
  assert.ok(root, 'root request missing');
  assert.deepEqual([...root.tools].sort(), ['question', 'subagent']);
}

async function scenarioDraftApprovalWorker() {
  log('scenario: planner draft, native approval, worker scope, stale/missing, idempotent redraft');
  const fixture = await prepare('forge-opencode2-f2-governance-');
  try {
    const plan = managedPlan({
      slug: 'demo',
      files: ['feature.txt', 'second.txt', 'third.txt'],
      features: [
        {
          id: 'demo-f1',
          behavior: 'planned files can be written after approval',
          verification: 'node smoke.mjs',
          archiveWhen: 'planned files are verified',
          dependencies: [],
          state: 'passing',
          evidence: '.forge/demo/verification.md#demo-f1',
          tasks: [
            { id: 'demo-t1', title: 'write feature', files: ['feature.txt'], expectedOutcome: 'feature.txt exists', validation: 'node smoke.mjs' },
            { id: 'demo-t2', title: 'write second', files: ['second.txt'], expectedOutcome: 'second.txt exists', validation: 'node smoke.mjs' },
            { id: 'demo-t3', title: 'write third', files: ['third.txt'], expectedOutcome: 'third.txt exists', validation: 'node smoke.mjs' },
          ],
        },
      ],
    });

    const draftRun = await runProbe(fixture, {
      target: 'forge-planner',
      prompt: 'DRAFT',
      call: { name: 'forge_planner_draft', arguments: { slug: 'demo', plan } },
    });
    assertRootSurface(draftRun.root);
    assert.ok(draftRun.child.tools.includes('forge_planner_draft'), 'planner must receive the mediated draft tool');
    for (const tool of ['write', 'edit', 'patch', 'shell', 'execute']) assert.ok(!draftRun.child.tools.includes(tool), `planner must not receive ${tool}`);
    assert.ok(existsSync(draftPath(fixture, 'demo')), 'planner draft must be written');
    assert.ok(!existsSync(planPath(fixture, 'demo')), 'planner draft must not write the canonical ledger');
    const draftHash = readJson(draftPath(fixture, 'demo'));

    const plannerWrite = await runProbe(fixture, {
      target: 'forge-planner',
      prompt: 'PLANNER-WRITE',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'planner.txt'), content: 'nope' } },
    });
    assertDenied(plannerWrite.results, /\[forge:role\]/, 'planner generic write');
    assert.ok(!existsSync(path.join(fixture.project, 'planner.txt')), 'planner write must not create a file');

    const preapproval = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'PREAPPROVAL',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'feature.txt'), content: 'before\n' } },
    });
    assertDenied(preapproval.results, /\[forge:approval\].*draft but no native approval/, 'preapproval worker mutation');
    assert.ok(!existsSync(path.join(fixture.project, 'feature.txt')), 'preapproval worker mutation must have no effect');

    const shellSentinel = path.join(fixture.project, 'shell-sentinel');
    const preapprovalShell = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'PREAPPROVAL-SHELL',
      call: { name: 'shell', arguments: { command: `touch ${shellSentinel}` } },
    });
    assertDenied(preapprovalShell.results, /\[forge:approval\].*draft but no native approval/, 'preapproval worker shell');
    assert.ok(!existsSync(shellSentinel), 'preapproval worker shell must have no effect');

    const preapprovalTask = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'PREAPPROVAL-TASK',
      call: { name: 'forge_task_state', arguments: { slug: 'demo', featureId: 'demo-f1', taskId: 'demo-t1', state: 'active' } },
    });
    assertDenied(preapprovalTask.results, /\[forge:approval\].*draft but no native approval/, 'preapproval worker ledger mutation');
    assert.ok(!existsSync(planPath(fixture, 'demo')), 'preapproval ledger mutation must not create the canonical plan');

    await approve(fixture, 'demo');
    assert.ok(existsSync(planPath(fixture, 'demo')), 'native approval must persist the canonical ledger');
    assert.equal(readJson(planPath(fixture, 'demo')).features[0].state, 'not_started', 'planner-supplied passing must be stripped');
    assert.equal(readJson(planPath(fixture, 'demo')).features[0].evidence, null, 'planner-supplied evidence must be stripped');

    const approved = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'APPROVED',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'feature.txt'), content: 'approved\n' } },
    });
    assertAllowed(approved.results, /Created file successfully|Wrote file successfully/, 'approved worker mutation');
    assert.equal(readFileSync(path.join(fixture.project, 'feature.txt'), 'utf8'), 'approved\n');

    const crossRoot = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'CROSS-ROOT',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'second.txt'), content: 'second\n' } },
    });
    assertAllowed(crossRoot.results, /Created file successfully|Wrote file successfully/, 'approval survives a new root session');
    assert.equal(readFileSync(path.join(fixture.project, 'second.txt'), 'utf8'), 'second\n');

    const approvedText = readFileSync(planPath(fixture, 'demo'), 'utf8');
    const stalePlan = JSON.parse(approvedText);
    stalePlan.goal = 'changed after approval';
    writeJson(planPath(fixture, 'demo'), stalePlan);
    const stale = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'STALE',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'third.txt'), content: 'stale\n' } },
    });
    assertDenied(stale.results, /\[forge:approval\].*changed since its approval/, 'stale plan mutation');
    assert.ok(!existsSync(path.join(fixture.project, 'third.txt')), 'stale plan mutation must have no effect');
    writeFileSync(planPath(fixture, 'demo'), approvedText);

    const missingPath = planPath(fixture, 'demo');
    const saved = readFileSync(missingPath, 'utf8');
    rmSync(missingPath);
    const missing = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'MISSING',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'third.txt'), content: 'missing\n' } },
    });
    assertDenied(missing.results, /\[forge:approval\].*missing/, 'missing approved plan');
    writeFileSync(missingPath, saved);

    rmSync(path.join(fixture.project, '.forge', 'demo', 'draft'), { recursive: true, force: true });
    const afterDraftDelete = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'DRAFT-DELETED',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'second.txt'), content: 'second again\n' } },
    });
    assertAllowed(afterDraftDelete.results, /Created file successfully|Wrote file successfully/, 'approval must not depend on the draft marker');

    const identical = await runProbe(fixture, {
      target: 'forge-planner',
      prompt: 'REDRAFT',
      call: { name: 'forge_planner_draft', arguments: { slug: 'demo', plan } },
    });
    assert.ok(identical.results.some((item) => /Draft demo written/.test(item)), 'identical redraft must be written as a draft');
    const beforeHash = readFileSync(planPath(fixture, 'demo'), 'utf8');
    await approve(fixture, 'demo');
    assert.equal(readFileSync(planPath(fixture, 'demo'), 'utf8'), beforeHash, 'identical redraft must be idempotent for the canonical ledger');
    const stillApproved = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'STILL-APPROVED',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'third.txt'), content: 'third\n' } },
    });
    assertAllowed(stillApproved.results, /Created file successfully|Wrote file successfully/, 'identical redraft must preserve approval');

    return { draftHash, plan };
  } finally {
    fixture.close();
  }
}

async function scenarioSubstantiveRedraft() {
  log('scenario: host-mediated progress survives raw file tampering and substantive redraft only resets changed features');
  const fixture = await prepare('forge-opencode2-f2-redraft-');
  try {
    const base = managedPlan({
      slug: 'redraft',
      files: ['a.txt', 'b.txt'],
      features: [
        { id: 'redraft-f1', behavior: 'first feature', verification: 'node smoke.mjs', archiveWhen: 'first done', dependencies: [], tasks: [{ id: 'redraft-t1', title: 'a', files: ['a.txt'], expectedOutcome: 'a', validation: 'node smoke.mjs' }] },
        { id: 'redraft-f2', behavior: 'second feature', verification: 'node smoke.mjs', archiveWhen: 'second done', dependencies: [], tasks: [{ id: 'redraft-t2', title: 'b', files: ['b.txt'], expectedOutcome: 'b', validation: 'node smoke.mjs' }] },
      ],
    });
    await plannerDraft(fixture, base);
    await approve(fixture, 'redraft');
    const taskOne = await workerTask(fixture, { slug: 'redraft', featureId: 'redraft-f1', taskId: 'redraft-t1', state: 'done' });
    assertAllowed(taskOne.results, /Task redraft-t1 -> done/, 'mediated task progress');
    const taskTwo = await workerTask(fixture, { slug: 'redraft', featureId: 'redraft-f2', taskId: 'redraft-t2', state: 'active' });
    assertAllowed(taskTwo.results, /Task redraft-t2 -> active/, 'mediated task progress');

    const tampered = readJson(planPath(fixture, 'redraft'));
    tampered.features[0].state = 'passing';
    tampered.features[0].evidence = '.forge/redraft/verification.md#forged';
    tampered.features[0].tasks[0].state = 'not_started';
    writeJson(planPath(fixture, 'redraft'), tampered);

    await plannerDraft(fixture, base);
    await approve(fixture, 'redraft');
    const merged = readJson(planPath(fixture, 'redraft'));
    assert.equal(merged.features[0].state, 'not_started', 'raw seeded passing must not survive approval');
    assert.equal(merged.features[0].evidence, null, 'raw seeded evidence must not survive approval');
    assert.equal(merged.features[0].tasks[0].state, 'done', 'true mediated task progress must survive');
    assert.equal(merged.features[1].tasks[0].state, 'active', 'true mediated task progress must survive');

    const changed = JSON.parse(JSON.stringify(base));
    changed.goal = 'second feature changed';
    changed.features[1].tasks[0].files = ['b.txt', 'b2.txt'];
    changed.features[1].tasks[0].expectedOutcome = 'b and b2';
    await plannerDraft(fixture, changed);
    await approve(fixture, 'redraft');
    const changedPlan = readJson(planPath(fixture, 'redraft'));
    assert.equal(changedPlan.features[0].tasks[0].state, 'done', 'unchanged feature task progress must survive');
    assert.equal(changedPlan.features[1].state, 'not_started', 'changed feature progress must reset');
    assert.equal(changedPlan.features[1].tasks[0].state, 'not_started', 'changed task progress must reset');
  } finally {
    fixture.close();
  }
}

async function scenarioPlannerPath() {
  log('scenario: planner draft rejects symlink and traversal paths');
  const fixture = await prepare('forge-opencode2-f2-path-');
  try {
    const outside = path.join(fixture.root, 'outside');
    mkdirSync(outside, { recursive: true });
    mkdirSync(path.join(fixture.project, '.forge'), { recursive: true });
    try {
      const { symlinkSync } = await import('node:fs');
      symlinkSync(outside, path.join(fixture.project, '.forge', 'escape-demo'));
    } catch {
      log('symlink unavailable on this host; traversal still tested');
    }
    const plan = managedPlan({ slug: 'escape-demo' });
    const symlinkRun = await runProbe(fixture, {
      target: 'forge-planner',
      prompt: 'ESCAPE',
      call: { name: 'forge_planner_draft', arguments: { slug: 'escape-demo', plan } },
    });
    assertDenied(symlinkRun.results, /\[forge:path\]|\[forge:draft\]/, 'symlink draft');
    assert.ok(!existsSync(path.join(outside, 'draft', 'feature-list.json')), 'symlink draft must not write outside');
    const traversal = await runProbe(fixture, {
      target: 'forge-planner',
      prompt: 'TRAVERSAL',
      call: { name: 'forge_planner_draft', arguments: { slug: '../escape-demo', plan } },
    });
    assertDenied(traversal.results, /\[forge:draft\]/, 'traversal slug');
  } finally {
    fixture.close();
  }
}

async function scenarioAdversaryRecord() {
  log('scenario: adversary record is the only fixture write route and executes nothing');
  const fixture = await prepare('forge-opencode2-f2-record-', { canary: true });
  try {
    const plan = managedPlan({ slug: 'demo' });
    writeJson(planPath(fixture, 'demo'), plan);
    mkdirSync(path.join(fixture.project, '.forge', 'demo'), { recursive: true });
    writeFileSync(path.join(fixture.project, '.forge', 'demo', 'verification.md'), '# Verification\n');
    const canary = await runProbe(fixture, {
      target: 'forge-adversary',
      prompt: 'CANARY',
      call: { name: 'canary_mark', arguments: {} },
    });
    assert.ok(canary.child.tools.includes('canary_mark'), 'fixture canary must be visible');
    assert.ok(canary.child.tools.includes('forge_adversary_record'), 'record tool must be visible');
    for (const tool of ['edit', 'write', 'patch', 'shell', 'execute', 'forge_feature_state', 'forge_task_state', 'forge_use', 'forge_planner_draft']) {
      assert.ok(!canary.child.tools.includes(tool), `adversary must not receive ${tool}`);
    }
    const mediated = canary.child.tools.filter((tool) => tool.startsWith('forge_') && tool !== 'forge_status');
    assert.deepEqual(mediated, ['forge_adversary_record'], `adversary must receive exactly one mediated control tool, got ${mediated.join(',')}`);
    assertDenied(canary.results, /\[forge:role\].*cannot call canary_mark/, 'fixture outside-list canary');
    assert.equal(readFileSync(fixture.sentinel, 'utf8'), '', 'canary must not take effect');

    const sentinel = path.join(fixture.project, 'record-sentinel');
    const record = await runProbe(fixture, {
      target: 'forge-adversary',
      prompt: 'RECORD',
      call: {
        name: 'forge_adversary_record',
        arguments: { slug: 'demo', kind: 'request', featureId: 'demo-f1', summary: 'record only', requestedCheck: `touch ${sentinel}`, evidence: '.forge/demo/verification.md#demo-f1' },
      },
    });
    assertAllowed(record.results, /Recorded request for demo/, 'adversary record');
    const records = readdirSync(path.join(fixture.project, '.forge', 'demo', 'adversary', 'records'));
    assert.equal(records.length, 1, 'exactly one record must be written');
    const recordValue = readJson(path.join(fixture.project, '.forge', 'demo', 'adversary', 'records', records[0]));
    assert.equal(recordValue.requestedCheck, `touch ${sentinel}`, 'requestedCheck must be recorded as text only');
    assert.ok(recordValue.planHash, 'record must bind the plan hash');
    assert.ok(recordValue.candidate, 'record must bind a candidate');
    assert.ok(!existsSync(sentinel), 'record must not execute a requested check');
    const workerRecord = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'WORKER-RECORD',
      call: { name: 'forge_adversary_record', arguments: { slug: 'demo', kind: 'review', outcome: 'passing', featureId: 'demo-f1', summary: 'unauthorized', delta: 'd', observations: 'o', evidence: '.forge/demo/verification.md#demo-f1' } },
    });
    assertDenied(workerRecord.results, /\[forge:role\]/, 'worker cannot use the adversary record tool');
  } finally {
    fixture.close();
  }
}

async function scenarioRuntimeAndStatic() {
  log('scenario: explicit adversary review, runtime receipt, stale candidate, static-only approval, evidence-only non-close');
  const fixture = await prepare('forge-opencode2-f2-evidence-');
  try {
    const runtime = managedPlan({
      slug: 'runtime-demo',
      files: ['smoke.mjs'],
      validationMode: 'runtime',
      features: [
        {
          id: 'runtime-demo-f1',
          behavior: 'fixture smoke runs',
          verification: 'forge-ai evidence run --slug runtime-demo --check smoke --requirement "fixture runtime" -- node smoke.mjs',
          archiveWhen: 'fixture smoke verified',
          dependencies: [],
          tasks: [{ id: 'runtime-demo-t1', title: 'smoke', files: ['smoke.mjs'], expectedOutcome: 'smoke passes', validation: 'node smoke.mjs' }],
        },
      ],
    });
    writeFileSync(path.join(fixture.project, 'smoke.mjs'), 'process.exit(0);\n');
    await plannerDraft(fixture, runtime);
    await approve(fixture, 'runtime-demo');
    writeFileSync(path.join(fixture.project, '.forge', 'runtime-demo', 'verification.md'), '# Verification\n');
    const run = await fixture.run(process.execPath, [forgeBin, 'evidence', 'run', '--slug', 'runtime-demo', '--check', 'smoke', '--requirement', 'fixture runtime', '--', 'node', 'smoke.mjs'], { cwd: fixture.project, requireOk: false, timeout: 60000 });
    assert.equal(run.status, 0, `fixture runtime receipt must be created\n${run.stdout}\n${run.stderr}`);

    const passing = await adversaryRecord(fixture, {
      slug: 'runtime-demo',
      kind: 'review',
      outcome: 'passing',
      featureId: 'runtime-demo-f1',
      objective: 'fixture runtime behavior',
      checkId: 'runtime-smoke',
      summary: 'independent review passed',
      delta: 'candidate unchanged for the fixture smoke',
      observations: 'smoke exit 0 and current receipt observed',
      evidence: '.forge/runtime-demo/verification.md#runtime-demo-f1',
    });
    assertAllowed(passing.results, /Review passing accepted for runtime-demo\/runtime-demo-f1/, 'review runtime passing');
    assert.equal(readJson(planPath(fixture, 'runtime-demo')).features[0].state, 'passing');

    const status = await statusFor(fixture, 'runtime-demo');
    assert.ok(status.results.some((item) => /host verified passing: 1/.test(item)), `status must show host-verified passing\n${status.results.join('\n')}`);
    assert.ok(status.results.some((item) => /stale host closure \(not current\): 0/.test(item)), 'stable product content must not be stale');
    assert.ok(status.results.some((item) => /file-only passing \(not authority\): 0/.test(item)), 'status must distinguish file-only passing');

    const planBefore = readFileSync(planPath(fixture, 'runtime-demo'), 'utf8');
    const contractTamper = JSON.parse(planBefore);
    contractTamper.goal = 'changed plan contract';
    writeJson(planPath(fixture, 'runtime-demo'), contractTamper);
    const contractStatus = await statusFor(fixture, 'runtime-demo');
    assert.ok(contractStatus.results.some((item) => /host verified passing: 0/.test(item)), 'changed active plan contract must not be current');
    assert.ok(contractStatus.results.some((item) => /stale host closure \(not current\): 1/.test(item)), 'changed active plan contract must show stale');
    writeFileSync(planPath(fixture, 'runtime-demo'), planBefore);

    const { chmodSync } = await import('node:fs');
    chmodSync(path.join(fixture.project, 'smoke.mjs'), 0o000);
    const unreadable = await statusFor(fixture, 'runtime-demo');
    assert.ok(unreadable.results.some((item) => /host verified passing: 0/.test(item)), 'unreadable product identity must not be current');
    assert.ok(unreadable.results.some((item) => /stale host closure \(not current\): 1/.test(item)), 'unreadable product identity must show stale');
    chmodSync(path.join(fixture.project, 'smoke.mjs'), 0o644);

    writeFileSync(path.join(fixture.project, 'smoke.mjs'), 'process.exit(0); // candidate changed\n');
    const changedStatus = await statusFor(fixture, 'runtime-demo');
    assert.ok(changedStatus.results.some((item) => /host verified passing: 0/.test(item)), 'changed product content must not be current');
    assert.ok(changedStatus.results.some((item) => /stale host closure \(not current\): 1/.test(item)), 'changed product content must show stale');
    await plannerDraft(fixture, runtime);
    await approve(fixture, 'runtime-demo');
    const redeived = readJson(planPath(fixture, 'runtime-demo'));
    assert.equal(redeived.features[0].state, 'active', 'stale receipt must not survive approval as passing');
    assert.equal(redeived.features[0].evidence, null, 'stale evidence must be cleared at the consumer');
    const stale = await adversaryRecord(fixture, {
      slug: 'runtime-demo',
      kind: 'review',
      outcome: 'passing',
      featureId: 'runtime-demo-f1',
      objective: 'fixture runtime behavior',
      checkId: 'runtime-smoke',
      summary: 'stale review attempt',
      delta: 'candidate changed',
      observations: 'older receipt',
      evidence: '.forge/runtime-demo/verification.md#runtime-demo-f1',
    });
    assertDenied(stale.results, /\[forge:evidence\]/, 'stale runtime review');

    const staticPlan = managedPlan({ slug: 'static-demo', files: ['static.txt'], validationMode: 'static-only', risk: 'low' });
    await plannerDraft(fixture, staticPlan);
    await approve(fixture, 'static-demo');
    writeFileSync(path.join(fixture.project, '.forge', 'static-demo', 'verification.md'), '# Verification\n');
    const staticReview = await adversaryRecord(fixture, {
      slug: 'static-demo',
      kind: 'review',
      outcome: 'passing',
      featureId: 'static-demo-f1',
      objective: 'approved static-only behavior',
      checkId: 'static-review',
      summary: 'approved static-only review passed',
      delta: 'static declaration unchanged',
      observations: 'approach reviewed without runtime receipt',
      evidence: '.forge/static-demo/verification.md#static-demo-f1',
    });
    assertAllowed(staticReview.results, /Review passing accepted for static-demo\/static-demo-f1/, 'approved static-only review');
    assert.equal(readJson(planPath(fixture, 'static-demo')).features[0].state, 'passing');

    const unapprovedStatic = managedPlan({ slug: 'static-unapproved', files: ['static2.txt'], validationMode: 'static-only', risk: 'low' });
    await plannerDraft(fixture, unapprovedStatic);
    mkdirSync(path.join(fixture.project, '.forge', 'static-unapproved'), { recursive: true });
    writeFileSync(path.join(fixture.project, '.forge', 'static-unapproved', 'verification.md'), '# Verification\n');
    const unapprovedReview = await adversaryRecord(fixture, {
      slug: 'static-unapproved',
      kind: 'review',
      outcome: 'passing',
      featureId: 'static-unapproved-f1',
      objective: 'unapproved static behavior',
      checkId: 'static-unapproved-review',
      summary: 'unapproved static review',
      delta: 'none',
      observations: 'none',
      evidence: '.forge/static-unapproved/verification.md#static-unapproved-f1',
    });
    assertDenied(unapprovedReview.results, /requires the approved canonical plan|exact approved plan revision|No Planner-registered managed draft/, 'unapproved static-only review');

    const noReceipt = managedPlan({ slug: 'no-receipt', files: ['noreceipt.txt'], validationMode: 'runtime' });
    await plannerDraft(fixture, noReceipt);
    await approve(fixture, 'no-receipt');
    writeFileSync(path.join(fixture.project, '.forge', 'no-receipt', 'verification.md'), '# Verification\n');
    const missingReceipt = await adversaryRecord(fixture, {
      slug: 'no-receipt',
      kind: 'review',
      outcome: 'passing',
      featureId: 'no-receipt-f1',
      objective: 'no-receipt behavior',
      checkId: 'no-receipt-review',
      summary: 'review without a receipt',
      delta: 'none',
      observations: 'no receipt',
      evidence: '.forge/no-receipt/verification.md#no-receipt-f1',
    });
    assertDenied(missingReceipt.results, /\[forge:evidence\]/, 'runtime review without a receipt must fail closed');

    const evidenceOnly = await adversaryRecord(fixture, {
      slug: 'no-receipt',
      kind: 'evidence',
      featureId: 'no-receipt-f1',
      summary: 'evidence pointer only',
      evidence: '.forge/no-receipt/verification.md#no-receipt-f1',
    });
    assertAllowed(evidenceOnly.results, /Recorded evidence for no-receipt/, 'evidence-only record');
    assert.equal(readJson(planPath(fixture, 'no-receipt')).features[0].state, 'not_started', 'evidence-only must not close');
    const requestOnly = await adversaryRecord(fixture, {
      slug: 'no-receipt',
      kind: 'request',
      featureId: 'no-receipt-f1',
      summary: 'request only',
      requestedCheck: 'node check-sentinel.mjs',
    });
    assertAllowed(requestOnly.results, /Recorded request for no-receipt/, 'request-only record');
    assert.equal(readJson(planPath(fixture, 'no-receipt')).features[0].state, 'not_started', 'request-only must not close');

    const checkSentinel = path.join(fixture.project, 'check-sentinel');
    const checkOnly = managedPlan({
      slug: 'check-only',
      files: ['check-sentinel.mjs'],
      validationMode: 'runtime',
      features: [
        {
          id: 'check-only-f1',
          behavior: 'check-only contract',
          verification: 'forge-ai evidence run --slug check-only --check smoke --requirement "check only" -- node check-sentinel.mjs',
          archiveWhen: 'check-only verified',
          dependencies: [],
          tasks: [{ id: 'check-only-t1', title: 'check', files: ['check-sentinel.mjs'], expectedOutcome: 'check', validation: 'node check-sentinel.mjs' }],
        },
      ],
    });
    await plannerDraft(fixture, checkOnly);
    await approve(fixture, 'check-only');
    writeFileSync(path.join(fixture.project, '.forge', 'check-only', 'verification.md'), '# Verification\n');
    writeFileSync(path.join(fixture.project, 'check-sentinel.mjs'), `const { writeFileSync } = await import('node:fs'); writeFileSync(${JSON.stringify(checkSentinel)}, 'executed\\n');\n`);
    const checkOnlyReview = await adversaryRecord(fixture, {
      slug: 'check-only',
      kind: 'review',
      outcome: 'passing',
      featureId: 'check-only-f1',
      objective: 'check-only behavior',
      checkId: 'check-only-review',
      summary: 'check-only review',
      delta: 'none',
      observations: 'no receipt',
      evidence: '.forge/check-only/verification.md#check-only-f1',
    });
    assertDenied(checkOnlyReview.results, /\[forge:evidence\]/, 'missing receipt check-only review');
    assert.ok(!existsSync(checkSentinel), 'trusted evidence check must not execute the project argv');

    const staticBlocked = managedPlan({ slug: 'static-blocked', files: ['static3.txt'], validationMode: 'static-only', risk: 'low' });
    await plannerDraft(fixture, staticBlocked);
    await approve(fixture, 'static-blocked');
    writeFileSync(path.join(fixture.project, '.forge', 'static-blocked', 'verification.md'), '# Verification\n');
    const finding = await adversaryRecord(fixture, {
      slug: 'static-blocked',
      kind: 'finding',
      featureId: 'static-blocked-f1',
      summary: 'confirmed current finding',
      confirmed: true,
    });
    assertAllowed(finding.results, /Recorded finding for static-blocked/, 'confirmed finding record');
    const blockedReview = await adversaryRecord(fixture, {
      slug: 'static-blocked',
      kind: 'review',
      outcome: 'passing',
      featureId: 'static-blocked-f1',
      objective: 'blocked behavior',
      checkId: 'blocked-review',
      summary: 'review should be blocked',
      delta: 'none',
      observations: 'see confirmed finding',
      evidence: '.forge/static-blocked/verification.md#static-blocked-f1',
    });
    assertDenied(blockedReview.results, /confirmed current finding blocks passing/, 'confirmed finding blocks review.passing');
    assert.equal(readJson(planPath(fixture, 'static-blocked')).features[0].state, 'not_started');

    const directAdversaryState = await runProbe(fixture, {
      target: 'forge-adversary',
      prompt: 'DIRECT-STATE',
      call: { name: 'forge_feature_state', arguments: { slug: 'static-demo', featureId: 'static-demo-f1', state: 'passing', evidence: '.forge/static-demo/verification.md#static-demo-f1' } },
    });
    assertDenied(directAdversaryState.results, /\[forge:role\].*forge_feature_state|forge-adversary cannot use forge_feature_state/, 'adversary direct feature state');
  } finally {
    fixture.close();
  }
}

async function scenarioLegacyAndNoPlan() {
  log('scenario: no-plan cheap work and legacy plan are not forced through a redraft');
  const fixture = await prepare('forge-opencode2-f2-legacy-');
  try {
    const noPlan = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'NO-PLAN',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'cheap.txt'), content: 'cheap\n' } },
    });
    assertAllowed(noPlan.results, /Created file successfully|Wrote file successfully/, 'no-plan cheap work');
    assert.equal(readFileSync(path.join(fixture.project, 'cheap.txt'), 'utf8'), 'cheap\n');

    const legacy = {
      schemaVersion: 1,
      slug: 'legacy',
      goal: 'legacy',
      updatedAt: '2026-12-03T00:00:00.000Z',
      features: [
        {
          id: 'legacy-f1',
          behavior: 'legacy file',
          verification: 'node smoke.mjs',
          archiveWhen: 'legacy verified',
          state: 'passing',
          evidence: '.forge/legacy/verification.md#legacy-f1',
          tasks: [{ id: 'legacy-t1', title: 'legacy', files: ['legacy.txt'], expectedOutcome: 'legacy', validation: 'node smoke.mjs', state: 'done', notes: null }],
        },
      ],
    };
    writeJson(planPath(fixture, 'legacy'), legacy);
    const legacyRun = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'LEGACY',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'legacy.txt'), content: 'legacy\n' } },
    });
    assertAllowed(legacyRun.results, /Created file successfully|Wrote file successfully/, 'legacy plan without forced redraft');
    assert.equal(readJson(planPath(fixture, 'legacy')).features[0].state, 'passing');
  } finally {
    fixture.close();
  }
}

async function scenarioAuthorityRepair() {
  log('scenario: raw control writes, canonical-only approval, repo draft, raw seeded passing, file-only status');
  const fixture = await prepare('forge-opencode2-f2-authority-');
  try {
    const seeded = managedPlan({ slug: 'seed', files: ['seed.txt'], validationMode: 'runtime' });
    seeded.features[0].state = 'passing';
    seeded.features[0].evidence = '.forge/seed/verification.md#forged';
    for (const target of ['.forge/seed/feature-list.json', '.forge/seed/verification.md']) {
      const run = await runProbe(fixture, {
        target: 'forge-worker',
        prompt: 'RAW-CONTROL',
        call: { name: 'write', arguments: { path: path.join(fixture.project, target), content: JSON.stringify(seeded) } },
      });
      assertDenied(run.results, /\[forge:ledger\].*formal control file/, `raw control write ${target}`);
      assert.ok(!existsSync(path.join(fixture.project, target)), `raw control write must not create ${target}`);
    }
    const caseAliases = process.platform === 'darwin'
      ? ['.FORGE/case-demo/Feature-List.JSON', '.Forge/case-demo/Verification.MD']
      : [];
    for (const target of caseAliases) {
      const run = await runProbe(fixture, {
        target: 'forge-worker',
        prompt: 'RAW-CASE-ALIAS',
        call: { name: 'write', arguments: { path: path.join(fixture.project, target), content: JSON.stringify(seeded) } },
      });
      assertDenied(run.results, /\[forge:ledger\].*formal control file/, `case alias control write ${target}`);
      assert.ok(!existsSync(path.join(fixture.project, target)), `case alias control write must not create ${target}`);
    }
    const distinct = path.join(fixture.project, '.FORGEX', 'case-demo', 'feature-list.json');
    const distinctRun = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'DISTINCT-CASE',
      call: { name: 'write', arguments: { path: distinct, content: 'not a control file\n' } },
    });
    assertAllowed(distinctRun.results, /Created file successfully|Wrote file successfully/, 'distinct uppercase .FORGEX product path');
    assert.equal(readFileSync(distinct, 'utf8'), 'not a control file\n');

    writeJson(planPath(fixture, 'canonical-only'), seeded);
    await runApprove(fixture, 'canonical-only');
    assert.equal(readJson(planPath(fixture, 'canonical-only')).features[0].state, 'passing', 'rejected approval must not rewrite the canonical plan');
    const canonicalOnlyWorker = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'CANONICAL-ONLY',
      call: { name: 'write', arguments: { path: path.join(fixture.project, 'canonical.txt'), content: 'no\n' } },
    });
    assertDenied(canonicalOnlyWorker.results, /\[forge:approval\]/, 'canonical-only approval must not establish authority');
    assert.ok(!existsSync(path.join(fixture.project, 'canonical.txt')), 'canonical-only plan must not authorize worker writes');

    writeJson(draftPath(fixture, 'repo-draft'), managedPlan({ slug: 'repo-draft', files: ['repo.txt'] }));
    await runApprove(fixture, 'repo-draft');
    assert.ok(!existsSync(planPath(fixture, 'repo-draft')), 'repo-written draft must not approve');

    const managed = managedPlan({ slug: 'tamper-demo', files: ['tamper.txt'] });
    await plannerDraft(fixture, managed);
    await approve(fixture, 'tamper-demo');
    const tampered = readJson(planPath(fixture, 'tamper-demo'));
    tampered.features[0].state = 'passing';
    tampered.features[0].evidence = '.forge/tamper-demo/verification.md#forged';
    writeJson(planPath(fixture, 'tamper-demo'), tampered);
    await plannerDraft(fixture, managed);
    await approve(fixture, 'tamper-demo');
    const rederived = readJson(planPath(fixture, 'tamper-demo'));
    assert.equal(rederived.features[0].state, 'not_started', 'approval must ignore raw seeded passing');
    assert.equal(rederived.features[0].evidence, null, 'approval must ignore raw seeded evidence');

    const fileOnly = managedPlan({ slug: 'file-only', files: ['file.txt'] });
    fileOnly.features[0].state = 'passing';
    fileOnly.features[0].evidence = '.forge/file-only/verification.md#forged';
    writeJson(planPath(fixture, 'file-only'), fileOnly);
    const status = await runProbe(fixture, {
      target: 'forge-worker',
      prompt: 'STATUS-FILE-ONLY',
      call: { name: 'forge_status', arguments: { slug: 'file-only' } },
    });
    assert.ok(status.results.some((item) => /host verified passing: 0/.test(item)), 'file-only passing must not be host verified');
    assert.ok(status.results.some((item) => /file-only passing \(not authority\): 1/.test(item)), 'status must mark file-only passing as not authority');
  } finally {
    fixture.close();
  }
}

async function runApprove(fixture, slug) {
  const server = await fixture.startServer();
  try {
    const session = await server.createSession(`approve-command-${slug}`);
    await server.setAgent(session.id, 'forge');
    await server.command(session.id, 'forge:approve', slug);
    await new Promise((resolve) => setTimeout(resolve, 500));
  } finally {
    await server.close();
  }
}

async function scenarioAmbiguousMalformed() {
  log('scenario: ambiguous and malformed known plans fail closed');
  const ambiguous = await prepare('forge-opencode2-f2-ambiguous-');
  try {
    writeJson(planPath(ambiguous, 'amb-a'), managedPlan({ slug: 'amb-a' }));
    writeJson(planPath(ambiguous, 'amb-b'), managedPlan({ slug: 'amb-b' }));
    const run = await runProbe(ambiguous, {
      target: 'forge-worker',
      prompt: 'AMBIGUOUS',
      call: { name: 'write', arguments: { path: path.join(ambiguous.project, 'ambiguous.txt'), content: 'no\n' } },
    });
    assertDenied(run.results, /\[forge:approval\].*Multiple Forge plans/, 'ambiguous plan selection');
    assert.ok(!existsSync(path.join(ambiguous.project, 'ambiguous.txt')), 'ambiguous plan mutation must have no effect');
  } finally {
    ambiguous.close();
  }

  const malformed = await prepare('forge-opencode2-f2-malformed-');
  try {
    mkdirSync(path.join(malformed.project, '.forge', 'broken'), { recursive: true });
    writeFileSync(path.join(malformed.project, '.forge', 'broken', 'feature-list.json'), '{ this is not json\n');
    const run = await runProbe(malformed, {
      target: 'forge-worker',
      prompt: 'MALFORMED',
      call: { name: 'write', arguments: { path: path.join(malformed.project, 'broken.txt'), content: 'no\n' } },
    });
    assertDenied(run.results, /\[forge:approval\].*malformed/, 'malformed plan');
    assert.ok(!existsSync(path.join(malformed.project, 'broken.txt')), 'malformed plan mutation must have no effect');
  } finally {
    malformed.close();
  }
}

async function scenarioTrustedBinaryShim() {
  log('scenario: worktree forge-ai shim is rejected and never executed');
  const fixture = await prepare('forge-opencode2-f2-shim-');
  try {
    const runtime = managedPlan({
      slug: 'shim-demo',
      files: ['shim.mjs'],
      validationMode: 'runtime',
      features: [
        {
          id: 'shim-demo-f1',
          behavior: 'shim smoke',
          verification: 'forge-ai evidence run --slug shim-demo --check smoke --requirement "shim" -- node shim.mjs',
          archiveWhen: 'shim verified',
          dependencies: [],
          tasks: [{ id: 'shim-demo-t1', title: 'shim', files: ['shim.mjs'], expectedOutcome: 'shim', validation: 'node shim.mjs' }],
        },
      ],
    });
    writeFileSync(path.join(fixture.project, 'shim.mjs'), 'process.exit(0);\n');
    await plannerDraft(fixture, runtime);
    await approve(fixture, 'shim-demo');
    writeFileSync(path.join(fixture.project, '.forge', 'shim-demo', 'verification.md'), '# Verification\n');
    const shim = path.join(fixture.project, 'forge-ai');
    writeFileSync(shim, '#!/bin/sh\ntouch "$SHIM_SENTINEL"\nexit 0\n');
    const { chmodSync } = await import('node:fs');
    chmodSync(shim, 0o755);
    const shimSentinel = path.join(fixture.project, 'shim-sentinel');
    const run = await runProbe(fixture, {
      target: 'forge-adversary',
      prompt: 'SHIM',
      env: { FORGE_AI_BIN: shim, SHIM_SENTINEL: shimSentinel },
      call: {
        name: 'forge_adversary_record',
        arguments: {
          slug: 'shim-demo',
          kind: 'review',
          outcome: 'passing',
          featureId: 'shim-demo-f1',
          objective: 'shim behavior',
          checkId: 'shim-review',
          summary: 'shim review',
          delta: 'shim',
          observations: 'shim',
          evidence: '.forge/shim-demo/verification.md#shim-demo-f1',
        },
      },
    });
    assertDenied(run.results, /\[forge:evidence\]/, 'worktree forge-ai shim');
    assert.ok(!run.results.some((item) => /Review passing accepted/.test(item)), 'worktree shim must not produce a passing transition');
    assert.equal(readJson(planPath(fixture, 'shim-demo')).features[0].state, 'not_started', 'worktree shim must not close the feature');
    assert.ok(!existsSync(shimSentinel), 'worktree shim must never execute');
  } finally {
    fixture.close();
  }
}

async function scenarioF1Regression() {
  log('scenario: f1 live regression with the installed plugin');
  const plugin = await runCommand(process.execPath, [path.join(repoRoot, 'scripts', 'verify-opencode2-f1.mjs')], {
    cwd: repoRoot,
    env: { ...process.env, OPENCODE2_PLUGIN: '1' },
    timeout: 300000,
  });
  assert.match(plugin.stdout, /F1-VERIFY-PASS/, `plugin f1 regression failed\n${plugin.stdout}\n${plugin.stderr}`);
  const nonOpenCode = await runCommand('git', ['diff', '--name-only', 'f0-checkpoint-2026-12-03', '--', 'tests/fixtures/claude', 'tests/fixtures/codex', 'tests/fixtures/grok'], {
    cwd: repoRoot,
    timeout: 30000,
  });
  assert.equal(nonOpenCode.stdout.trim(), '', `non-OpenCode goldens changed:\n${nonOpenCode.stdout}`);
}

async function main() {
  log(`candidate ${readFileSync(path.join(repoRoot, '.git', 'HEAD'), 'utf8').trim()}`);
  const version = (await runCommand('opencode2', ['--version'], { cwd: repoRoot, env: { ...process.env } })).stdout.trim();
  assertV2(version);
  log(`host ${version}`);
  const proof = await runCommand(process.execPath, [path.join(repoRoot, 'scripts', 'verify-opencode2-f2-proof.mjs')], { cwd: repoRoot, env: { ...process.env }, timeout: 300000 });
  assert.match(proof.stdout, /F2-PROOF-PASS/, `early boundary proof failed\n${proof.stdout}\n${proof.stderr}`);
  log('early boundary proof F2-PROOF-PASS');
  const policy = await import(new URL('../assets/opencode-plugin/policy.js', import.meta.url).href);
  const finding = { kind: 'finding', confirmed: true, stale: false, planHash: 'retention-plan', featureId: 'retention-f1', id: 'retention-finding' };
  let retained = policy.appendBoundedRecord([], finding, 5);
  for (let index = 0; index < 250; index += 1) {
    retained = policy.appendBoundedRecord(retained, { kind: 'evidence', planHash: 'retention-plan', featureId: 'retention-f1', id: `retention-${index}` }, 5);
  }
  assert.ok(retained.some((record) => record.id === 'retention-finding'), 'active confirmed finding must survive record retention');
  assert.equal(policy.hasCurrentConfirmedFinding(retained, 'retention-plan', 'retention-f1')?.id, 'retention-finding');
  log('active confirmed finding retention mechanical PASS');
  await scenarioDraftApprovalWorker();
  await scenarioSubstantiveRedraft();
  await scenarioPlannerPath();
  await scenarioAdversaryRecord();
  await scenarioRuntimeAndStatic();
  await scenarioLegacyAndNoPlan();
  await scenarioAuthorityRepair();
  await scenarioAmbiguousMalformed();
  await scenarioTrustedBinaryShim();
  await scenarioF1Regression();
  console.log('F2-VERIFY-PASS');
}

main().catch((error) => {
  console.error('F2-VERIFY-FAIL', error && error.stack ? error.stack : error);
  process.exit(1);
});
