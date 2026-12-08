import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnostic } from './diagnostics.js';
import type { Diagnostic, OutputFile, Scope } from './model.js';
import { resolveOpenCodeUserConfigRoot } from './paths.js';

export const OPENCODE_PLUGIN_NAME = 'forge-policy';
const OPENCODE_PLUGIN_FILES = ['index.js', 'policy.js', 'rpc.js', 'tui.js'] as const;

function pluginAssetRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'opencode-plugin');
}

export async function resolveOpenCodePluginDirectory(scope: Scope, cwd: string, home: string): Promise<string> {
  const root = scope === 'user' ? await resolveOpenCodeUserConfigRoot(home) : path.join(cwd, '.opencode');
  return path.join(root, 'plugins', OPENCODE_PLUGIN_NAME);
}

export async function buildOpenCodePluginOutputs(scope: Scope, cwd: string, home: string): Promise<{ files: OutputFile[]; diagnostics: Diagnostic[] }> {
  const files: OutputFile[] = [];
  const diagnostics: Diagnostic[] = [];
  const directory = await resolveOpenCodePluginDirectory(scope, cwd, home);
  const assetRoot = pluginAssetRoot();
  for (const name of OPENCODE_PLUGIN_FILES) {
    const sourcePath = path.join(assetRoot, name);
    try {
      const content = await readFile(sourcePath, 'utf8');
      files.push({
        platform: 'opencode',
        kind: 'plugin',
        scope,
        name: OPENCODE_PLUGIN_NAME,
        sourcePath: path.join('assets', 'opencode-plugin', name),
        path: path.join(directory, name),
        content
      });
    } catch (error) {
      diagnostics.push(diagnostic('error', 'OPENCODE_PLUGIN_ASSET_MISSING', `Cannot read OpenCode plugin asset ${sourcePath}: ${error instanceof Error ? error.message : String(error)}`, { platform: 'opencode', sourcePath }));
    }
  }
  return { files, diagnostics };
}
