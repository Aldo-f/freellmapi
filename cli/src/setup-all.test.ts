import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from './index.js';
import { renderFile } from './config-files.js';
import { tools } from './tools.js';
import type { GenerateContext } from './types.js';

const CLI_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(CLI_ROOT, '..');
const KEY = 'freellmapi-test-unified-key';
const MODELS = [
  { id: 'auto', name: 'Auto', available: true, context_window: 104_857 },
  { id: 'fast-coder', name: 'Fast Coder', available: true, context_window: 131_072 },
];

const ENV_OVERRIDES: Record<string, string> = {
  XDG_CONFIG_HOME: '',
  XDG_DATA_HOME: '',
  MIMOCODE_HOME: '',
  DSH_HOME: '',
  GOOSE_PATH_ROOT: '',
  OPENCLAW_HOME: '',
  OPENCLAW_STATE_DIR: '',
  OPENCLAW_CONFIG_PATH: '',
  HERMES_HOME: '',
  PI_CODING_AGENT_DIR: '',
  REASONIX_HOME: '',
  ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: '',
  CODEX_HOME: '',
  APPDATA: '',
  LOCALAPPDATA: '',
};

let home: string;
let output: string;
let errorOutput: string;
let fetchCalls: string[];
let homedirSpy: ReturnType<typeof vi.spyOn>;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;

function catalogFetch(): void {
  fetchCalls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    fetchCalls.push(String(input));
    return new Response(JSON.stringify({ data: MODELS }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }));
}

function listRegularFiles(dir: string, relative = ''): string[] {
  const entries = fs.readdirSync(path.join(dir, relative), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const next = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...listRegularFiles(dir, next));
    else if (entry.isFile()) files.push(next);
  }
  return files;
}

function snapshotFiles(dir: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const file of listRegularFiles(dir).sort()) {
    snapshot[file] = fs.readFileSync(path.join(dir, file), 'utf8');
  }
  return snapshot;
}

function expectedContext(url: string): GenerateContext {
  return {
    url,
    apiKey: KEY,
    profile: 'default',
    models: MODELS,
    homeDir: home,
    detectedClient: undefined,
    codexHome: undefined,
  };
}

function expectedFileContents(url: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const tool of tools.filter(entry => entry.configType !== 'guide')) {
    for (const file of tool.generate(expectedContext(url)).files) {
      files.set(file.path, renderFile(file));
    }
  }
  return files;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'freellmapi-setup-all-'));
  output = '';
  errorOutput = '';
  fetchCalls = [];
  homedirSpy = vi.spyOn(os, 'homedir').mockReturnValue(home);
  stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    output += String(chunk);
    return true;
  });
  stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    errorOutput += String(chunk);
    return true;
  });
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('FREELLMAPI_URL', '');
  vi.stubEnv('FREELLMAPI_API_KEY', '');
  for (const [name, value] of Object.entries(ENV_OVERRIDES)) vi.stubEnv(name, value);
  catalogFetch();
});

