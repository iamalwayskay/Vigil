import test from 'node:test';
import assert from 'node:assert/strict';
import { writeAtomic, readJson, PATHS } from '../shared/paths.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function readPaths(env = {}) {
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '--eval',
    "import { PATHS } from './shared/paths.mjs'; process.stdout.write(JSON.stringify(PATHS));"], {
    cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8',
  }));
}

test('writeAtomic + readJson roundtrip', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tw-')), 'x.json');
  writeAtomic(f, { a: 1 });
  assert.deepEqual(readJson(f, null), { a: 1 });
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});

test('readJson returns fallback on missing/corrupt', () => {
  assert.equal(readJson('/nonexistent/x.json', 'FB'), 'FB');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tw-')), 'bad.json');
  fs.writeFileSync(f, '{truncated');
  assert.equal(readJson(f, 'FB'), 'FB');
});

test('default guard layout uses Vigil without migration markers', () => {
  const paths = readPaths({ VIGIL_GUARD_LAYOUT: undefined, XDG_CONFIG_HOME: '/tmp/vigil-c', XDG_STATE_HOME: '/tmp/vigil-s' });
  assert.equal(paths.configDir, '/tmp/vigil-c/vigil/guard');
  assert.equal(paths.stateDir, '/tmp/vigil-s/vigil/guard');
  assert.equal(paths.guardService, 'vigil.service');
  assert.equal('electronUserData' in paths, false);
});

test('PATHS honor absolute XDG config and state homes', () => {
  const configHome = path.join(os.tmpdir(), 'vigil-xdg-config');
  const stateHome = path.join(os.tmpdir(), 'vigil-xdg-state');
  const paths = readPaths({ XDG_CONFIG_HOME: configHome, XDG_STATE_HOME: stateHome,
    VIGIL_GUARD_LAYOUT: 'vigil' });
  assert.equal(paths.configDir, path.join(configHome, 'vigil/guard'));
  assert.equal(paths.stateDir, path.join(stateHome, 'vigil/guard'));
});

test('legacy guard layout resolves the exact TimeWatcher rollback roots', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-legacy-home-'));
  const paths = readPaths({ HOME: home, XDG_CONFIG_HOME: path.join(home, 'xdg-config'),
    XDG_STATE_HOME: path.join(home, 'xdg-state'), VIGIL_GUARD_LAYOUT: 'legacy' });
  assert.equal(paths.configDir, path.join(home, '.config/timewatcher'));
  assert.equal(paths.stateDir, path.join(home, '.local/state/timewatcher'));
  assert.equal(paths.config, path.join(home, '.config/timewatcher/config.json'));
  assert.equal(paths.history, path.join(home, '.local/state/timewatcher/history.jsonl'));
});

test('unknown guard layouts fail before exposing any paths', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval',
    "await import('./shared/paths.mjs');"], {
    cwd: ROOT, env: { ...process.env, VIGIL_GUARD_LAYOUT: 'typo' }, encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsupported VIGIL_GUARD_LAYOUT/);
});

test('ensureDirs creates every guard directory owner-only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-owner-only-'));
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', [
    "import fs from 'node:fs';",
    "import { PATHS, ensureDirs } from './shared/paths.mjs';",
    'ensureDirs();',
    "process.stdout.write(JSON.stringify([PATHS.configDir, PATHS.stateDir, PATHS.controlDir].map(p => fs.statSync(p).mode & 0o777)));",
  ].join(' ')], {
    cwd: ROOT,
    env: { ...process.env, XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_STATE_HOME: path.join(root, 'state'), VIGIL_GUARD_LAYOUT: 'vigil' },
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(output), [0o700, 0o700, 0o700]);
});

test('writeAtomic leaves no tmp residue after a successful write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-'));
  writeAtomic(path.join(dir, 'x.json'), { a: 1 });
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.includes('.tmp-')), []);
});
