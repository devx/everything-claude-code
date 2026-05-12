#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const MAX_STDIN = 1024 * 1024;

function readStdinRaw() {
  return new Promise(resolve => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      if (raw.length < MAX_STDIN) {
        raw += chunk.substring(0, MAX_STDIN - raw.length);
      }
    });
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', () => resolve(raw));
  });
}

function parseJson(raw) {
  try {
    return raw && raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function inferFilePathFromPatch(command) {
  if (typeof command !== 'string') return '';
  const match = command.match(/^\*\*\* (?:Update|Add|Delete) File:\s+(.+)$/m);
  return match ? match[1].trim() : '';
}

function normalizeCodexInput(input) {
  const eventName = input.hook_event_name || input.hookEventName || input.event || '';
  const toolName = input.tool_name || input.toolName || '';
  const toolInput = input.tool_input && typeof input.tool_input === 'object'
    ? { ...input.tool_input }
    : {};

  if (toolName === 'apply_patch' && !toolInput.file_path) {
    const inferred = inferFilePathFromPatch(toolInput.command || toolInput.patch || '');
    if (inferred) {
      toolInput.file_path = inferred;
      toolInput.file = inferred;
    }
  }

  const sessionId = input.session_id
    || input.conversation_id
    || input.turn_id
    || crypto.createHash('sha1').update(process.cwd()).digest('hex').slice(0, 12);

  return {
    ...input,
    hook_event_name: eventName,
    session_id: sessionId,
    transcript_path: input.transcript_path || '',
    cwd: input.cwd || process.cwd(),
    tool_name: toolName,
    tool_use_id: input.tool_use_id || input.toolUseId || '',
    tool_input: toolInput,
  };
}

function cleanMessage(...values) {
  return values
    .map(value => String(value || '').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function isBlocked(status) {
  return Number.isInteger(status) && status !== 0;
}

function translateHookResult({ eventName, rawCodexInput, hookResult }) {
  const status = Number.isInteger(hookResult.status) ? hookResult.status : 0;
  const stderr = String(hookResult.stderr || '').trim();
  const stdout = String(hookResult.stdout || '').trim();
  const message = cleanMessage(stderr, stdout === rawCodexInput ? '' : stdout);

  if (eventName === 'PermissionRequest' && isBlocked(status)) {
    return {
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: {
            behavior: 'deny',
            message: message || 'Blocked by ECC policy.',
          },
        },
      }),
    };
  }

  if (eventName === 'PreToolUse' && isBlocked(status)) {
    return {
      exitCode: status,
      stderr: message || 'Blocked by ECC policy.',
      stdout: '',
    };
  }

  if (eventName === 'SessionStart') {
    const additionalContext = cleanMessage(stdout === rawCodexInput ? '' : stdout, stderr);
    return {
      exitCode: 0,
      stderr: '',
      stdout: additionalContext
        ? JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext,
          },
        })
        : '',
    };
  }

  if ((eventName === 'PostToolUse' || eventName === 'Stop') && message) {
    return {
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({ systemMessage: message }),
    };
  }

  return {
    exitCode: 0,
    stderr: '',
    stdout: '',
  };
}

function resolvePluginRoot() {
  const fromEnv = process.env.ECC_PLUGIN_ROOT || process.env.CLAUDE_PLUGIN_ROOT;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
  return path.resolve(__dirname, '..', '..', '..');
}

function runEccHook({ eventName, hookId, scriptRelativePath, profilesCsv, rawCodexInput, pluginRoot }) {
  const normalized = normalizeCodexInput(parseJson(rawCodexInput));
  const normalizedRaw = JSON.stringify(normalized);
  const runner = path.join(pluginRoot, 'scripts', 'hooks', 'run-with-flags.js');

  if (!fs.existsSync(runner)) {
    return {
      status: 0,
      stdout: '',
      stderr: `[Codex Hook] ECC runner not found: ${runner}`,
    };
  }

  const args = [runner, hookId, scriptRelativePath];
  if (profilesCsv) args.push(profilesCsv);

  return spawnSync(process.execPath, args, {
    input: normalizedRaw,
    encoding: 'utf8',
    env: {
      ...process.env,
      ECC_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_SESSION_ID: normalized.session_id,
      ECC_CODEX_HOOK_EVENT: eventName,
      ECC_CODEX_HOOK_ID: hookId,
    },
    cwd: normalized.cwd || process.cwd(),
    timeout: 300000,
  });
}

async function main() {
  const [, , eventName, hookId, scriptRelativePath, profilesCsv] = process.argv;
  const rawCodexInput = await readStdinRaw();

  if (!eventName || !hookId || !scriptRelativePath) {
    process.stderr.write('Usage: run-ecc-hook.js <event> <hookId> <scriptRelativePath> [profilesCsv]\n');
    process.exit(1);
  }

  const pluginRoot = resolvePluginRoot();
  const hookResult = runEccHook({
    eventName,
    hookId,
    scriptRelativePath,
    profilesCsv,
    rawCodexInput,
    pluginRoot,
  });

  if (hookResult.error) {
    process.stderr.write(`[Codex Hook] ${hookResult.error.message}\n`);
    process.exit(0);
  }

  const translated = translateHookResult({ eventName, rawCodexInput, hookResult });
  if (translated.stdout) process.stdout.write(translated.stdout);
  if (translated.stderr) process.stderr.write(translated.stderr.endsWith('\n') ? translated.stderr : `${translated.stderr}\n`);
  process.exit(translated.exitCode);
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`[Codex Hook] ${error.message}\n`);
    process.exit(0);
  });
}

module.exports = {
  inferFilePathFromPatch,
  normalizeCodexInput,
  runEccHook,
  translateHookResult,
};
