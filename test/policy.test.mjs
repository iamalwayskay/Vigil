// test/policy.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPolicy } from '../daemon/policy.mjs';

const config = { profiles: [
  { id: 'deep', name: 'Deep Work', mode: 'allow', sites: ['notion.so', 'docs.google.com'] },
  { id: 'evening', name: 'Evening', sites: ['youtube.com', 'reddit.com'] },
] };

test('inactive or unknown profile → inactive policy', () => {
  assert.deepEqual(buildPolicy({ active: false }, config), { active: false });
  assert.deepEqual(buildPolicy({ active: true, profileId: 'nope' }, config), { active: false });
});

test('block mode: sites are a blocklist; passes punch holes', () => {
  const state = { active: true, profileId: 'evening', endsAt: 99,
    sitePasses: { 'youtube.com': { until: 50 } } };
  const p = buildPolicy(state, config, 10);
  assert.equal(p.mode, 'block');
  assert.deepEqual(p.sites, ['reddit.com']);           // youtube passed through
  assert.deepEqual(buildPolicy(state, config, 60).sites, ['youtube.com', 'reddit.com']); // pass expired
});

test('allow mode: sites are an allowlist; passes extend it; session snapshot unions in', () => {
  const state = { active: true, profileId: 'deep', endsAt: 99,
    sessionSites: ['notion.so', 'metaadlibrary.com'],
    sitePasses: { 'canva.com': { until: 50 } } };
  const p = buildPolicy(state, config, 10);
  assert.equal(p.mode, 'allow');
  assert.deepEqual([...p.sites].sort(),
    ['canva.com', 'docs.google.com', 'metaadlibrary.com', 'notion.so']);
  assert.equal(p.profileName, 'Deep Work');
  assert.equal(p.endsAt, 99);
});
