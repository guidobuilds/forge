import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runPolicyCli } from '../src/policy-cli.js';

async function fixture(state = 'passing', withVerification = true) {
  const root = await mkdtemp(path.join(tmpdir(), 'forge-policy-cli-'));
  const slug = path.join(root, '.forge', 'demo');
  await mkdir(slug, { recursive: true });
  const plan = {
    schemaVersion: 1,
    slug: 'demo',
    goal: 'check',
    features: [
      {
        id: 'f1',
        behavior: 'works',
        verification: 'true',
        state,
        evidence: state === 'passing' ? 'verification.md#f1' : null,
        archiveWhen: 'done',
        dependencies: [],
        tasks: [],
      },
    ],
  };
  await writeFile(path.join(slug, 'feature-list.json'), JSON.stringify(plan), 'utf8');
  if (withVerification) await writeFile(path.join(slug, 'verification.md'), '# Verification\n\n## f1: works\n- Verdict: pass\n', 'utf8');
  return root;
}

async function quiet(run: () => Promise<number>): Promise<number> {
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.log = log;
    console.error = error;
  }
}

test('policy check accepts a complete passing ledger', async () => {
  const root = await fixture();
  try {
    assert.equal(await quiet(() => runPolicyCli(['--cwd', root, '--json'])), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('policy check rejects a non-passing feature', async () => {
  const root = await fixture('active');
  try {
    assert.equal(await quiet(() => runPolicyCli(['--cwd', root])), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('policy check rejects a missing verification record', async () => {
  const root = await fixture('passing', false);
  try {
    assert.equal(await quiet(() => runPolicyCli(['--cwd', root])), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('policy check rejects a workspace without a plan', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'forge-policy-empty-'));
  try {
    assert.equal(await quiet(() => runPolicyCli(['--cwd', root])), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
