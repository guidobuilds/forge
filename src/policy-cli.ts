import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

type Feature = {
  id?: unknown;
  behavior?: unknown;
  verification?: unknown;
  state?: unknown;
  evidence?: unknown;
};

type Plan = {
  slug?: unknown;
  features?: Feature[];
};

type Report = {
  id: string;
  state: string;
  evidence: string | null;
  ok: boolean;
  errors: string[];
};

type Options = {
  slug?: string;
  cwd: string;
  json: boolean;
};

export function policyUsage(): string {
  return [
    'Usage:',
    '  forge-ai policy check [--slug <slug>] [--cwd <dir>] [--json]',
    '',
    'Reads .forge/<slug>/feature-list.json and verifies that every feature is passing,',
    'has an evidence pointer, and has a matching entry in verification.md.',
  ].join('\n');
}

function parseArgs(argv: string[]): { ok: true; options: Options } | { ok: false; message: string } {
  const options: Options = { cwd: process.cwd(), json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--slug') {
      const value = argv[++index];
      if (!value) return { ok: false, message: 'Missing --slug value' };
      options.slug = value;
      continue;
    }
    if (arg === '--cwd') {
      const value = argv[++index];
      if (!value) return { ok: false, message: 'Missing --cwd value' };
      options.cwd = value;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    return { ok: false, message: `Unknown argument ${arg}` };
  }
  return { ok: true, options };
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function discoverSlug(cwd: string): Promise<string | undefined> {
  const root = path.join(cwd, '.forge');
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const slugs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (await exists(path.join(root, entry.name, 'feature-list.json'))) slugs.push(entry.name);
  }
  return slugs.length === 1 ? slugs[0] : undefined;
}

function reportFor(feature: Feature, verification: string | undefined): Report {
  const errors: string[] = [];
  const id = typeof feature.id === 'string' && feature.id.length > 0 ? feature.id : '';
  const state = typeof feature.state === 'string' ? feature.state : '';
  const evidence = typeof feature.evidence === 'string' && feature.evidence.length > 0 ? feature.evidence : null;
  if (!id) errors.push('missing id');
  if (typeof feature.behavior !== 'string' || feature.behavior.length === 0) errors.push('missing behavior');
  if (typeof feature.verification !== 'string' || feature.verification.length === 0) errors.push('missing verification');
  if (!state) errors.push('missing state');
  else if (state !== 'passing') errors.push(`state is ${state}`);
  if (!evidence) errors.push('missing evidence pointer');
  if (!verification) errors.push('missing verification.md');
  else if (id && !verification.includes(id)) errors.push('verification.md has no entry for this feature');
  return { id: id || '(missing)', state: state || '(missing)', evidence, ok: errors.length === 0, errors };
}

export async function runPolicyCli(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.message);
    return 1;
  }
  const options = parsed.options;
  const cwd = path.resolve(options.cwd);
  const slug = options.slug ?? await discoverSlug(cwd);
  if (!slug) {
    console.error('No .forge/<slug>/feature-list.json found. Pass --slug or run from a Forge workspace.');
    return 1;
  }
  const root = path.join(cwd, '.forge', slug);
  const planPath = path.join(root, 'feature-list.json');
  let plan: Plan;
  try {
    plan = JSON.parse(await readFile(planPath, 'utf8')) as Plan;
  } catch (error) {
    console.error(`Cannot read ${planPath}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const features = Array.isArray(plan.features) ? plan.features : [];
  if (features.length === 0) {
    console.error(`${planPath} has no features.`);
    return 1;
  }
  let verification: string | undefined;
  try {
    verification = await readFile(path.join(root, 'verification.md'), 'utf8');
  } catch {
    verification = undefined;
  }
  const reports = features.map((feature) => reportFor(feature, verification));
  const ok = reports.every((report) => report.ok);
  if (options.json) {
    console.log(JSON.stringify({ slug, ok, features: reports }, null, 2));
  } else {
    console.log(`policy check: ${slug} — ${reports.filter((report) => report.ok).length}/${reports.length} passing`);
    for (const report of reports) {
      console.log(`${report.ok ? 'ok' : 'fail'} ${report.id} · ${report.state} · ${report.evidence ?? 'no evidence'}${report.errors.length > 0 ? ` · ${report.errors.join('; ')}` : ''}`);
    }
  }
  return ok ? 0 : 1;
}
