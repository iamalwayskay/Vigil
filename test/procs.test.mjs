// test/procs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesTarget, listUserProcs } from '../daemon/procs.mjs';

const rec = (comm, exe, argv0) => ({ pid: 1, comm, exe, argv: [argv0] });

test('matches by comm, exe basename, argv0 basename', () => {
  assert.ok(matchesTarget(rec('spotify', null, 'spotify'), 'spotify'));
  assert.ok(matchesTarget(rec('exe', '/usr/share/discord/Discord', '/usr/share/discord/Discord'), 'Discord'));
  assert.ok(!matchesTarget(rec('spotify-helper', '/opt/s/helper', '/opt/s/helper'), 'spotify'));
});

test('protected procs never match', () => {
  assert.ok(!matchesTarget(rec('gnome-shell', '/usr/bin/gnome-shell', 'gnome-shell'), 'gnome-shell'));
});

// Regression: v1 shipped case-sensitive matching and Discord (comm=Discord,
// exe=.../Discord) escaped a session whose config said "discord".
test('matching is case-insensitive in both directions', () => {
  const discord = rec('Discord', '/home/user/.config/discord/app-1.0.145/Discord', '/home/user/.config/discord/Discord');
  assert.ok(matchesTarget(discord, 'discord'));
  assert.ok(matchesTarget(discord, 'DISCORD'));
  assert.ok(matchesTarget(rec('spotify', null, 'spotify'), 'Spotify'));
  assert.ok(!matchesTarget(rec('GNOME-Shell', '/usr/bin/gnome-shell', 'gnome-shell'), 'GNOME-Shell')); // protected, any case
});

test('listUserProcs returns own procs incl. this node process', () => {
  const procs = listUserProcs();
  assert.ok(procs.some(p => p.pid === process.pid));
  assert.ok(procs.every(p => p.argv.length > 0)); // no kernel threads
});
