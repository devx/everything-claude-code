/**
 * Tests for Codex runtime hook adapter and installer.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const TOML = require('@iarna/toml');

const repoRoot = path.join(__dirname, '..', '..');
const adapter = require('../../scripts/codex/hooks/run-ecc-hook');
const installerPath = path.join(repoRoot, 'scripts', 'codex', 'install-runtime-hooks.js');

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    return true;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    return false;
  }
}

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
}

function runNode(scriptPath, args = [], options = {}) {
  return spawnSync('node', [scriptPath, ...args], {
    cwd: options.cwd || repoRoot,
    env: {
      ...process.env,
      ...options.env,
    },
    input: options.input || '',
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

let passed = 0;
let failed = 0;

if (test('normalizes Codex PreToolUse Bash input for ECC hook scripts', () => {
  const normalized = adapter.normalizeCodexInput({
    hook_event_name: 'PreToolUse',
    turn_id: 'turn-1',
    tool_name: 'Bash',
    tool_use_id: 'tool-1',
    tool_input: { command: 'npm test' },
  });

  assert.strictEqual(normalized.session_id, 'turn-1');
  assert.strictEqual(normalized.tool_name, 'Bash');
  assert.deepStrictEqual(normalized.tool_input, { command: 'npm test' });
})) passed++; else failed++;

if (test('normalizes Codex apply_patch input as write/edit-compatible payload', () => {
  const normalized = adapter.normalizeCodexInput({
    hook_event_name: 'PreToolUse',
    turn_id: 'turn-2',
    tool_name: 'apply_patch',
    tool_input: {
      command: '*** Begin Patch\n*** Update File: eslint.config.js\n*** End Patch',
    },
  });

  assert.strictEqual(normalized.tool_name, 'apply_patch');
  assert.strictEqual(normalized.tool_input.file_path, 'eslint.config.js');
  assert.strictEqual(normalized.tool_input.command.includes('eslint.config.js'), true);
})) passed++; else failed++;

if (test('PreToolUse adapter preserves blocking exit code and stderr', () => {
  const result = adapter.translateHookResult({
    eventName: 'PreToolUse',
    rawCodexInput: '{}',
    hookResult: {
      stdout: '',
      stderr: 'BLOCKED: destructive command',
      status: 2,
    },
  });

  assert.strictEqual(result.exitCode, 2);
  assert.strictEqual(result.stdout, '');
  assert.match(result.stderr, /destructive command/);
})) passed++; else failed++;

if (test('PermissionRequest adapter converts ECC block to Codex deny decision', () => {
  const result = adapter.translateHookResult({
    eventName: 'PermissionRequest',
    rawCodexInput: '{}',
    hookResult: {
      stdout: '',
      stderr: 'BLOCKED: policy violation',
      status: 2,
    },
  });

  assert.strictEqual(result.exitCode, 0);
  const payload = JSON.parse(result.stdout);
  assert.deepStrictEqual(payload, {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: {
        behavior: 'deny',
        message: 'BLOCKED: policy violation',
      },
    },
  });
})) passed++; else failed++;

if (test('non-blocking PostToolUse hook emits Codex warning instead of Claude pass-through JSON', () => {
  const rawCodexInput = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'apply_patch' });
  const result = adapter.translateHookResult({
    eventName: 'PostToolUse',
    rawCodexInput,
    hookResult: {
      stdout: rawCodexInput,
      stderr: 'Quality warning',
      status: 0,
    },
  });

  assert.strictEqual(result.exitCode, 0);
  assert.deepStrictEqual(JSON.parse(result.stdout), {
    systemMessage: 'Quality warning',
  });
})) passed++; else failed++;

if (test('project installer creates Codex hooks config and enables feature flag', () => {
  const tempDir = createTempDir('codex-runtime-project-');
  const projectCodexDir = path.join(tempDir, '.codex');
  const hooksPath = path.join(projectCodexDir, 'hooks.json');
  const configPath = path.join(projectCodexDir, 'config.toml');

  try {
    fs.mkdirSync(projectCodexDir, { recursive: true });
    fs.writeFileSync(hooksPath, JSON.stringify({
      hooks: {
        Stop: [
          {
            matcher: '*',
            hooks: [
              { type: 'command', command: 'echo user-hook' },
            ],
          },
        ],
      },
    }, null, 2));
    fs.writeFileSync(configPath, '[features]\nmulti_agent = true\n');

    const result = runNode(installerPath, ['--scope', 'project'], {
      cwd: tempDir,
      env: { CODEX_HOME: path.join(tempDir, '.codex-home') },
    });

    assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf8')).hooks;
    assert.ok(hooks.PreToolUse, 'Expected PreToolUse hooks');
    assert.ok(hooks.PermissionRequest, 'Expected PermissionRequest hooks');
    assert.ok(hooks.PostToolUse, 'Expected PostToolUse hooks');
    assert.ok(hooks.Stop, 'Expected Stop hooks');
    assert.ok(!hooks.PreCompact, 'Codex should not get Claude-only PreCompact hooks');
    assert.ok(hooks.Stop.some(entry => entry.hooks.some(hook => hook.command === 'echo user-hook')),
      'Existing user hook should be preserved');
    assert.ok(
      hooks.PreToolUse.some(entry => entry.hooks.some(hook => hook.command.includes('scripts/codex/hooks/run-ecc-hook.js'))),
      'ECC adapter command should be installed'
    );

    const config = TOML.parse(fs.readFileSync(configPath, 'utf8'));
    assert.strictEqual(config.features.multi_agent, true);
    assert.strictEqual(config.features.codex_hooks, true);
  } finally {
    cleanup(tempDir);
  }
})) passed++; else failed++;

if (test('global installer writes to CODEX_HOME and dry-run mutates nothing', () => {
  const tempDir = createTempDir('codex-runtime-global-');
  const codexHome = path.join(tempDir, '.codex');
  const hooksPath = path.join(codexHome, 'hooks.json');
  const configPath = path.join(codexHome, 'config.toml');

  try {
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(hooksPath, JSON.stringify({ hooks: {} }, null, 2));
    fs.writeFileSync(configPath, '');
    const beforeHooks = fs.readFileSync(hooksPath, 'utf8');
    const beforeConfig = fs.readFileSync(configPath, 'utf8');

    const dryRun = runNode(installerPath, ['--scope', 'global', '--dry-run'], {
      env: { CODEX_HOME: codexHome },
    });
    assert.strictEqual(dryRun.status, 0, `${dryRun.stdout}\n${dryRun.stderr}`);
    assert.match(dryRun.stdout, /Dry run/);
    assert.strictEqual(fs.readFileSync(hooksPath, 'utf8'), beforeHooks);
    assert.strictEqual(fs.readFileSync(configPath, 'utf8'), beforeConfig);

    const apply = runNode(installerPath, ['--scope', 'global'], {
      env: { CODEX_HOME: codexHome },
    });
    assert.strictEqual(apply.status, 0, `${apply.stdout}\n${apply.stderr}`);
    const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf8')).hooks;
    const command = hooks.PreToolUse[0].hooks[0].command;
    assert.ok(path.isAbsolute(command.match(/"([^"]*run-ecc-hook\.js)"/)[1]));
    const config = TOML.parse(fs.readFileSync(configPath, 'utf8'));
    assert.strictEqual(config.features.codex_hooks, true);
  } finally {
    cleanup(tempDir);
  }
})) passed++; else failed++;

if (test('installer is idempotent for ECC-managed hooks', () => {
  const tempDir = createTempDir('codex-runtime-idempotent-');

  try {
    fs.mkdirSync(path.join(tempDir, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, '.codex', 'config.toml'), '');

    const first = runNode(installerPath, ['--scope', 'project'], { cwd: tempDir });
    assert.strictEqual(first.status, 0, `${first.stdout}\n${first.stderr}`);
    const firstHooks = fs.readFileSync(path.join(tempDir, '.codex', 'hooks.json'), 'utf8');

    const second = runNode(installerPath, ['--scope', 'project'], { cwd: tempDir });
    assert.strictEqual(second.status, 0, `${second.stdout}\n${second.stderr}`);
    assert.strictEqual(fs.readFileSync(path.join(tempDir, '.codex', 'hooks.json'), 'utf8'), firstHooks);
  } finally {
    cleanup(tempDir);
  }
})) passed++; else failed++;

console.log(`\nResults: Passed: ${passed}, Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
