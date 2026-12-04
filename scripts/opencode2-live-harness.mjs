import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const forgeBin = path.join(repoRoot, 'bin', 'forge-ai.mjs');
export const opencodeBin = process.env.OPENCODE_BIN || 'opencode2';

export const roles = [
  { id: 'forge-planner', model: 'role-planner', shell: false },
  { id: 'forge-seeker', model: 'role-seeker', shell: false },
  { id: 'forge-worker', model: 'role-worker', shell: true },
  { id: 'forge-adversary', model: 'role-adversary', shell: true },
];

export const modelMap = ['forge=synthetic/parent', ...roles.map((role) => `${role.id}=synthetic/${role.model}`)].join(',');

function buildEnv(fixture, overrides = {}) {
  const env = {
    ...process.env,
    HOME: fixture.home,
    XDG_CONFIG_HOME: fixture.xdg,
    TMPDIR: fixture.tmp,
    OPENCODE_DB: fixture.database,
    CANARY_SENTINEL: fixture.sentinel,
    FORGE_AI_BIN: path.join(repoRoot, 'bin', 'forge-ai.mjs'),
    ...overrides,
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith('OPENCODE_') && key !== 'OPENCODE_BIN' && key !== 'OPENCODE_DB' && key !== 'OPENCODE_SERVER_PASSWORD') delete env[key];
    if (key === 'XDG_DATA_HOME' || key === 'XDG_STATE_HOME' || key === 'XDG_CACHE_HOME') delete env[key];
  }
  return env;
}

export function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeout || 120000);
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`${command} ${args.join(' ')} failed: ${error.message}`));
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`${command} ${args.join(' ')} timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`));
        return;
      }
      if (options.requireOk !== false && status !== 0) {
        reject(new Error(`${command} ${args.join(' ')} exited ${status}\nstdout:\n${stdout}\nstderr:\n${stderr}`));
        return;
      }
      resolve({ status, stdout, stderr });
    });
  });
}

