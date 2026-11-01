import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));

/** Runs the CLI from a directory with no .env, so the developer's local config cannot leak into the test. */
function runCli(args, env) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: tmpdir(), env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
}

test('sync without GITHUB_TOKEN exits with a message instead of throwing', () => {
  const result = runCli(['sync'], { GITHUB_REPO: 'o/r' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /GITHUB_TOKEN is required for sync and backfill/);
  assert.doesNotMatch(result.stderr, /at .*cli\.js/, 'no stack trace');
});

test('sync without GITHUB_REPO exits with a message', () => {
  const result = runCli(['backfill', '1'], { GITHUB_TOKEN: 'x' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /GITHUB_REPO=owner\/repo is required/);
});
