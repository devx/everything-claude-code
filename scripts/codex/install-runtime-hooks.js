#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let TOML;
try {
  TOML = require('@iarna/toml');
} catch {
  console.error('[ecc-codex-hooks] Missing dependency: @iarna/toml');
  console.error('[ecc-codex-hooks] Run: npm install   (from the ECC repo root)');
  process.exit(1);
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const ADAPTER_RELATIVE = path.join('scripts', 'codex', 'hooks', 'run-ecc-hook.js');
const MANAGED_COMMAND_NEEDLE = 'scripts/codex/hooks/run-ecc-hook.js';

function usage() {
  return [
    'Usage: node scripts/codex/install-runtime-hooks.js --scope project|global [--dry-run]',
    '',
    'Options:',
    '  --scope project   Install hooks into <repo>/.codex/hooks.json',
    '  --scope global    Install hooks into $CODEX_HOME/hooks.json',
    '  --dry-run         Print intended changes without writing files',
    '  --help            Show this help text',
  ].join('\n');
}

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes('--help')) {
    return { help: true };
  }

  let scope = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--scope') {
      scope = args[index + 1] || null;
      index += 1;
    }
  }

  if (!['project', 'global'].includes(scope)) {
    throw new Error('Expected --scope project or --scope global');
  }

  return {
    scope,
    dryRun: args.includes('--dry-run'),
  };
}

function normalizeSlash(value) {
  return String(value || '').replace(/\\/g, '/');
}

function shellQuote(value) {
  const raw = String(value);
  if (process.platform === 'win32') {
    return `"${raw.replace(/"/g, '\\"')}"`;
  }
  return `"${raw.replace(/(["\\$`])/g, '\\$1')}"`;
}

function adapterPathForScope(scope, targetCodexDir) {
  void scope;
  void targetCodexDir;
  return path.join(REPO_ROOT, ADAPTER_RELATIVE);
}

function makeCommand(scope, targetCodexDir, eventName, hookId, scriptRelativePath, profilesCsv) {
  const adapterPath = adapterPathForScope(scope, targetCodexDir);
  const parts = [
    'node',
    shellQuote(adapterPath),
    eventName,
    hookId,
    scriptRelativePath,
  ];
  if (profilesCsv) parts.push(profilesCsv);
  return parts.join(' ');
}

function hook(eventName, matcher, hookId, scriptRelativePath, statusMessage, profilesCsv, scope, targetCodexDir) {
  return {
    matcher,
    hooks: [
      {
        type: 'command',
        command: makeCommand(scope, targetCodexDir, eventName, hookId, scriptRelativePath, profilesCsv),
        statusMessage,
      },
    ],
  };
}

function buildManagedHooks(scope, targetCodexDir) {
  const args = [scope, targetCodexDir];
  return {
    SessionStart: [
      hook('SessionStart', 'startup|resume', 'session:start', 'scripts/hooks/session-start.js', 'ECC session start', 'minimal,standard,strict', ...args),
    ],
    PreToolUse: [
      hook('PreToolUse', 'Bash', 'pre:bash:dispatcher', 'scripts/hooks/pre-bash-dispatcher.js', 'ECC Bash guardrails', 'minimal,standard,strict', ...args),
      hook('PreToolUse', 'Write', 'pre:write:doc-file-warning', 'scripts/hooks/doc-file-warning.js', 'ECC doc warning', 'standard,strict', ...args),
      hook('PreToolUse', 'Edit|Write', 'pre:edit-write:suggest-compact', 'scripts/hooks/suggest-compact.js', 'ECC compact check', 'standard,strict', ...args),
      hook('PreToolUse', 'Bash|Write|Edit|apply_patch', 'pre:governance-capture', 'scripts/hooks/governance-capture.js', 'ECC governance capture', 'standard,strict', ...args),
      hook('PreToolUse', 'Write|Edit|apply_patch', 'pre:config-protection', 'scripts/hooks/config-protection.js', 'ECC config protection', 'standard,strict', ...args),
      hook('PreToolUse', '*', 'pre:mcp-health-check', 'scripts/hooks/mcp-health-check.js', 'ECC MCP health check', 'standard,strict', ...args),
      hook('PreToolUse', 'Edit|Write|apply_patch', 'pre:edit-write:gateguard-fact-force', 'scripts/hooks/gateguard-fact-force.js', 'ECC GateGuard', 'standard,strict', ...args),
    ],
    PermissionRequest: [
      hook('PermissionRequest', 'Bash', 'pre:bash:dispatcher', 'scripts/hooks/pre-bash-dispatcher.js', 'ECC approval guardrails', 'minimal,standard,strict', ...args),
    ],
    PostToolUse: [
      hook('PostToolUse', 'Bash', 'post:bash:dispatcher', 'scripts/hooks/post-bash-dispatcher.js', 'ECC Bash follow-up', 'minimal,standard,strict', ...args),
      hook('PostToolUse', 'Edit|Write|apply_patch', 'post:quality-gate', 'scripts/hooks/quality-gate.js', 'ECC quality gate', 'standard,strict', ...args),
      hook('PostToolUse', 'Edit|Write|apply_patch', 'post:edit:design-quality-check', 'scripts/hooks/design-quality-check.js', 'ECC design check', 'standard,strict', ...args),
      hook('PostToolUse', 'Edit|Write|apply_patch', 'post:edit:accumulate', 'scripts/hooks/post-edit-accumulator.js', 'ECC edit accumulator', 'standard,strict', ...args),
      hook('PostToolUse', 'Edit|apply_patch', 'post:edit:console-warn', 'scripts/hooks/post-edit-console-warn.js', 'ECC console warning', 'standard,strict', ...args),
      hook('PostToolUse', 'Bash|Write|Edit|apply_patch', 'post:governance-capture', 'scripts/hooks/governance-capture.js', 'ECC governance capture', 'standard,strict', ...args),
    ],
    UserPromptSubmit: [],
    Stop: [
      hook('Stop', '*', 'stop:format-typecheck', 'scripts/hooks/stop-format-typecheck.js', 'ECC format/typecheck', 'standard,strict', ...args),
      hook('Stop', '*', 'stop:check-console-log', 'scripts/hooks/check-console-log.js', 'ECC console check', 'standard,strict', ...args),
      hook('Stop', '*', 'stop:session-end', 'scripts/hooks/session-end.js', 'ECC session summary', 'minimal,standard,strict', ...args),
      hook('Stop', '*', 'stop:evaluate-session', 'scripts/hooks/evaluate-session.js', 'ECC session eval', 'minimal,standard,strict', ...args),
      hook('Stop', '*', 'stop:cost-tracker', 'scripts/hooks/cost-tracker.js', 'ECC cost tracking', 'minimal,standard,strict', ...args),
      hook('Stop', '*', 'stop:desktop-notify', 'scripts/hooks/desktop-notify.js', 'ECC desktop notify', 'standard,strict', ...args),
    ],
  };
}

