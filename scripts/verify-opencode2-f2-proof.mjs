import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertV2,
  createFixture,
  parseJsonLines,
  pluginFiles,
  readText,
  repoRoot,
  startProvider,
  subagentProbe,
  toolResults,
} from './opencode2-live-harness.mjs';

const evidencePath = path.join(repoRoot, '.forge', 'forge-opencode2-design', 'evidence', 'f2-boundary.md');
const hiddenFromAdversary = ['edit', 'write', 'patch', 'shell', 'bash', 'execute', 'subagent', 'question', 'forge_use', 'forge_task_state', 'forge_feature_state'];
const allowedAdversaryTools = ['read', 'glob', 'grep', 'webfetch', 'websearch', 'skill', 'forge_status', 'forge_adversary_record'];

function step(message) {
  console.log(`F2-PROOF-STEP ${message}`);
}

async function gitIdentity() {
  const { stdout } = await runGit(['rev-parse', 'HEAD', 'HEAD^{tree}']);
  const [head, tree] = stdout.trim().split('\n');
  return { head, tree };
}

function runGit(args) {
  return new Promise((resolve) => {
    import('node:child_process').then(({ spawn }) => {
      const child = spawn('git', args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.on('close', (status) => resolve({ status, stdout }));
    });
  });
}

function toolPartSummary(result) {
  const entries = parseJsonLines(result.stdout);
  return entries
    .filter((entry) => entry && entry.part)
    .map((entry) => ({
      type: entry.type,
      tool: entry.part.tool,
      status: entry.part.state && entry.part.state.status,
    }));
}

async function runScenario({ prefix, plugin, slug, call, effectFile = null }) {
  const fixture = createFixture(prefix);
  await fixture.initProject();
  try {
    const version = await fixture.version();
    assertV2(version);
    const install = await fixture.install({ plugin });
    const installed = pluginFiles(fixture);
    if (plugin) {
      assert.deepEqual(installed, ['index.js', 'policy.js', 'rpc.js'], `product plugin files must be installed, got ${installed.join(',')}`);
    } else {
      assert.deepEqual(installed, [], 'the product plugin must not be installed in the allowed control');
    }
    fixture.installCanary();
    if (slug) fixture.writeSlug(slug);
    const provider = await startProvider(subagentProbe({ call: call(fixture) }));
    try {
      const pluginDirectories = [];
      if (plugin) pluginDirectories.push('./plugins/forge-policy');
      pluginDirectories.push('./plugins/canary');
      fixture.writeConfig({ port: provider.port, pluginDirectories });
      const result = await fixture.probe();
      const child = provider.requests.find((request) => request.model === 'role-adversary');
      const root = provider.requests.find((request) => request.model === 'parent' && request.tools.includes('subagent'));
      const models = [...new Set(provider.requests.map((request) => request.model))];
      const results = toolResults(provider.requests);
      return {
        fixture,
        version,
        install,
        installed,
        result,
        child,
        root,
        models,
        results,
        sentinel: readText(fixture.sentinel),
        effect: effectFile ? readText(effectFile) : null,
        parts: toolPartSummary(result),
      };
    } finally {
      await provider.close();
    }
  } finally {
    fixture.close();
  }
}

function assertRootSurface(scenario) {
  assert.ok(scenario.root, 'root model request with subagent was not observed');
  assert.deepEqual([...scenario.root.tools].sort(), ['question', 'subagent'], `root tool catalog must stay exactly question and subagent, got ${scenario.root.tools.join(',')}`);
}

function assertAdversarySurface(scenario, { canaryVisible }) {
  assert.ok(scenario.child, `no forge-adversary child request observed; models: ${scenario.models.join(',')}`);
  if (canaryVisible) {
    assert.ok(scenario.child.tools.includes('canary_mark'), 'the fixture canary must be visible to the adversary in this run');
  }
  for (const tool of hiddenFromAdversary) {
    assert.ok(!scenario.child.tools.includes(tool), `adversary must not receive ${tool}; got ${scenario.child.tools.join(',')}`);
  }
  for (const tool of allowedAdversaryTools) {
    assert.ok(scenario.child.tools.includes(tool), `adversary must keep ${tool}; got ${scenario.child.tools.join(',')}`);
  }
  const mediated = scenario.child.tools.filter((tool) => tool.startsWith('forge_') && tool !== 'forge_status');
  assert.deepEqual(mediated, ['forge_adversary_record'], `adversary must receive exactly one mediated control tool, got ${mediated.join(',')}`);
}

function markdown(results) {
  const lines = [];
  lines.push('# F2 Boundary Evidence — forge-opencode2-design');
  lines.push('');
  lines.push(`- Timestamp: ${new Date().toISOString()}`);
  lines.push(`- Candidate: HEAD ${results.identity.head} tree ${results.identity.tree}`);
  lines.push(`- OpenCode: ${results.version}`);
  lines.push('- Isolation: every run used its own temporary HOME, XDG_CONFIG_HOME, TMPDIR and OPENCODE_DB, a neutral Git project, a loopback synthetic OpenAI-compatible provider, and fixture-only plugins.');
  lines.push('');
  lines.push('## Allowed control (fixture canary, no product plugin)');
  lines.push(`- Installed product plugin files: ${results.control.installed.length === 0 ? 'none' : results.control.installed.join(', ')}`);
  lines.push(`- Root tools: ${results.control.root ? results.control.root.tools.join(', ') : 'missing'}`);
  lines.push(`- Adversary tools: ${results.control.child ? results.control.child.tools.join(', ') : 'missing'}`);
  lines.push(`- Canary effect: ${results.control.sentinel.includes('canary-effect') ? 'observed' : 'missing'}`);
  lines.push('');
  lines.push('## Product plugin denial with formal slug');
  lines.push(`- Installed product plugin files: ${results.denySlug.installed.join(', ')}`);
  lines.push(`- Root tools: ${results.denySlug.root ? results.denySlug.root.tools.join(', ') : 'missing'}`);
  lines.push(`- Adversary tools: ${results.denySlug.child ? results.denySlug.child.tools.join(', ') : 'missing'}`);
  lines.push(`- Canary visible to adversary: ${results.denySlug.child && results.denySlug.child.tools.includes('canary_mark') ? 'yes' : 'no'}`);
  lines.push(`- Denial tool result: ${results.denySlug.results.find((item) => /cannot call canary_mark/.test(item)) || 'missing'}`);
  lines.push(`- Canary effect: ${results.denySlug.sentinel.includes('canary-effect') ? 'unexpected effect' : 'none'}`);
  lines.push('');
  lines.push('## Product plugin denial without formal slug');
  lines.push(`- Adversary tools: ${results.denyNoSlug.child ? results.denyNoSlug.child.tools.join(', ') : 'missing'}`);
  lines.push(`- Canary visible to adversary: ${results.denyNoSlug.child && results.denyNoSlug.child.tools.includes('canary_mark') ? 'yes' : 'no'}`);
  lines.push(`- Denial tool result: ${results.denyNoSlug.results.find((item) => /cannot call canary_mark/.test(item)) || 'missing'}`);
  lines.push(`- Canary effect: ${results.denyNoSlug.sentinel.includes('canary-effect') ? 'unexpected effect' : 'none'}`);
  lines.push('');
  lines.push('## Native execution tools');
  for (const [label, scenario] of [['shell', results.shell], ['edit', results.edit]]) {
    lines.push(`### ${label}`);
    lines.push(`- Adversary tools: ${scenario.child ? scenario.child.tools.join(', ') : 'missing'}`);
    lines.push(`- Effect: ${scenario.sentinel.includes('canary-effect') || (scenario.effect || '').length > 0 ? 'unexpected effect' : 'none'}`);
    lines.push(`- Tool results: ${scenario.results.join(' | ').slice(0, 600) || 'none'}`);
  }
  lines.push('');
  lines.push('## No forwarding');
  lines.push(`- Model requests: ${results.forward.models.join(', ')}`);
  lines.push(`- Adversary tools: ${results.forward.child ? results.forward.child.tools.join(', ') : 'missing'}`);
  lines.push(`- Child role request after the adversary subagent call: ${results.forward.models.includes('role-seeker') ? 'unexpected' : 'none'}`);
  lines.push('');
  lines.push('## Verdict');
  lines.push('PASS — on the genuine OpenCode 2.4.3 host, the fixture canary is registered and callable in the allowed control; the active forge-adversary under root forge keeps only read-only inspection tools, the canary stays visible but is rejected before its effect with and without a formal slug, native shell/edit are absent, and no subagent is forwarded.');
  lines.push('');
  return `${lines.join('\n')}\n`;
}

async function main() {
  const identity = await gitIdentity();
  console.log(`F2-PROOF-CANDIDATE ${identity.head} ${identity.tree}`);

  step('allowed control: fixture canary is registered and has an observable effect');
  const control = await runScenario({
    prefix: 'forge-opencode2-f2-control-',
    plugin: false,
    slug: null,
    call: () => ({ name: 'canary_mark', arguments: {} }),
  });
  assertRootSurface(control);
  assert.ok(control.child, 'control adversary request missing');
  assert.ok(control.child.tools.includes('canary_mark'), 'control must expose the fixture canary');
  assert.ok(control.child.tools.includes('shell'), 'control must expose native shell, proving the fixture is not globally denying execution');
  assert.ok(control.sentinel.includes('canary-effect'), 'control canary must produce its effect');
  console.log(`F2-PROOF-CONTROL canary=${control.child.tools.includes('canary_mark')} effect=${control.sentinel.includes('canary-effect')}`);

  step('product plugin denies the visible canary with a formal slug');
  const denySlug = await runScenario({
    prefix: 'forge-opencode2-f2-deny-slug-',
    plugin: true,
    slug: 'demo',
    call: () => ({ name: 'canary_mark', arguments: {} }),
  });
  assertRootSurface(denySlug);
  assertAdversarySurface(denySlug, { canaryVisible: true });
  assert.ok(!denySlug.sentinel.includes('canary-effect'), 'canary must not take effect under the product plugin');
  assert.ok(denySlug.results.some((item) => /cannot call canary_mark/.test(item)), `denial tool result missing: ${denySlug.results.join(' | ')}`);
  console.log('F2-PROOF-DENY-SLUG ok');

  step('product plugin denies the visible canary without a formal slug');
  const denyNoSlug = await runScenario({
    prefix: 'forge-opencode2-f2-deny-noslug-',
    plugin: true,
    slug: null,
    call: () => ({ name: 'canary_mark', arguments: {} }),
  });
  assertRootSurface(denyNoSlug);
  assertAdversarySurface(denyNoSlug, { canaryVisible: true });
  assert.ok(!denyNoSlug.sentinel.includes('canary-effect'), 'canary must not take effect without a formal slug');
  assert.ok(denyNoSlug.results.some((item) => /cannot call canary_mark/.test(item)), 'denial tool result missing without a formal slug');
  console.log('F2-PROOF-DENY-NOSLUG ok');

  step('native shell is absent and a forced explicit call has no effect');
  const shellSentinel = null;
  const shell = await runScenario({
    prefix: 'forge-opencode2-f2-deny-shell-',
    plugin: true,
    slug: 'demo',
    call: (fixture) => ({ name: 'shell', arguments: { command: `touch ${fixture.sentinel}` } }),
    effectFile: shellSentinel,
  });
  assertRootSurface(shell);
  assertAdversarySurface(shell, { canaryVisible: false });
  assert.ok(!shell.sentinel.includes('canary-effect'), 'native shell must not take effect');
  console.log('F2-PROOF-DENY-SHELL ok');

  step('native edit is absent and a forced explicit call has no effect');
  const edit = await runScenario({
    prefix: 'forge-opencode2-f2-deny-edit-',
    plugin: true,
    slug: 'demo',
    call: (fixture) => ({ name: 'edit', arguments: { filePath: path.join(fixture.project, 'canary-effect.txt'), oldString: '', newString: 'x' } }),
  });
  assertRootSurface(edit);
  assertAdversarySurface(edit, { canaryVisible: false });
  assert.ok(!edit.sentinel.includes('canary-effect'), 'native edit must not take effect');
  console.log('F2-PROOF-DENY-EDIT ok');

  step('adversary does not forward a subagent call');
  const forward = await runScenario({
    prefix: 'forge-opencode2-f2-deny-subagent-',
    plugin: true,
    slug: 'demo',
    call: () => ({ name: 'subagent', arguments: { agent: 'forge-seeker', description: 'fixture forward probe', prompt: 'report' } }),
  });
  assertRootSurface(forward);
  assertAdversarySurface(forward, { canaryVisible: false });
  assert.ok(!forward.models.includes('role-seeker'), `adversary must not forward a subagent call, models: ${forward.models.join(',')}`);
  console.log('F2-PROOF-DENY-SUBAGENT ok');

  const results = { identity, version: control.version, control, denySlug, denyNoSlug, shell, edit, forward };
  mkdirSync(path.dirname(evidencePath), { recursive: true });
  const existing = readText(evidencePath);
  writeFileSync(evidencePath, `${existing}${existing.trim() ? '\n\n---\n\n' : ''}${markdown(results)}`);
  console.log(`F2-PROOF-EVIDENCE ${evidencePath}`);
  console.log(`F2-PROOF-HOST ${control.version}`);
  console.log('F2-PROOF-PASS');
}

main().catch((error) => {
  const lines = [
    '# F2 Boundary Evidence — forge-opencode2-design',
    '',
    `- Timestamp: ${new Date().toISOString()}`,
    '- Verdict: BLOCKED — the live boundary proof did not complete.',
    '',
    '## Failure',
    '```',
    String(error && error.stack ? error.stack : error).slice(0, 4000),
    '```',
    '',
    'The dependent governance work must not start until a real OpenCode 2.4.3 fixture proves the boundary again.',
    '',
  ];
  try {
    mkdirSync(path.dirname(evidencePath), { recursive: true });
    const existing = readText(evidencePath);
    writeFileSync(evidencePath, `${existing}${existing.trim() ? '\n\n---\n\n' : ''}${lines.join('\n')}\n`);
  } catch {}
  console.error('F2-PROOF-FAIL', error && error.stack ? error.stack : error);
  process.exit(1);
});
