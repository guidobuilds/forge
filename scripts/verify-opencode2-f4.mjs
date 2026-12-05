import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertV2,
  createFixture,
  opencodeBin,
  repoRoot,
  startProvider,
  subagentCallProbe,
  toolResults,
} from './opencode2-live-harness.mjs';

const PLUGIN_DIRECTORIES = ['./plugins/forge-policy'];
const EXACT_HOST = '2.4.3';
const FORGE_SCOPED_TOOLS = ['forge_use', 'forge_task_state', 'forge_feature_state', 'forge_planner_draft', 'forge_adversary_record'];

function log(message) {
  console.log(`F4-VERIFY ${message}`);
}

function sourceText(name) {
  return readFileSync(path.join(repoRoot, 'assets', 'opencode-plugin', name), 'utf8');
}

function directToolProbe({ call }) {
  let emitted = false;
  return ({ model, tools }) => {
    if (!emitted && model === 'parent' && tools.includes(call.name)) {
      emitted = true;
      return { toolCall: call };
    }
    return { content: 'ok' };
  };
}

function catalogProbe() {
  return () => ({ content: 'ok' });
}

async function prepare(prefix, { plugin = true } = {}) {
  const fixture = createFixture(prefix);
  await fixture.initProject();
  const install = await fixture.install({ plugin });
  assert.equal(install.status, 0, `install failed\n${install.stdout}\n${install.stderr}`);
  if (plugin) {
    assert.ok(existsSync(path.join(fixture.pluginsDir, 'forge-policy', 'index.js')), 'plugin install must write the runtime');
  }
  return fixture;
}

async function runAgent(fixture, agent, handler, prompt = 'PROBE') {
  const provider = await startProvider(handler);
  try {
    fixture.writeConfig({ port: provider.port, pluginDirectories: PLUGIN_DIRECTORIES });
    const result = await fixture.run(opencodeBin, ['run', '--standalone', '--agent', agent, '--format', 'json', prompt], {
      cwd: fixture.project,
      env: fixture.env(),
      requireOk: false,
      timeout: 120000,
    });
    const root = provider.requests.find((request) => request.model === 'parent' && request.tools.length > 0);
    return { result, root, requests: provider.requests, results: toolResults(provider.requests) };
  } finally {
    await provider.close();
  }
}

function sorted(values) {
  return [...new Set(values)].sort();
}

function assertNoForgeLedgerTools(tools, label) {
  for (const tool of FORGE_SCOPED_TOOLS) {
    assert.ok(!tools.includes(tool), `${label} must not expose ${tool}: ${tools.join(',')}`);
  }
}

function mechanicalChecks() {
  log('mechanical: removed permission mutation, stream listeners, and unbounded root cache');
  const index = sourceText('index.js');
  for (const token of ['applySessionPermissions', 'session.update', 'session.created', 'agent.selected', 'ROOT_AGENTS', 'sessionPermissionRules']) {
    assert.ok(!index.includes(token), `index.js must not reference ${token}`);
  }
  const policy = sourceText('policy.js');
  assert.ok(!policy.includes('sessionPermissionRules'), 'policy.js must not export sessionPermissionRules');
  const types = sourceText('policy.d.ts');
  assert.ok(!types.includes('sessionPermissionRules'), 'policy.d.ts must not declare sessionPermissionRules');
  assert.match(index, /FORGE_SCOPED_TOOLS/);
  assert.match(index, /isForgeSession/);
  assert.match(index, /forge_adversary_record/);
  assert.match(index, /validatePassingClosure/);
  assert.ok(!/getMode|setMode|normalizeMode/.test(index), 'runtime must not read or store a mode');
  log('mechanical PASS');
}

async function scenarioNativeCatalog() {
  log('scenario: build/plan catalogs are native plus diagnostic status; forge root stays question/subagent');
  const plain = await prepare('forge-opencode2-f4-native-plain-', { plugin: false });
  const plugin = await prepare('forge-opencode2-f4-native-plugin-');
  try {
    const plainBuild = await runAgent(plain, 'build', catalogProbe());
    const plainPlan = await runAgent(plain, 'plan', catalogProbe());
    const pluginBuild = await runAgent(plugin, 'build', catalogProbe());
    const pluginPlan = await runAgent(plugin, 'plan', catalogProbe());
    assert.ok(plainBuild.root, 'plain build request missing');
    assert.ok(plainPlan.root, 'plain plan request missing');
    assert.ok(pluginBuild.root, 'plugin build request missing');
    assert.ok(pluginPlan.root, 'plugin plan request missing');
    assert.ok(pluginBuild.root.tools.includes('forge_status'), `build retains diagnostic status: ${pluginBuild.root.tools.join(',')}`);
    assertNoForgeLedgerTools(pluginBuild.root.tools, 'build');
    assertNoForgeLedgerTools(pluginPlan.root.tools, 'plan');
    assert.deepEqual(sorted(pluginBuild.root.tools.filter((tool) => tool !== 'forge_status')), sorted(plainBuild.root.tools), 'build native catalog must be unchanged');
    assert.deepEqual(sorted(pluginPlan.root.tools.filter((tool) => tool !== 'forge_status')), sorted(plainPlan.root.tools), 'plan native catalog must be unchanged');

    const forge = await runAgent(plugin, 'forge', catalogProbe());
    assert.ok(forge.root, 'forge request missing');
    assert.deepEqual(sorted(forge.root.tools), ['question', 'subagent'], 'forge root keeps exactly question/subagent');
    assertNoForgeLedgerTools(forge.root.tools, 'forge root');

    const buildStatus = await runAgent(plugin, 'build', directToolProbe({ call: { name: 'forge_status', arguments: {} } }));
    const buildText = buildStatus.results.join('\n');
    assert.match(buildText, /runtime: inactive/, `build status must be diagnostic\n${buildText}`);
    assert.match(buildText, /scope: Forge policy only applies when the primary agent is forge/);
    const planStatus = await runAgent(plugin, 'plan', directToolProbe({ call: { name: 'forge_status', arguments: {} } }));
    const planText = planStatus.results.join('\n');
    assert.match(planText, /runtime: inactive/, `plan status must be diagnostic\n${planText}`);
    assert.equal(existsSync(path.join(plugin.project, '.forge')), false, 'inactive build/plan must not create Forge state');
  } finally {
    plain.close();
    plugin.close();
  }
}

