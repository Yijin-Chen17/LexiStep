import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesSearch } from '../client/src/app/account-list.ts';
import { matchesBook } from '../client/src/app/shared-ui.ts';
import { nicknameError, usernameError } from '../client/src/app/registration-feedback.ts';

test('registration and profile validation explain the same boundaries as the account API', () => {
  assert.equal(usernameError('  Study.1-A_  '), '');
  assert.equal(usernameError('a'.repeat(24)), '');
  assert.match(usernameError('a'.repeat(25)), /24/);
  assert.match(usernameError('AdMiN'), /保留/);
  for (const invalid of ['me', 'a b', '-reader', '名字']) assert.ok(usernameError(invalid));
  assert.equal(nicknameError(''), '');
  assert.equal(nicknameError('📚'.repeat(24)), '');
  assert.ok(nicknameError('词'.repeat(25)));
  assert.ok(nicknameError('test\u0000name'));
});

test('account search combines keywords across nickname, username and email', () => {
  assert.equal(matchesSearch(' 阅读  GRE ', 'greReader', '阅读', null), true);
  assert.equal(matchesSearch('reader 示例', 'reader', '昵称', 'name@示例.test'), true);
  assert.equal(matchesSearch('reader other', 'reader', '', null), false);
  assert.equal(matchesSearch(' ', 'reader', '', null), true);
});

test('catalogue filters combine normalized search with category and local availability', () => {
  const book = { name: 'ＧＲＥ   填空 01', kind: 'questions' };
  assert.equal(matchesBook(book, '填空 gre', 'questions', false), true);
  assert.equal(matchesBook(book, '填空 gre', 'vocabulary', false), false);
  assert.equal(matchesBook(book, 'gre', 'added', true), true);
  assert.equal(matchesBook(book, 'gre', 'added', false), false);
  assert.equal(matchesBook(book, 'GRE', 'available', true), false);
  assert.equal(matchesBook(book, 'gre', 'available', false), true);
  assert.equal(matchesBook(book, '阅读', 'all', true), false);
  assert.equal(matchesBook(book, '', 'gre', true), true);
  assert.equal(matchesBook({ ...book, kind: 'vocabulary' }, '', 'gre', true), false);
  const reading = { kind: 'questions', category: 'ielts-reading', name: '训练卷' };
  assert.equal(matchesBook(reading, '雅思 训练', 'ielts-reading', false), true);
  assert.equal(matchesBook(reading, '', 'ielts-listening', false), false);
});
