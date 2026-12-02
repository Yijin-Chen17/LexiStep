import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSmtpSender } from '../server/mail.js';

test('SMTP sends registration, binding and recovery codes through configured transport', async () => {
  const sent = []; let options;
  const sender = createSmtpSender({ host: 'smtp.example.test', port: 465, secure: true, user: 'study@example.test', pass: 'test-code', from: '' }, input => { options = input; return { sendMail: async mail => sent.push(mail) }; });
  for (const purpose of ['register', 'bind', 'reset']) await sender('reader@example.test', '123456', purpose);
  assert.equal(options.auth.pass, 'test-code');
  assert.equal(options.secure, true);
  assert.equal(sent.length, 3);
  assert.equal(sent[0].from, 'study@example.test');
  assert.equal(sent[0].to, 'reader@example.test');
  assert.match(sent[0].text, /123456/);
  assert.match(sent[2].subject, /密码重置/);
  assert.equal(createSmtpSender({ pass: '' }), undefined);
  assert.throws(() => createSmtpSender({ pass: 'code' }), /SMTP/);
});
