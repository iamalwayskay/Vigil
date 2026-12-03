import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldShowOnboarding, extensionGuidance } from '../renderer/src/shell/OnboardingDialog.tsx'

test('first run only opens for explicitly unconfigured users who have not dismissed it', () => {
  assert.equal(shouldShowOnboarding(false, null), true)
  assert.equal(shouldShowOnboarding(true, null), false)
  assert.equal(shouldShowOnboarding(undefined, null), false)
  assert.equal(shouldShowOnboarding(false, '1'), false)
})
test('extension guidance distinguishes operating systems', () => {
  assert.match(extensionGuidance('darwin'), /Safari Settings/)
  assert.match(extensionGuidance('Windows'), /Windows/)
  assert.match(extensionGuidance('linux'), /Linux/)
})
