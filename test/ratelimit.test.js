import test from 'node:test';
import assert from 'node:assert/strict';
import { useTempDataDir } from './helpers.js';

useTempDataDir();
// Two chat turns per minute and per client IP.
process.env.CHAT_RATE_LIMIT_PER_MINUTE = '2';

const { default: server } = await import('../src/server.js');

let baseUrl;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
});

async function postJson(path, payload) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const text = await response.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
}

test('the public chat route is rate limited per client', async () => {
  const statuses = [];
  for (let i = 0; i < 5; i += 1) {
    const res = await postJson('/api/chat', { propertyId: 'prop_a', message: 'hello' });
    statuses.push(res.status);
  }

  assert.ok(statuses.includes(429), `expected a 429, got ${statuses.join(',')}`);
  const okCount = statuses.filter((status) => status === 200).length;
  assert.ok(okCount <= 2, `expected at most 2 accepted requests, got ${okCount}`);
});

test('a rate limited request explains when to retry', async () => {
  const res = await postJson('/api/chat', { propertyId: 'prop_a', message: 'hello' });
  assert.equal(res.status, 429);
  assert.equal(res.body.error, 'rate_limited');
  assert.ok(Number(res.body.retryAfterSeconds) > 0);
  assert.ok(Number(res.retryAfter) > 0);
});

test('admin routes are not rate limited by the chat limiter', async () => {
  for (let i = 0; i < 5; i += 1) {
    const res = await postJson('/api/knowledge', { question: `q${i}`, answer: 'a' });
    assert.equal(res.status, 201);
  }
});
