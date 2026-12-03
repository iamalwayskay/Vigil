import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_CONFIG } from '../shared/config.mjs'
const { connectSystemBridge, normalizeGuardConfig } = await import('../renderer/src/bridge.ts')

const config = () => structuredClone(DEFAULT_CONFIG)
function preload(value, save = async () => ({ ok: true })) {
  return new Proxy({ getState: async () => ({ config: value }), saveConfig: save }, { get(target, key) { return target[key] ?? (async () => ({})) } })
}

test('profile settings read the full persisted configuration without discarding schedules', async () => {
  const value = config()
  value.schedules = [{ id: 'morning', profileId: 'deep-work', days: [1], start: '09:00', end: '10:00', enabled: false }]
  const result = await connectSystemBridge(preload(value)).getConfig()
  assert.deepEqual(result, value)
  result.profiles[0].name = 'Changed draft'
  assert.equal(value.profiles[0].name, 'Deep Work')
})

test('profile settings validate before calling durable save and preserve backend errors', async () => {
  const calls = []
  const api = connectSystemBridge(preload(config(), async value => { calls.push(value); return { ok: true } }))
  const value = config(); value.profiles[0].apps = [{ proc: 'discord', mode: 'freeze' }]
  await api.saveConfig(value)
  assert.deepEqual(calls, [value])
  value.profiles[0].apps[0].proc = 'systemd'
  await assert.rejects(api.saveConfig(value), { code: 'INVALID_REQUEST' })
  assert.equal(calls.length, 1)
  await assert.rejects(connectSystemBridge(preload(config(), async () => ({ ok: false, errors: ['disk unavailable'] }))).saveConfig(config()), /disk unavailable/)
})

test('config bounds reject malformed names, lists and durations', () => {
  for (const change of [
    value => { value.profiles[0].name = '' },
    value => { value.profiles[0].apps = Array.from({ length: 501 }, () => ({ proc: 'discord', mode: 'kill' })) },
    value => { value.friction.holdSeconds = 601 },
    value => { value.profiles[0].sites = ['not a domain'] },
  ]) {
    const value = config(); change(value)
    assert.throws(() => normalizeGuardConfig(value), { code: 'INVALID_PRELOAD_RESPONSE' })
  }
})