async function scenarioForgeChildren() {
  log('scenario: active forge children keep role-mediated tools and storage');
  const fixture = await prepare('forge-opencode2-f4-children-');
  try {
    const worker = await runAgent(fixture, 'forge', subagentCallProbe({ target: 'forge-worker', call: { name: 'forge_status', arguments: {} } }));
    const workerChild = worker.requests.find((request) => request.model === 'role-worker');
    assert.ok(workerChild, 'worker child request missing');
    assert.ok(workerChild.tools.includes('edit') && workerChild.tools.includes('shell'), `worker child keeps builder tools: ${workerChild.tools.join(',')}`);
    assert.ok(workerChild.tools.includes('forge_status') && workerChild.tools.includes('forge_task_state'), 'worker child keeps mediated ledger/status');
    assert.match(worker.results.join('\n'), /runtime: active/, 'worker child must reach active storage');

    const planner = await runAgent(fixture, 'forge', subagentCallProbe({ target: 'forge-planner', call: { name: 'read', arguments: { path: 'README.md' } } }));
    const plannerChild = planner.requests.find((request) => request.model === 'role-planner');
    assert.ok(plannerChild, 'planner child request missing');
    assert.ok(plannerChild.tools.includes('read') && plannerChild.tools.includes('forge_planner_draft'), `planner child keeps its read-only catalog: ${plannerChild.tools.join(',')}`);
    assert.ok(!plannerChild.tools.includes('edit') && !plannerChild.tools.includes('shell') && !plannerChild.tools.includes('write'), `planner child is read-only: ${plannerChild.tools.join(',')}`);
    assert.equal(existsSync(path.join(fixture.project, '.forge')), false, 'read-only child work must not create Forge state');
  } finally {
    fixture.close();
  }
}

async function scenarioSwitch() {
  log('scenario: real session switches forge->build->plan->forge without persisted permission mutation');
  const fixture = await prepare('forge-opencode2-f4-switch-');
  const server = await fixture.startServer();
  try {
    const session = await server.createSession('switch');
    const agents = [];
    const readAgent = async (expected) => {
      const deadline = Date.now() + 5000;
      for (;;) {
        const response = await server.api(`/api/session/${session.id}`);
        assert.equal(response.status, 200, `session read failed: ${response.status}`);
        const data = response.data;
        assert.equal('permissions' in data, false, 'the plugin must not persist a permissions field');
        if (data.agent === expected) {
          agents.push(data.agent);
          return data;
        }
        if (Date.now() > deadline) throw new Error(`session did not switch to ${expected}; saw ${data.agent}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    await server.setAgent(session.id, 'forge');
    const forgeData = await readAgent('forge');
    await server.setAgent(session.id, 'build');
    const buildData = await readAgent('build');
    await server.setAgent(session.id, 'plan');
    const planData = await readAgent('plan');
    await server.setAgent(session.id, 'forge');
    const restored = await readAgent('forge');
    assert.deepEqual(agents, ['forge', 'build', 'plan', 'forge'], `agent switch order drifted: ${agents.join(' -> ')}`);
    assert.ok(forgeData && buildData && planData && restored);
    const transitions = (await server.messages(session.id))
      .filter((message) => message.type === 'agent-switched')
      .sort((left, right) => (left.time?.created ?? 0) - (right.time?.created ?? 0))
      .map((message) => ({ agent: message.agent, previous: message.previous ?? null }));
    assert.equal(transitions.length, 4, `expected four switch events: ${JSON.stringify(transitions)}`);
    assert.deepEqual(transitions.map((item) => item.agent), ['forge', 'build', 'plan', 'forge']);
    assert.deepEqual(transitions.map((item) => item.previous), [null, 'forge', 'build', 'plan']);
    assert.equal(existsSync(path.join(fixture.project, '.forge')), false, 'agent switching must not create Forge state');
  } finally {
    await server.close();
    fixture.close();
  }
}

async function main() {
  const version = execFileSync(opencodeBin, ['--version'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  assertV2(version);
  const match = /(\d+\.\d+\.\d+)/.exec(version);
  assert.ok(match, `unparseable version ${version}`);
  assert.equal(match[1], EXACT_HOST, `F4 requires isolated host ${EXACT_HOST}, got ${version}`);
  const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  log(`candidate ${candidate}`);
  log(`host ${version}`);
  mechanicalChecks();
  await scenarioNativeCatalog();
  await scenarioForgeChildren();
  await scenarioSwitch();
  log('real: host 2.4.3 --standalone fixtures with temp HOME/XDG/OPENCODE_DB/TMPDIR and loopback synthetic provider');
  log('real: source/runtime guard tests live in tests/opencode-runtime.test.ts');
  console.log('F4-VERIFY-PASS');
}

main().catch((error) => {
  console.error('F4-VERIFY-FAIL', error && error.stack ? error.stack : error);
  process.exit(1);
});