afterEach(() => {
  homedirSpy.mockRestore();
  stdoutSpy.mockRestore();
  stderrSpy.mockRestore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('setup-all', () => {
  it('is listed in help and is not a canonical agent/MCP target', async () => {
    expect(await main(['--help'])).toBe(0);
    expect(output).toMatch(/\bsetup-all\b/);
    expect(tools.some(tool => tool.id === 'all' || tool.command === 'setup-all')).toBe(false);
    expect(tools.filter(tool => tool.configType === 'guide').map(tool => tool.id))
      .toEqual(['dyad', 'cursor', 'generic']);
  });

  it('configures every file-based agent with two catalog HTTP requests, marks guides MANUAL and emits the Claude routing note', async () => {
    const url = 'http://127.0.0.1:3999';
    expect(await main(['setup-all', '--url', url, '--api-key', KEY])).toBe(0);
    expect(fetchCalls).toEqual([
      `${url}/v1/models?available=true`,
      `${url}/v1/models`,
    ]);

    for (const tool of tools) {
      const expected = tool.configType === 'guide' ? 'MANUAL' : 'OK';
      expect(output, tool.id).toContain(`${tool.id}: ${expected}`);
      if (tool.configType === 'guide') expect(output).not.toContain(`${tool.id}: OK`);
    }
    expect(output).not.toMatch(/: FAIL/);
    expect(output).toMatch(/^claude: OK$/m);
    expect(errorOutput.match(/routing labels/g) ?? []).toHaveLength(1);

    // Every file-based generator wrote its files, and guide-only generators
    // wrote nothing at all.
    const expectedFiles = expectedFileContents(url);
    expect(expectedFiles.size).toBeGreaterThan(0);
    expect(listRegularFiles(home).sort())
      .toEqual([...expectedFiles.keys()].map(file => path.relative(home, file)).sort());
    for (const [file, content] of expectedFiles) {
      expect(fs.readFileSync(file, 'utf8'), file).toBe(content);
    }

    const claude = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
    expect(claude.env.ANTHROPIC_BASE_URL).toBe(url);
    expect(claude.env.ANTHROPIC_AUTH_TOKEN).toBe(KEY);
    const codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    expect(codex).toContain(`base_url = "${url}/v1"`);
    expect(fs.readFileSync(path.join(home, '.codex', '.env'), 'utf8')).toContain(`FREELLMAPI_API_KEY=${KEY}`);
  });

  it('is idempotent on a second run', async () => {
    const args = ['setup-all', '--url', 'http://127.0.0.1:3999', '--api-key', KEY];
    expect(await main(args)).toBe(0);
    const first = snapshotFiles(home);
    const firstFiles = listRegularFiles(home).sort();
    expect(firstFiles.length).toBeGreaterThan(0);

    fetchCalls = [];
    output = '';
    expect(await main(args)).toBe(0);
    expect(fetchCalls).toHaveLength(2);
    expect(output).not.toMatch(/: FAIL/);
    expect(output).toMatch(/^claude: OK$/m);
    expect(output).toMatch(/^dyad: MANUAL$/m);
    expect(output).toContain('Unchanged');
    expect(snapshotFiles(home)).toEqual(first);
    expect(listRegularFiles(home).sort()).toEqual(firstFiles);
    expect(firstFiles.some(file => path.basename(file).includes('.backup-'))).toBe(false);
  });

  it('tries the gateway once, not once per agent, when the catalog is unreachable', async () => {
    const failing = vi.fn(async () => { throw new Error('ECONNREFUSED'); });
    vi.stubGlobal('fetch', failing);
    await expect(main(['setup-all', '--url', 'http://127.0.0.1:3999', '--api-key', KEY]))
      .rejects.toThrow('Could not reach the FreeLLMAPI gateway');
    expect(failing).toHaveBeenCalledTimes(1);
    expect(output).toBe('');
  });

  it('reports a failed file-based agent as FAIL, exits 1, still configures the rest, and emits no Claude note', async () => {
    const settings = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, '{not valid json');

    expect(await main(['setup-all', '--url', 'http://127.0.0.1:3999', '--api-key', KEY])).toBe(1);
    expect(fetchCalls).toHaveLength(2);
    expect(output).toContain('claude: FAIL (Existing JSON/JSONC cannot be parsed safely)');
    expect(output).not.toContain('claude: OK');
    expect(output.match(/: FAIL/g) ?? []).toHaveLength(1);
    for (const tool of tools.filter(entry => entry.configType !== 'guide' && entry.id !== 'claude')) {
      expect(output, tool.id).toContain(`${tool.id}: OK`);
    }
    for (const tool of tools.filter(entry => entry.configType === 'guide')) {
      expect(output, tool.id).toContain(`${tool.id}: MANUAL`);
      expect(output).not.toContain(`${tool.id}: OK`);
    }
    expect(errorOutput).not.toContain('routing labels');
    expect(fs.existsSync(path.join(home, '.codex', 'config.toml'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.continue', 'config.yaml'))).toBe(true);
  });

  it('emits --model warnings once, not once per agent, when the unfiltered catalog degrades', async () => {
    // First fetch (available-only) succeeds; second fetch (unfiltered full catalog)
    // fails so the run degrades and every agent would warn identically.
    const failingFull = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('?available=true')) {
        return new Response(JSON.stringify({ data: MODELS }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('boom');
    });
    vi.stubGlobal('fetch', failingFull);
    await main(['setup-all', '--url', 'http://127.0.0.1:3999', '--api-key', KEY, '--model', 'fast-coder']);
    expect((errorOutput.match(/could not fetch the unfiltered model catalog/g) ?? []).length).toBe(1);
  });
});

function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
  });
}

describe('setup-all via built CLI', () => {
  it('runs the built CLI directly (dist/index.js) and configures every file-based agent', async () => {
    const requests: string[] = [];
    const server = http.createServer((req, res) => {
      requests.push(req.url ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: MODELS }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const tsc = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
      execFileSync(process.execPath, [tsc, '-p', path.join(CLI_ROOT, 'tsconfig.json')], {
        cwd: CLI_ROOT,
        stdio: 'pipe',
      });

      const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
      delete env.FREELLMAPI_URL;
      delete env.FREELLMAPI_API_KEY;
      for (const [name, value] of Object.entries(ENV_OVERRIDES)) env[name] = value;
      // Run the built CLI directly instead of via npx
      const result = await runCommand(
        process.execPath,
        [path.join(CLI_ROOT, 'dist', 'index.js'), 'setup-all', '--url', url, '--api-key', KEY],
        { cwd: REPO_ROOT, env }
      );

      expect(result.code, result.stderr).toBe(0);
      expect(requests).toEqual(['/v1/models?available=true', '/v1/models']);
      for (const tool of tools) {
        const expected = tool.configType === 'guide' ? 'MANUAL' : 'OK';
        expect(result.stdout, tool.id).toContain(`${tool.id}: ${expected}`);
        if (tool.configType === 'guide') expect(result.stdout).not.toContain(`${tool.id}: OK`);
      }
      expect(result.stdout).not.toMatch(/: FAIL/);
      expect(result.stderr).toContain('routing labels');

      const claude = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
      expect(claude.env.ANTHROPIC_BASE_URL).toBe(url);
      expect(claude.env.ANTHROPIC_AUTH_TOKEN).toBe(KEY);
      expect(fs.existsSync(path.join(home, '.codex', 'config.toml'))).toBe(true);
      expect(listRegularFiles(home).sort())
        .toEqual([...expectedFileContents(url).keys()].map(file => path.relative(home, file)).sort());
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 60_000);
});
