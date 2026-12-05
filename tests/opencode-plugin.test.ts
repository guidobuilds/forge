import assert from 'node:assert/strict';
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
    assert.equal(plugin.files.length, 3);
    assert.ok(plugin.files.every((file) => file.kind === 'plugin' && file.name === OPENCODE_PLUGIN_NAME));
    assert.ok(plugin.files.every((file) => file.path.startsWith(directory)));
    const index = plugin.files.find((file) => file.path.endsWith('index.js'));
    assert.ok(index);
    assert.match(index.content, /forge_status/);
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
    assert.equal(withPlugin.files.filter((file) => file.kind === 'plugin').length, 3);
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
    assert.equal(classified.deletable.length, 3);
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
