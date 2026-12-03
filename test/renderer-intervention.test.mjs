import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const intervention = await import('../renderer/src/system/Intervention.tsx').catch(() => ({}))

test('blocked-app intervention offers a visible five-minute recovery action', () => {
  assert.equal(typeof intervention.InterventionPrompt, 'function')
  const html = renderToStaticMarkup(React.createElement(intervention.InterventionPrompt, {
    value: {
      proc: 'discord', profile: 'Deep Work', until: 2_000,
      mode: 'phrase', holdSeconds: 60,
    },
    bridge: {},
    onDismiss: () => {},
  }))
  assert.match(html, /discord/)
  assert.match(html, /Deep Work/)
  assert.match(html, /Use for 5 minutes/)
  assert.match(html, /Back to focus/)
})
