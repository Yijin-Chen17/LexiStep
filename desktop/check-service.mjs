import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startService } from './service.mjs';

test('desktop preserves the database and browser origin but rotates its private header on restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lexistep-service-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let cookie;
  const { origin, secret, close } = await startService(directory, directory);
  try {
    assert.equal((await fetch(origin + '/api/auth/me')).status, 403);
    const headers = { 'X-LexiStep-App': secret, 'Content-Type': 'application/json', origin };
    const body = JSON.stringify({ username: 'localtest', password: 'example' });
    const created = await fetch(origin + '/api/auth/register', { method: 'POST', headers, body });
    assert.equal(created.status, 201);
    cookie = created.headers.get('set-cookie').split(';')[0];
  } finally { close(); }
  const restart = await startService(directory, directory);
  try {
    assert.equal(restart.origin, origin);
    assert.notEqual(restart.secret, secret);
    const headers = { 'X-LexiStep-App': secret };
    assert.equal((await fetch(origin + '/api/auth/me', { headers })).status, 403);
    const response = await fetch(origin + '/api/auth/me', { headers: { 'X-LexiStep-App': restart.secret, cookie } });
    assert.equal((await response.json()).user.username, 'localtest');
  } finally { restart.close(); }
});
