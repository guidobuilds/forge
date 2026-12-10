import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildOpenCodePluginOutputs, OPENCODE_PLUGIN_NAME, resolveOpenCodePluginDirectory } from '../src/opencode-plugin.js';
import { buildWritePlan } from '../src/processor.js';
import { allowedInstallRoots } from '../src/paths.js';
import { buildManifest, classifyPruneEntries, resolveManifestLocation, saveManifest, staleEntries } from '../src/manifest.js';
import { writeOutputs } from '../src/writer.js';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'forge-plugin-source-'));
  const home = await mkdtemp(path.join(tmpdir(), 'forge-plugin-home-'));
  const artifact = path.join(root, 'artifacts', 'test-agent');
  await mkdir(artifact, { recursive: true });
  await writeFile(path.join(artifact, 'test-agent.md'), '---\nname: test-agent\ndescription: Test agent\nkind: agent\nopencode:\n  mode: subagent\n---\n\nBody\n', 'utf8');
  await mkdir(path.join(home, '.config', 'opencode'), { recursive: true });
  return { root, home };
}

test('opencode plugin outputs land in the current config plugin directory', async () => {
  const { root, home } = await fixture();
  try {
    const plugin = await buildOpenCodePluginOutputs('user', root, home);
    const directory = await resolveOpenCodePluginDirectory('user', root, home);
    assert.equal(plugin.diagnostics.length, 0);
    assert.equal(plugin.files.length, 4);
    assert.ok(plugin.files.every((file) => file.kind === 'plugin' && file.name === OPENCODE_PLUGIN_NAME));
    assert.ok(plugin.files.every((file) => file.path.startsWith(directory)));
    const index = plugin.files.find((file) => file.path.endsWith('index.js'));
    assert.ok(index);
    assert.match(index.content, /forge_status/);
    const tui = plugin.files.find((file) => file.path.endsWith('tui.js'));
    assert.ok(tui);
    assert.match(tui.content, /forge-models/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('install plan includes the plugin only when requested', async () => {
  const { root, home } = await fixture();
  try {
    const without = await buildWritePlan({ source: root, platform: 'opencode', scope: 'user', home, cwd: root });
    const withPlugin = await buildWritePlan({ source: root, platform: 'opencode', scope: 'user', home, cwd: root, opencodePlugin: true });
    assert.equal(without.files.filter((file) => file.kind === 'plugin').length, 0);
    assert.equal(withPlugin.files.filter((file) => file.kind === 'plugin').length, 4);
    assert.ok(withPlugin.files.some((file) => file.path.endsWith(`plugins/${OPENCODE_PLUGIN_NAME}/index.js`)));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('project scope uses the project plugin directory', async () => {
  const { root, home } = await fixture();
  try {
    const directory = await resolveOpenCodePluginDirectory('project', root, home);
    assert.equal(directory, path.join(root, '.opencode', 'plugins', OPENCODE_PLUGIN_NAME));
    const plugin = await buildOpenCodePluginOutputs('project', root, home);
    assert.ok(plugin.files.every((file) => file.path.startsWith(directory)));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('allowed install roots cover the plugin directory for prune and uninstall', async () => {
  const { root, home } = await fixture();
  try {
    const userRoots = allowedInstallRoots('user', home, root);
    const projectRoots = allowedInstallRoots('project', home, root);
    assert.ok(userRoots.includes(path.join(realpathSync(home), '.config', 'opencode', 'plugins', OPENCODE_PLUGIN_NAME)));
    assert.ok(projectRoots.includes(path.join(realpathSync(root), '.opencode', 'plugins', OPENCODE_PLUGIN_NAME)));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('runtime entrypoint wires the adversary execution boundary', async () => {
  const index = await readFile(new URL('../../assets/opencode-plugin/index.js', import.meta.url), 'utf8');
  assert.match(index, /toolAllowedForAgent/);
  assert.match(index, /visibleToolsForAgent/);
  assert.match(index, /execute\.before/);
  assert.match(index, /session\.hook\("context"/);
});

test('dropping the plugin makes its files stale and prunable', async () => {
  const { root, home } = await fixture();
  try {
    const withPlugin = await buildWritePlan({ source: root, platform: 'opencode', scope: 'user', home, cwd: root, opencodePlugin: true });
    await writeOutputs(withPlugin.files);
    const location = await resolveManifestLocation('user', root, home);
    const manifest = await buildManifest(location, withPlugin.files, 'test');
    await saveManifest(location.manifestPath, manifest);
    const without = await buildWritePlan({ source: root, platform: 'opencode', scope: 'user', home, cwd: root });
    const stale = staleEntries(manifest, without.files);
    const classified = await classifyPruneEntries(stale, allowedInstallRoots('user', home, root));
    assert.equal(classified.deletable.length, 4);
    assert.ok(classified.deletable.every((entry) => entry.kind === 'plugin'));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('runtime entrypoint wires mediated governance without executing check argv', async () => {
  const index = await readFile(new URL('../../assets/opencode-plugin/index.js', import.meta.url), 'utf8');
  for (const token of ['PLANNER_DRAFT_TOOL', 'ADVERSARY_RECORD_TOOL', 'resolveTrustedForgeAi', 'validatePassingClosure', 'forge:approve']) {
    assert.match(index, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  const policy = await readFile(new URL('../../assets/opencode-plugin/policy.js', import.meta.url), 'utf8');
  assert.match(policy, /forge_planner_draft/);
  assert.match(policy, /forge_adversary_record/);
  assert.match(index, /"evidence",\s*"check"/);
  assert.ok(!/"evidence",\s*"run"/.test(index), 'the plugin must never run a check command');
  assert.ok(!/getMode|setMode|normalizeMode/.test(index), 'the runtime must not store or read a policy mode');
  assert.ok(!/forge\/mode/.test(index), 'the runtime must not persist a mode key');
});

async function loadTui(): Promise<any> {
  return import(new URL('../../assets/opencode-plugin/tui.js', import.meta.url).href);
}

test('tui entrypoint registers the /forge-models command', async () => {
  const tui = await loadTui();
  assert.equal(tui.default.id, 'forge-models');
  const layers: Array<() => any> = [];
  tui.setup({
    keymap: { layer: (factory: () => any) => layers.push(factory) },
    ui: { dialog: { select: async () => undefined } }
  });
  assert.equal(layers.length, 1);
  const layer = layers[0]();
  assert.equal(layer.commands[0].id, 'forge.models');
  assert.equal(layer.commands[0].slash.name, 'forge-models');
  assert.equal(layer.commands[0].group, 'Forge');
});

test('tui setAgentModel inserts after mode and replaces in place', async () => {
  const { setAgentModel } = await loadTui();
  const base = '---\ndescription: Test\nmode: subagent\npermissions:\n  - action: read\n---\n\nBody\n';
  assert.match(setAgentModel(base, 'anthropic/claude-sonnet-4-5'), /mode: subagent\nmodel: anthropic\/claude-sonnet-4-5\npermissions:/);
  const withModel = '---\ndescription: Test\nmodel: old/model\nmode: subagent\n---\n\nBody\n';
  const replaced = setAgentModel(withModel, 'new/model');
  assert.match(replaced, /model: new\/model/);
  assert.doesNotMatch(replaced, /old\/model/);
  const crlf = '---\r\ndescription: Test\r\nmode: subagent\r\n---\r\n\r\nBody\r\n';
  assert.match(setAgentModel(crlf, 'p/m'), /mode: subagent\r\nmodel: p\/m\r\n/);
});

test('tui lists project agents first and skips disabled ones', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'forge-tui-home-'));
  const project = await mkdtemp(path.join(tmpdir(), 'forge-tui-project-'));
  try {
    const projectAgents = path.join(project, '.opencode', 'agents');
    const userAgents = path.join(home, '.config', 'opencode', 'agents');
    await mkdir(projectAgents, { recursive: true });
    await mkdir(userAgents, { recursive: true });
    await writeFile(path.join(projectAgents, 'forge-seeker.md'), '---\ndescription: Project seeker\nmode: subagent\nmodel: project/model\n---\nBody\n');
    await writeFile(path.join(userAgents, 'forge-seeker.md'), '---\ndescription: User seeker\nmode: subagent\nmodel: user/model\n---\nBody\n');
    await writeFile(path.join(userAgents, 'forge.md'), '---\ndescription: Orchestrator\nmode: primary\n---\nBody\n');
    await writeFile(path.join(userAgents, 'forge-worker.md'), '---\ndescription: Worker\nmode: subagent\n---\nBody\n');
    await writeFile(path.join(userAgents, 'forge-worker-leaf.md'), '---\ndescription: Leaf\nmode: subagent\n---\nBody\n');
    const { listInstalledAgents, SUBAGENT_IDS } = await loadTui();
    const agents = listInstalledAgents(project, home);
    assert.deepEqual(agents.map((agent: any) => agent.id), ['forge', 'forge-worker', 'forge-seeker']);
    const subagents = listInstalledAgents(project, home, SUBAGENT_IDS);
    assert.deepEqual(subagents.map((agent: any) => agent.id), ['forge-worker', 'forge-seeker']);
    assert.equal(subagents.find((agent: any) => agent.id === 'forge-seeker').scope, 'project');
    assert.equal(subagents.find((agent: any) => agent.id === 'forge-seeker').model, 'project/model');
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test('tui applyAgentModel updates the agent, preference, and manifest checksum', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'forge-tui-home-'));
  const project = await mkdtemp(path.join(tmpdir(), 'forge-tui-project-'));
  try {
    const agentsDir = path.join(project, '.opencode', 'agents');
    await mkdir(agentsDir, { recursive: true });
    const agentFile = path.join(agentsDir, 'forge-worker.md');
    await writeFile(agentFile, '---\ndescription: Worker\nmode: subagent\n---\n\nBody\n');
    const projectState = path.join(home, '.forge', 'state', 'projects', 'testhash');
    await mkdir(projectState, { recursive: true });
    const manifestPath = path.join(projectState, 'manifest.json');
    await writeFile(manifestPath, `${JSON.stringify({
      schemaVersion: 2,
      scope: 'project',
      forgeVersion: 'test',
      updatedAt: new Date(0).toISOString(),
      entries: [{ platform: 'opencode', kind: 'agent', name: 'forge-worker', path: agentFile, sourcePath: 'artifacts/forge-worker/forge-worker.md', checksum: 'a'.repeat(64), forgeVersion: 'test' }]
    }, null, 2)}\n`);
    const tui = await loadTui();
    const worker = tui.listInstalledAgents(project, home).find((agent: any) => agent.id === 'forge-worker');
    tui.applyAgentModel({ agent: worker, model: 'anthropic/claude-sonnet-4-5', home });
    const content = await readFile(agentFile, 'utf8');
    assert.match(content, /model: anthropic\/claude-sonnet-4-5/);
    const prefs = JSON.parse(await readFile(path.join(projectState, 'model-preferences.json'), 'utf8'));
    assert.equal(prefs.opencode['forge-worker'], 'anthropic/claude-sonnet-4-5');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.equal(manifest.entries[0].checksum, createHash('sha256').update(content).digest('hex'));
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test('tui Escape in the model step returns to the subagent list', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'forge-tui-home-'));
  const project = await mkdtemp(path.join(tmpdir(), 'forge-tui-project-'));
  const previousHome = process.env.HOME;
  try {
    const agentsDir = path.join(home, '.config', 'opencode', 'agents');
    await mkdir(agentsDir, { recursive: true });
    await writeFile(path.join(agentsDir, 'forge-worker.md'), '---\ndescription: Worker\nmode: subagent\n---\nBody\n');
    await writeFile(path.join(agentsDir, 'forge-seeker.md'), '---\ndescription: Seeker\nmode: subagent\n---\nBody\n');
    process.env.HOME = home;
    const { runModelPicker, DONE_VALUE, BACK_VALUE } = await loadTui();
    const titles: string[] = [];
    const replies: Array<string | undefined> = ['forge-worker', undefined, DONE_VALUE];
    const context = {
      location: { directory: project },
      ui: {
        toast: { show: () => {} },
        dialog: {
          select: async (input: any) => {
            titles.push(input.title);
            if (input.title.startsWith('Model for')) {
              assert.ok(input.options.some((option: any) => option.value === BACK_VALUE), 'model step offers an explicit back option');
            }
            return replies.shift();
          },
          prompt: async () => { throw new Error('prompt should not be called'); }
        }
      },
      data: {
        location: {
          model: { sync: async () => {}, list: () => [{ id: 'm1', modelID: 'm1', providerID: 'p', name: 'M1' }] },
          provider: { sync: async () => {}, list: () => [{ id: 'p', name: 'P' }] }
        }
      }
    };
    await runModelPicker(context);
    assert.deepEqual(titles, ['Forge subagent', 'Model for forge-worker', 'Forge subagent']);
    assert.match(await readFile(path.join(agentsDir, 'forge-worker.md'), 'utf8'), /^(?![\s\S]*model:)/);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test('tui model and effort are separate steps', async () => {
  const { normalizeModels, modelOptions, effortOptions, splitModel, joinModel, CUSTOM_VALUE } = await loadTui();
  const models = normalizeModels(
    [{ id: 'm1', modelID: 'm1', providerID: 'p', name: 'Model One', variants: [{ id: 'high' }, { id: 'low' }] }],
    [{ id: 'p', name: 'Provider P' }]
  );
  assert.deepEqual(models, [{ value: 'p/m1', providerID: 'p', providerName: 'Provider P', name: 'Model One', variants: ['high', 'low'] }]);
  const options = modelOptions(models, 'p/old');
  assert.equal(options[0].value, 'p/old');
  assert.ok(options.some((option: any) => option.value === 'p/m1'));
  assert.ok(options.every((option: any) => !String(option.value).includes('#high')));
  assert.ok(options.some((option: any) => option.category === 'Provider P'));
  assert.equal(options.at(-1)?.value, CUSTOM_VALUE);
  assert.deepEqual(effortOptions(['high', 'low']).map((option: any) => option.value), ['', 'high', 'low']);
  assert.deepEqual(splitModel('p/m#high'), { base: 'p/m', variant: 'high' });
  assert.deepEqual(splitModel('p/m'), { base: 'p/m', variant: undefined });
  assert.equal(joinModel('p/m', 'high'), 'p/m#high');
  assert.equal(joinModel('p/m', undefined), 'p/m');
});
