import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forgeBin = path.join(repoRoot, 'bin', 'forge-ai.mjs');
const opencodeBin = process.env.OPENCODE_BIN || 'opencode2';
const plannedVersion = '2.4.2';
const withPlugin = process.env.OPENCODE2_PLUGIN === '1';
const expectedAgents = ['forge', 'forge-planner', 'forge-seeker', 'forge-worker', 'forge-adversary'];
const roles = [
  { id: 'forge-planner', model: 'role-planner', shell: false, readonly: true },
  { id: 'forge-seeker', model: 'role-seeker', shell: false, readonly: true },
  { id: 'forge-worker', model: 'role-worker', shell: true, readonly: false },
  { id: 'forge-adversary', model: 'role-adversary', shell: true, readonly: false }
];
const modelMap = ['forge=synthetic/parent', ...roles.map((role) => `${role.id}=synthetic/${role.model}`)].join(',');

const root = mkdtempSync(path.join(os.tmpdir(), 'forge-opencode2-f1-'));
const home = path.join(root, 'home');
const xdg = path.join(root, 'xdg');
const tmp = path.join(root, 'tmp');
const project = path.join(root, 'project');
for (const dir of [home, path.join(home, '.local', 'share', 'opencode'), path.join(home, '.local', 'state', 'opencode'), path.join(home, '.cache', 'opencode'), path.join(xdg, 'opencode'), tmp, project]) {
  mkdirSync(dir, { recursive: true });
}

