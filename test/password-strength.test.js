import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPasswordStrength } from '../client/src/app/password-strength.ts';

test('password strength provides advisory levels for short, repeated and mixed passwords', () => {
  assert.equal(getPasswordStrength('a'), 'low');
  assert.equal(getPasswordStrength('abcabcabcabc'), 'low');
  assert.equal(getPasswordStrength('reading123'), 'medium');
  assert.equal(getPasswordStrength('Read-more!2026'), 'high');
});
