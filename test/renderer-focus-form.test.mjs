import test from 'node:test'
import assert from 'node:assert/strict'
const { validateFocusStop } = await import('../renderer/src/system/SystemPages.tsx')

test('focus stop rejects missing phrase and short or blank reasons inline', () => {
  assert.deepEqual(validateFocusStop({ mode: 'phrase', phrase: 'keep the plan' }, '', ' '), {
    phrase: 'Enter the phrase shown above.', reason: 'Enter a reason with at least 4 characters.',
  })
})

test('focus phrase validation matches the backend whitespace and case rules', () => {
  assert.deepEqual(validateFocusStop({ mode: 'phrase', phrase: 'keep the plan' }, '  KEEP   THE PLAN  ', 'Plan changed'), {})
  assert.equal(validateFocusStop({ mode: 'phrase', phrase: 'keep the plan' }, 'a different phrase', 'Plan changed').phrase,
    'The phrase does not match. Check each word.')
})

test('hold and reason-only stops do not demand a phrase but keep the reason limit', () => {
  for (const mode of ['hold', 'none']) {
    assert.deepEqual(validateFocusStop({ mode, phrase: '' }, '', 'Plan changed'), {})
    assert.equal(validateFocusStop({ mode, phrase: '' }, '', 'x'.repeat(301)).reason,
      'Keep the reason to 300 characters.')
  }
})