function baseEnv(overrides = {}) {
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: xdg, TMPDIR: tmp, ...overrides };
  for (const key of Object.keys(env)) {
    if (key.startsWith('OPENCODE_') && key !== 'OPENCODE_BIN') delete env[key];
    if (key === 'XDG_DATA_HOME' || key === 'XDG_STATE_HOME' || key === 'XDG_CACHE_HOME') delete env[key];
  }
  return env;
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || project,
      env: options.env || baseEnv(),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeout || 90000);
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`${command} ${args.join(' ')} failed: ${error.message}`));
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${command} ${args.join(' ')} timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      if (options.requireOk !== false && status !== 0) return reject(new Error(`${command} ${args.join(' ')} exited ${status}\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      resolve({ status, stdout, stderr });
    });
  });
}

function step(message) {
  console.log(`F1-STEP ${message}`);
}

function wildcard(pattern, value) {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(value);
}

function permissionEffect(agent, action, resource) {
  let effect;
  for (const rule of agent.permissions || []) {
    if (wildcard(String(rule.action), action) && wildcard(String(rule.resource), resource)) effect = rule.effect;
  }
  return effect;
}

async function parseAgents() {
  const result = await run(opencodeBin, ['debug', 'agents', '--standalone']);
  return JSON.parse(result.stdout);
}

function agentById(agents, id) {
  return agents.find((agent) => agent.id === id);
}

function toolNames(requests) {
  return requests.map((request) => request.tools.join(','));
}

async function main() {
  const version = (await run(opencodeBin, ['--version'])).stdout.trim();
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  assert.ok(match, `unparseable OpenCode version: ${version}`);
  assert.ok(Number(match[1]) === 2, `expected an OpenCode V2 host, got ${version}`);
  console.log(`F1-OPENCODE-VERSION ${version}`);
  if (version !== `opencode v${plannedVersion}` && version !== plannedVersion) {
    console.log(`F1-WARN host is ${version}; the approved plan named ${plannedVersion}`);
  }

  step('install Forge for OpenCode user scope with per-role models');
  const installArgs = [forgeBin, 'install', '--source', repoRoot, '--platform', 'opencode', '--scope', 'user', '--yes', '--model-map', modelMap];
  if (withPlugin) installArgs.push('--opencode-plugin');
  const install = await run(process.execPath, installArgs);
  const expectedOutputs = withPlugin ? 12 : 9;
  assert.ok(new RegExp(`install: 10 source\\(s\\), ${expectedOutputs} output\\(s\\)`).test(install.stdout), `unexpected install count\n${install.stdout}`);
  const pluginIndex = path.join(xdg, 'opencode', 'plugins', 'forge-policy', 'index.js');
  if (withPlugin) assert.ok(existsSync(pluginIndex), 'OPENCODE2_PLUGIN=1 must install the Forge plugin');
  else assert.ok(!existsSync(pluginIndex), 'the default f1 contract must not install the Forge plugin');

  const agentsDir = path.join(xdg, 'opencode', 'agents');
  const skillsDir = path.join(xdg, 'opencode', 'skills');
  const agentFiles = readdirSync(agentsDir).filter((name) => name.endsWith('.md')).sort();
  const expectedFiles = expectedAgents.map((id) => `${id}.md`).sort();
  assert.deepEqual(agentFiles, expectedFiles, `installed OpenCode agents must be exactly ${expectedFiles.join(', ')}`);
  assert.ok(!existsSync(path.join(agentsDir, 'forge-worker-leaf.md')), 'OpenCode must not install a forge-worker-leaf agent');
  const skillDirs = readdirSync(skillsDir).sort();
  assert.deepEqual(skillDirs, ['forge-change-report', 'forge-diagramming', 'forge-grill', 'using-forge'], 'installed OpenCode skills drifted');
  assert.ok(!existsSync(path.join(repoRoot, 'tests', 'fixtures', 'opencode', 'forge-worker-leaf.golden')), 'the OpenCode leaf golden must be removed');

  step('verify the XDG config root is the single supported root');
  const configPath = (await run(opencodeBin, ['debug', 'paths', 'config'])).stdout.trim();
  assert.equal(configPath, path.join(xdg, 'opencode'), `OpenCode config root must be ${path.join(xdg, 'opencode')}`);
  const fallbackHome = path.join(root, 'fallback-home');
  for (const dir of [path.join(fallbackHome, '.local', 'share', 'opencode'), path.join(fallbackHome, '.local', 'state', 'opencode'), path.join(fallbackHome, '.cache', 'opencode')]) mkdirSync(dir, { recursive: true });
  const fallbackEnv = baseEnv({ HOME: fallbackHome });
  delete fallbackEnv.XDG_CONFIG_HOME;
  const fallbackConfig = (await run(opencodeBin, ['debug', 'paths', 'config'], { env: fallbackEnv })).stdout.trim();
  assert.equal(fallbackConfig, path.join(fallbackHome, '.config', 'opencode'), 'OpenCode must fall back to ~/.config/opencode when XDG_CONFIG_HOME is unset');
  const dryRun = await run(process.execPath, [forgeBin, 'install', '--source', repoRoot, '--platform', 'opencode', '--scope', 'user', '--dry-run'], { env: fallbackEnv });
  assert.ok(dryRun.stdout.includes(path.join(fallbackHome, '.config', 'opencode', 'agents', 'forge.md')), `fallback dry-run must target ~/.config/opencode\n${dryRun.stdout}`);
  assert.ok(!dryRun.stdout.includes(path.join(fallbackHome, '.opencode', 'agents', 'forge.md')), 'fallback dry-run must not target ~/.opencode');

  step('verify root composition is self-contained');
  const rootBody = readFileSync(path.join(agentsDir, 'forge.md'), 'utf8');
  for (const forbidden of ['Load and follow the `using-forge` skill', 'forge_status', 'forge_task_state', 'forge_feature_state', 'forge-worker-leaf']) {
    assert.ok(!rootBody.includes(forbidden), `OpenCode root must not invoke or reference ${forbidden}`);
  }
  assert.ok(rootBody.includes('not granted a skill-loading tool'), 'OpenCode root must state that no skill tool is available');

  step('verify debug agents roster, modes, models, and target-scoped permissions');
  let agents = await parseAgents();
  const forgeAgents = agents.filter((agent) => expectedAgents.includes(agent.id));
  assert.deepEqual(forgeAgents.map((agent) => agent.id).sort(), [...expectedAgents].sort(), 'debug agents must expose exactly the five Forge agents');
  assert.equal(agentById(agents, 'forge-worker-leaf'), undefined, 'debug agents must not expose a leaf agent');
  assert.equal(agentById(agents, 'forge').mode, 'primary');
  for (const role of roles) {
    assert.equal(agentById(agents, role.id).mode, 'subagent', `${role.id} must be a subagent`);
    const model = agentById(agents, role.id).model;
    assert.ok(model && model.providerID === 'synthetic' && model.id === role.model, `${role.id} must resolve its own model, got ${JSON.stringify(model)}`);
  }
  const rootModel = agentById(agents, 'forge').model;
  assert.ok(rootModel && rootModel.providerID === 'synthetic' && rootModel.id === 'parent', 'root must resolve the parent model');
  const distinctModels = new Set(forgeAgents.map((agent) => JSON.stringify(agent.model)));
  assert.equal(distinctModels.size, 5, 'each Forge agent must resolve a distinct model');

  const rootAgent = agentById(agents, 'forge');
  assert.equal(permissionEffect(rootAgent, 'subagent', 'forge-planner'), 'allow');
  assert.equal(permissionEffect(rootAgent, 'subagent', 'forge-seeker'), 'allow');
  assert.equal(permissionEffect(rootAgent, 'subagent', 'forge-worker'), 'allow');
  assert.equal(permissionEffect(rootAgent, 'subagent', 'forge-adversary'), 'allow');
  assert.equal(permissionEffect(rootAgent, 'subagent', 'general'), 'deny');
  assert.equal(permissionEffect(rootAgent, 'question', '*'), 'allow');
  assert.equal(permissionEffect(rootAgent, 'skill', 'using-forge'), 'deny');
  assert.equal(permissionEffect(rootAgent, 'shell', 'ls'), 'deny');
  assert.equal(permissionEffect(rootAgent, 'read', 'README.md'), 'deny');
  for (const role of roles) {
    const agent = agentById(agents, role.id);
    assert.equal(permissionEffect(agent, 'subagent', 'forge-worker'), 'deny', `${role.id} must not spawn subagents`);
    assert.equal(permissionEffect(agent, 'read', 'README.md'), 'allow', `${role.id} must be able to read`);
    if (role.readonly) {
      assert.equal(permissionEffect(agent, 'edit', 'README.md'), 'deny', `${role.id} must not edit`);
      assert.equal(permissionEffect(agent, 'shell', 'ls'), 'deny', `${role.id} must not run shell`);
      assert.equal(permissionEffect(agent, 'skill', 'using-forge'), 'deny', `${role.id} must not load skills`);
    } else {
      assert.equal(permissionEffect(agent, 'edit', 'README.md'), 'allow', `${role.id} must edit`);
      assert.equal(permissionEffect(agent, 'shell', 'ls'), 'allow', `${role.id} must run shell`);
    }
  }

  const requests = [];
  let toolEmitted = false;
  let server = null;
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      if (req.method === 'GET' && req.url.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'parent' }, ...roles.map((role) => ({ id: role.model }))] }));
        return;
      }
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
        res.writeHead(404);
        res.end();
        return;
      }
      let body;
      try { body = JSON.parse(raw); } catch { body = {}; }
      const messages = body.messages || [];
      const tools = (body.tools || []).map((tool) => tool && tool.function ? tool.function.name : '');
      const model = body.model || 'parent';
      const userText = messages.filter((message) => message.role === 'user').map((message) => message.content).join('\n');
      const targetMatch = /PROBE_TARGET=([a-z0-9-]+)/.exec(userText);
      requests.push({ model, tools, messages: messages.length });
      const hasToolResult = messages.some((message) => message.role === 'tool');
      const wantsTool = Boolean(targetMatch) && model === 'parent' && tools.includes('subagent') && !hasToolResult && !toolEmitted;
      if (wantsTool) toolEmitted = true;
      const stream = body.stream !== false;
      const ticket = { id: 'x', object: 'chat.completion.chunk', created: 1, model };
      if (!stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        const message = wantsTool
          ? { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'subagent', arguments: JSON.stringify({ agent: targetMatch[1], description: 'probe run', prompt: 'report ok' }) } }] }
          : { role: 'assistant', content: `ok from ${model}` };
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model, choices: [{ index: 0, message, finish_reason: wantsTool ? 'tool_calls' : 'stop' }] }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const emit = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
      if (wantsTool) {
        emit({ ...ticket, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'subagent', arguments: JSON.stringify({ agent: targetMatch[1], description: 'probe run', prompt: 'report ok' }) } }] }, finish_reason: null }] });
        emit({ ...ticket, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        emit({ ...ticket, choices: [{ index: 0, delta: { role: 'assistant', content: `ok from ${model}` }, finish_reason: null }] });
        emit({ ...ticket, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  writeFileSync(path.join(xdg, 'opencode', 'opencode.json'), `${JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    model: 'synthetic/parent',
    default_agent: 'forge',
    ...(withPlugin ? { plugin: [path.join(xdg, 'opencode', 'plugins', 'forge-policy')] } : {}),
    providers: {
      synthetic: {
        name: 'Synthetic',
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: `http://127.0.0.1:${port}/v1` },
        models: { parent: {}, ...Object.fromEntries(roles.map((role) => [role.model, {}])) }
      }
    }
  }, null, 2)}\n`);

  const runProbe = async (target) => {
    requests.length = 0;
    toolEmitted = false;
    const result = await run(opencodeBin, ['run', '--standalone', '--agent', 'forge', '--format', 'json', `PROBE_TARGET=${target}`], { requireOk: false, timeout: 90000 });
    return { result, recorded: requests.map((request) => ({ ...request, tools: [...request.tools] })) };
  };

  step('verify root exposes only question and subagent in the live tool catalog');
  const rootProbe = await runProbe('forge-planner');
  const rootRequest = rootProbe.recorded.find((request) => request.model === 'parent' && request.tools.length > 0);
  assert.ok(rootRequest, 'root model request with tools was not observed');
  assert.deepEqual([...rootRequest.tools].sort(), ['question', 'subagent'], `root tool catalog must be exactly question and subagent, got ${rootRequest.tools.join(',')}`);
  assert.ok(!rootRequest.tools.includes('skill'), 'root must not expose skill');

  step('verify each allowed role receives its own model request and tool boundary');
  for (const role of roles) {
    const probe = await runProbe(role.id);
    const child = probe.recorded.find((request) => request.model === role.model);
    assert.ok(child, `no provider request observed for ${role.id} model ${role.model}; saw ${toolNames(probe.recorded).join(' | ')}`);
    assert.ok(!child.tools.includes('subagent'), `${role.id} must not expose the subagent tool`);
    const expectShell = role.shell && !(withPlugin && role.id === 'forge-adversary');
    if (expectShell) assert.ok(child.tools.includes('shell'), `${role.id} must expose shell`);
    else assert.ok(!child.tools.includes('shell'), `${role.id} must not expose shell`);
  }

  step('verify an unlisted visible target is blocked with no child side effect');
  const denied = await runProbe('general');
  const broadParent = denied.recorded.find((request) => request.model === 'parent' && (request.tools.includes('edit') || request.tools.includes('shell')));
  assert.equal(broadParent, undefined, `a general subagent request must not be served: ${toolNames(denied.recorded).join(' | ')}`);
  const deniedLines = denied.result.stdout.split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return {}; } });
  const deniedTool = deniedLines.find((entry) => (entry.type === 'tool_use' || entry.type === 'tool') && entry.part && entry.part.tool === 'subagent');
  assert.ok(deniedTool, 'expected a subagent tool part for the denied target');
  const deniedText = JSON.stringify(deniedTool);
  assert.ok(/denied|not allowed|permission|error|not found|unknown/i.test(deniedText), `denied subagent call must report a block\n${deniedText}`);

  step('verify update and prune remove a previously installed leaf and preserve foreign assets');
  const tempSource = path.join(root, 'stale-source');
  const leafDir = path.join(tempSource, 'artifacts', 'forge-worker-leaf');
  mkdirSync(leafDir, { recursive: true });
  const repoLeaf = readFileSync(path.join(repoRoot, 'artifacts', 'forge-worker-leaf', 'forge-worker-leaf.md'), 'utf8');
  const staleLeaf = repoLeaf.replace(/\nopencode:\n  mode: subagent\n  disabled: true\n/, '\n');
  assert.ok(!staleLeaf.includes('disabled: true'), 'stale leaf source fixture must not be disabled');
  writeFileSync(path.join(leafDir, 'forge-worker-leaf.md'), staleLeaf);
  const staleInstall = await run(process.execPath, [forgeBin, 'install', '--source', tempSource, '--platform', 'opencode', '--scope', 'user', '--yes']);
  const staleOutputs = withPlugin ? 4 : 1;
  assert.ok(new RegExp(`install: 1 source\\(s\\), ${staleOutputs} output\\(s\\)`).test(staleInstall.stdout), `unexpected stale install count\n${staleInstall.stdout}`);
  assert.ok(existsSync(path.join(agentsDir, 'forge-worker-leaf.md')), 'stale install must create the leaf agent');
  const foreign = path.join(agentsDir, 'foreign.md');
  writeFileSync(foreign, '---\ndescription: foreign\nmode: subagent\n---\n\nforeign\n');
  await run(process.execPath, [forgeBin, 'update', '--source', repoRoot, '--platform', 'opencode', '--scope', 'user', '--yes']);
  assert.ok(!existsSync(path.join(agentsDir, 'forge-worker-leaf.md')), 'update --prune must delete the stale leaf agent');
  assert.ok(existsSync(foreign), 'update --prune must not delete a foreign asset');
  assert.ok(existsSync(path.join(agentsDir, 'forge-worker.md')), 'update must keep the real worker agent');
  const afterUpdate = readdirSync(agentsDir).filter((name) => name.endsWith('.md')).sort();
  assert.deepEqual(afterUpdate, [...expectedFiles, 'foreign.md'].sort(), `unexpected agent files after update: ${afterUpdate.join(', ')}`);
  const secondUpdate = await run(process.execPath, [forgeBin, 'update', '--source', repoRoot, '--platform', 'opencode', '--scope', 'user', '--yes']);
  assert.ok(!/Deleted \d+ stale file/.test(secondUpdate.stdout), 'a second update must not delete additional files');
  agents = await parseAgents();
  assert.deepEqual(agents.filter((agent) => expectedAgents.includes(agent.id)).map((agent) => agent.id).sort(), [...expectedAgents].sort(), 'roster must stay exactly five after update');

  step('verify non-OpenCode composed goldens are byte-identical to the f0 checkpoint');
  const checkpointTag = 'f0-checkpoint-2026-12-03';
  const tagCheck = await run('git', ['rev-parse', '--verify', checkpointTag], { cwd: repoRoot, requireOk: false });
  assert.equal(tagCheck.status, 0, `missing checkpoint tag ${checkpointTag}`);
  const diff = await run('git', ['diff', '--name-only', checkpointTag, '--', 'tests/fixtures/claude', 'tests/fixtures/codex', 'tests/fixtures/grok'], { cwd: repoRoot, requireOk: false });
  assert.equal(diff.stdout.trim(), '', `non-OpenCode goldens changed vs ${checkpointTag}:\n${diff.stdout}`);
  const leafGolden = await run('git', ['show', `${checkpointTag}:tests/fixtures/opencode/forge-worker-leaf.golden`], { cwd: repoRoot, requireOk: false });
  assert.equal(leafGolden.status, 0, 'the checkpoint must contain the leaf golden, so its removal is a real change');

  server.close();
  console.log('F1-VERIFY-PASS');
}

main().then(() => {
  rmSync(root, { recursive: true, force: true });
}).catch((error) => {
  console.error('F1-VERIFY-FAIL', error && error.stack ? error.stack : error);
  console.error(`F1-SCRATCH ${root}`);
  process.exit(1);
});
