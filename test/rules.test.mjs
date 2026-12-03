// test/rules.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRules, violates } from '../extension/src/shared/rules.mjs';

test('inactive policy → no rules, no violations', () => {
  assert.deepEqual(buildRules({ active: false }), []);
  assert.equal(violates({ active: false }, 'https://youtube.com/x'), false);
});

test('block mode: one block rule over requestDomains; tabs on listed domains violate', () => {
  const p = { active: true, mode: 'block', sites: ['youtube.com', 'reddit.com'] };
  const rules = buildRules(p);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].action.type, 'block');
  assert.deepEqual(rules[0].condition.requestDomains, ['youtube.com', 'reddit.com']);
  assert.equal(violates(p, 'https://www.youtube.com/watch?v=x'), true);
  assert.equal(violates(p, 'https://music.youtube.com/'), true);   // subdomain
  assert.equal(violates(p, 'https://notyoutube.com/'), false);      // not a subdomain
  assert.equal(violates(p, 'https://docs.google.com/'), false);
  assert.equal(violates(p, 'chrome://extensions'), false);          // non-http never swept
});

test('allow mode: block-all + higher-priority allow; anything off-list violates', () => {
  const p = { active: true, mode: 'allow', sites: ['notion.so'] };
  const rules = buildRules(p);
  assert.equal(rules.length, 2);
  assert.equal(rules[0].action.type, 'block');
  assert.equal(rules[1].action.type, 'allow');
  assert.ok(rules[1].priority > rules[0].priority);
  assert.ok(rules[1].condition.requestDomains.includes('notion.so'));
  assert.ok(rules[1].condition.requestDomains.includes('localhost'));
  assert.equal(violates(p, 'https://www.notion.so/page'), false);
  assert.equal(violates(p, 'https://youtube.com/'), true);
  assert.equal(violates(p, 'http://localhost:3000/'), false);
});

test('loopback exemptions override blocklists and allowlists, including subdomains', () => {
  for (const mode of ['block', 'allow']) {
    const policy = { active: true, mode, sites: ['localhost', '127.0.0.1', '0.0.0.0', 'vigil.localhost'] };
    const [rule] = buildRules(policy);
    for (const domain of policy.sites) {
      assert.equal(violates(policy, `http://${domain}:5610/`), false);
      assert.ok(rule.condition.excludedRequestDomains.includes(domain));
    }
    assert.equal(violates(policy, 'http://dev.localhost:3000'), false);
  }
});
test('domain normalization is consistent and does not match suffix lookalikes', () => {
  const p = { active: true, mode: 'block', sites: [' YouTube.COM. ', 'youtube.com', 'https://bad.com', '*.bad.com'] };
  assert.deepEqual(buildRules(p)[0].condition.requestDomains, ['youtube.com']);
  assert.equal(violates(p, 'https://music.youtube.com./'), true);
  assert.equal(violates(p, 'https://youtube.com.evil.test/'), false);
});
test('engine rule types are explicit and Safari avoids unsupported csp_report', () => {
  const p = { active: true, mode: 'allow', sites: [] };
  for (const engine of ['chromium', 'firefox', 'safari']) {
    const types = buildRules(p, engine)[0].condition.resourceTypes;
    assert.ok(types.includes('main_frame'));
    assert.equal(types.includes('csp_report'), engine !== 'safari');
  }
});
test('missing sites and internal URLs never throw during tab sweeps', () => {
  assert.equal(violates({ active: true }, 'https://example.com'), false);
  for (const url of ['about:blank', 'file:///tmp/file', 'moz-extension://id/page', 'safari-web-extension://id/page', 'edge://settings', 'invalid']) {
    assert.equal(violates({ active: true, mode: 'allow', sites: [] }, url), false);
  }
});