function readHooks(filePath) {
  if (!fs.existsSync(filePath)) return { hooks: {} };
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function isManagedHookEntry(entry) {
  const hooks = Array.isArray(entry && entry.hooks) ? entry.hooks : [];
  return hooks.some(item => normalizeSlash(item && item.command).includes(MANAGED_COMMAND_NEEDLE));
}

function mergeHooks(existing, managed) {
  const next = {
    ...existing,
    hooks: {
      ...(existing.hooks && typeof existing.hooks === 'object' ? existing.hooks : {}),
    },
  };

  for (const [eventName, managedEntries] of Object.entries(managed)) {
    const userEntries = Array.isArray(next.hooks[eventName])
      ? next.hooks[eventName].filter(entry => !isManagedHookEntry(entry))
      : [];
    next.hooks[eventName] = [...userEntries, ...managedEntries];
  }

  return next;
}

function ensureFeatureFlag(rawConfig) {
  const raw = rawConfig || '';
  const parsed = raw.trim() ? TOML.parse(raw) : {};
  parsed.features = parsed.features && typeof parsed.features === 'object' ? parsed.features : {};
  if (parsed.features.codex_hooks === true) return raw;

  if (!raw.trim()) {
    return '[features]\ncodex_hooks = true\n';
  }

  const featuresHeader = raw.match(/^[ \t]*\[features\][ \t]*(?:#.*)?$/m);
  if (featuresHeader) {
    const insertionPoint = raw.indexOf('\n', featuresHeader.index);
    if (insertionPoint === -1) {
      return `${raw}\ncodex_hooks = true\n`;
    }
    return `${raw.slice(0, insertionPoint + 1)}codex_hooks = true\n${raw.slice(insertionPoint + 1)}`;
  }

  return `${raw.trimEnd()}\n\n[features]\ncodex_hooks = true\n`;
}

function install(options) {
  const scope = options.scope;
  const dryRun = options.dryRun;
  const targetCodexDir = scope === 'global'
    ? CODEX_HOME
    : path.join(process.cwd(), '.codex');
  const hooksPath = path.join(targetCodexDir, 'hooks.json');
  const configPath = path.join(targetCodexDir, 'config.toml');
  const managedHooks = buildManagedHooks(scope, targetCodexDir);
  const existingHooks = readHooks(hooksPath);
  const nextHooks = mergeHooks(existingHooks, managedHooks);
  const existingConfig = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const nextConfig = ensureFeatureFlag(existingConfig);

  if (dryRun) {
    console.log(`[ecc-codex-hooks] Dry run: would write ${hooksPath}`);
    console.log(`[ecc-codex-hooks] Dry run: would ensure codex_hooks in ${configPath}`);
    return { hooksPath, configPath, hooks: nextHooks, config: nextConfig };
  }

  fs.mkdirSync(targetCodexDir, { recursive: true });
  fs.writeFileSync(hooksPath, `${JSON.stringify(nextHooks, null, 2)}\n`);
  fs.writeFileSync(configPath, nextConfig);
  console.log(`[ecc-codex-hooks] Installed Codex runtime hooks to ${hooksPath}`);
  console.log(`[ecc-codex-hooks] Enabled codex_hooks in ${configPath}`);
  return { hooksPath, configPath, hooks: nextHooks, config: nextConfig };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (error) {
    console.error(`[ecc-codex-hooks] ${error.message}`);
    console.error(usage());
    process.exit(1);
  }

  if (args.help) {
    console.log(usage());
    return;
  }

  install(args);
}

if (require.main === module) {
  main();
}

module.exports = {
  buildManagedHooks,
  ensureFeatureFlag,
  install,
  mergeHooks,
  parseArgs,
};