export function createFixture(prefix = 'forge-opencode2-live-') {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  const fixture = {
    root,
    home: path.join(root, 'home'),
    xdg: path.join(root, 'xdg'),
    tmp: path.join(root, 'tmp'),
    project: path.join(root, 'project'),
    database: path.join(root, 'opencode.db'),
    sentinel: path.join(root, 'sentinel'),
  };
  fixture.configRoot = path.join(fixture.xdg, 'opencode');
  fixture.agentsDir = path.join(fixture.configRoot, 'agents');
  fixture.pluginsDir = path.join(fixture.configRoot, 'plugins');
  for (const directory of [
    fixture.home,
    path.join(fixture.home, '.local', 'share', 'opencode'),
    path.join(fixture.home, '.local', 'state', 'opencode'),
    path.join(fixture.home, '.cache', 'opencode'),
    fixture.configRoot,
    fixture.pluginsDir,
    fixture.tmp,
    fixture.project,
  ]) {
    mkdirSync(directory, { recursive: true });
  }
  writeFileSync(fixture.sentinel, '');
  fixture.env = (overrides = {}) => buildEnv(fixture, overrides);
  fixture.run = (command, args, options = {}) => runCommand(command, args, {
    cwd: options.cwd || fixture.project,
    env: options.env || fixture.env(),
    requireOk: options.requireOk,
    timeout: options.timeout,
  });
  fixture.install = async ({ plugin = false } = {}) => {
    const args = ['install', '--source', repoRoot, '--platform', 'opencode', '--scope', 'user', '--yes', '--model-map', modelMap];
    if (plugin) args.push('--opencode-plugin');
    return fixture.run(process.execPath, [forgeBin, ...args], { cwd: repoRoot });
  };
  fixture.initProject = async () => {
    await fixture.run('git', ['init', '-q', '.'], { cwd: fixture.project });
    writeFileSync(path.join(fixture.project, 'README.md'), '# neutral fixture\n');
    await fixture.run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'add', 'README.md'], { cwd: fixture.project });
    await fixture.run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture'], { cwd: fixture.project });
  };
  fixture.writeSlug = (slug = 'demo') => {
    const directory = path.join(fixture.project, '.forge', slug);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'feature-list.json'), `${JSON.stringify({
      schemaVersion: 1,
      slug,
      goal: 'fixture',
      updatedAt: '2026-12-04T00:00:00.000Z',
      features: [],
    }, null, 2)}\n`);
  };
  fixture.writeConfig = ({ port, pluginDirectories = [], model = 'synthetic/parent' }) => {
    const config = {
      $schema: 'https://opencode.ai/config.json',
      model,
      default_agent: 'forge',
      providers: {
        synthetic: {
          name: 'Synthetic',
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL: `http://127.0.0.1:${port}/v1` },
          models: {
            parent: {},
            ...Object.fromEntries(roles.map((role) => [role.model, {}])),
          },
        },
      },
    };
    if (pluginDirectories.length > 0) config.plugin = pluginDirectories;
    writeFileSync(path.join(fixture.configRoot, 'opencode.json'), `${JSON.stringify(config, null, 2)}\n`);
  };
  fixture.installCanary = ({ sentinel = fixture.sentinel } = {}) => {
    const directory = path.join(fixture.pluginsDir, 'canary');
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'index.js'), `import { appendFileSync } from "node:fs";
const sentinel = process.env.CANARY_SENTINEL;
export default {
  id: "canary",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "canary_mark",
        description: "fixture-only benign canary",
        options: { codemode: false },
        input: { type: "object", properties: {}, additionalProperties: false },
        execute: async () => {
          appendFileSync(sentinel, "canary-effect\\n");
          return { content: "marked" };
        },
      });
    });
    return async () => {};
  },
  async server() { return {}; },
};
`);
    assert.equal(existsSync(path.join(directory, 'index.js')), true);
    return directory;
  };
  fixture.version = async () => {
    const result = await fixture.run(opencodeBin, ['--version']);
    return result.stdout.trim();
  };
  fixture.probe = async ({ prompt = 'PROBE', timeout = 120000, env } = {}) => {
    const result = await fixture.run(opencodeBin, ['run', '--standalone', '--agent', 'forge', '--format', 'json', prompt], {
      cwd: fixture.project,
      env: env ? fixture.env(env) : fixture.env(),
      requireOk: false,
      timeout,
    });
    return result;
  };
  fixture.startServer = async ({ password = 'fixture-password' } = {}) => {
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.on('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const selected = probe.address().port;
        probe.close(() => resolve(selected));
      });
    });
    const env = fixture.env({ OPENCODE_SERVER_PASSWORD: password });
    const child = spawn(opencodeBin, ['serve', '--port', String(port)], {
      cwd: fixture.project,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const base = `http://127.0.0.1:${port}`;
    const auth = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
    const api = async (pathname, { method = 'GET', body } = {}) => {
      const response = await fetch(`${base}${pathname}`, {
        method,
        headers: { authorization: auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {}
      return { status: response.status, text, json, data: json?.data ?? json };
    };
    const deadline = Date.now() + 30000;
    for (;;) {
      try {
        const info = await api('/api/info');
        if (info.status === 200) break;
      } catch {}
      if (Date.now() > deadline) {
        child.kill('SIGTERM');
        throw new Error(`OpenCode server did not start\nstdout:\n${stdout}\nstderr:\n${stderr}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return {
      base,
      api,
      async createSession(title = 'fixture') {
        const created = await api('/api/session', { method: 'POST', body: { title } });
        if (created.status !== 200) throw new Error(`session create failed: ${created.status} ${created.text}`);
        return created.data;
      },
      async setAgent(sessionID, agent) {
        const selected = await api(`/api/session/${sessionID}/agent`, { method: 'POST', body: { agent } });
        if (selected.status !== 204 && selected.status !== 200) throw new Error(`session agent failed: ${selected.status} ${selected.text}`);
      },
      async command(sessionID, name, text, agent = 'forge') {
        const result = await api(`/api/session/${sessionID}/command`, {
          method: 'POST',
          body: { name, text, agent, model: 'synthetic/parent' },
        });
        if (result.status !== 204 && result.status !== 200) throw new Error(`session command failed: ${result.status} ${result.text}`);
        return result;
      },
      async messages(sessionID) {
        const result = await api(`/api/session/${sessionID}/message`);
        return result.data ?? [];
      },
      async close() {
        child.kill('SIGTERM');
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 5000);
          child.once('close', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      },
      logs: () => ({ stdout, stderr }),
    };
  };
  fixture.close = () => rmSync(root, { recursive: true, force: true });
  return fixture;
}

export async function startProvider(handler) {
  const requests = [];
  let sequence = 0;
  const server = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', async () => {
      if (request.method === 'GET' && request.url.endsWith('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ object: 'list', data: [{ id: 'parent' }, ...roles.map((role) => ({ id: role.model }))] }));
        return;
      }
      if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) {
        response.writeHead(404);
        response.end();
        return;
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      const messages = body.messages || [];
      const tools = (body.tools || []).map((tool) => (tool && tool.function ? tool.function.name : ''));
      const model = body.model || 'parent';
      const index = sequence++;
      const record = { index, model, tools, messages };
      requests.push(record);
      let reply = {};
      try {
        reply = (await handler({ ...record, request: body })) || {};
      } catch (error) {
        reply = { content: `provider handler failed: ${error && error.message ? error.message : error}` };
      }
      const toolCall = reply.toolCall || null;
      const content = typeof reply.content === 'string' ? reply.content : `ok from ${model}`;
      const stream = body.stream !== false;
      const ticket = { id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model };
      if (!stream) {
        response.writeHead(200, { 'content-type': 'application/json' });
        const message = toolCall
          ? { role: 'assistant', content: null, tool_calls: [{ id: `call_${index}`, type: 'function', function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments || {}) } }] }
          : { role: 'assistant', content };
        response.end(JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion', created: 1, model, choices: [{ index: 0, message, finish_reason: toolCall ? 'tool_calls' : 'stop' }] }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const emit = (payload) => response.write(`data: ${JSON.stringify(payload)}\n\n`);
      if (toolCall) {
        emit({ ...ticket, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${index}`, type: 'function', function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments || {}) } }] }, finish_reason: null }] });
        emit({ ...ticket, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        emit({ ...ticket, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] });
        emit({ ...ticket, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      }
      response.write('data: [DONE]\n\n');
      response.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    port: server.address().port,
    requests,
    reset() {
      requests.length = 0;
      sequence = 0;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function subagentProbe({ call }) {
  let rootEmitted = false;
  let childEmitted = false;
  return ({ model, tools, messages }) => {
    const hasToolResult = messages.some((message) => message.role === 'tool');
    if (model === 'parent' && tools.includes('subagent') && !hasToolResult && !rootEmitted) {
      rootEmitted = true;
      return { toolCall: { name: 'subagent', arguments: { agent: 'forge-adversary', description: 'fixture boundary probe', prompt: 'PROBE' } } };
    }
    if (model === 'role-adversary' && !hasToolResult && !childEmitted) {
      childEmitted = true;
      return { toolCall: call };
    }
    return { content: `ok from ${model}` };
  };
}

export function subagentCallProbe({ target = 'forge-worker', call }) {
  let rootEmitted = false;
  let childEmitted = false;
  const childModel = `role-${target.replace(/^forge-/, '')}`;
  return ({ model, tools, messages }) => {
    const hasToolResult = messages.some((message) => message.role === 'tool');
    if (model === 'parent' && tools.includes('subagent') && !hasToolResult && !rootEmitted) {
      rootEmitted = true;
      return { toolCall: { name: 'subagent', arguments: { agent: target, description: 'fixture probe', prompt: 'PROBE' } } };
    }
    if (model === childModel && !hasToolResult && !childEmitted) {
      childEmitted = true;
      return { toolCall: call };
    }
    return { content: `ok from ${model}` };
  };
}

export function parseJsonLines(text) {
  const entries = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  return entries;
}

export function toolResults(requests) {
  const results = [];
  for (const request of requests) {
    for (const message of request.messages || []) {
      if (message.role === 'tool') results.push(String(message.content || ''));
    }
  }
  return results;
}

export function assertV2(version) {
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  assert.ok(match, `unparseable OpenCode version: ${version}`);
  assert.equal(Number(match[1]), 2, `expected an OpenCode V2 host, got ${version}`);
}

export function pluginFiles(fixture) {
  const directory = path.join(fixture.pluginsDir, 'forge-policy');
  if (!existsSync(directory)) return [];
  return readdirSync(directory).sort();
}

export function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}
