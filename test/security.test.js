import test from 'node:test';
import assert from 'node:assert/strict';
import { useTempDataDir } from './helpers.js';

useTempDataDir();
// Keep the chat limiter out of the way here; it has its own suite.
process.env.CHAT_RATE_LIMIT_PER_MINUTE = '1000';
// Small caps so the pruning logic is observable in a test.
process.env.CHAT_MAX_TURNS = '4';
process.env.CHAT_MAX_CONVERSATIONS = '3';

const { default: server } = await import('../src/server.js');
const { collections } = await import('../src/store.js');

let baseUrl;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
});

async function postJson(path, payload, { raw = null } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ?? JSON.stringify(payload ?? {}),
  });
  const text = await response.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body };
}

collections.properties.insert({
  id: 'prop_a',
  name: 'Seaside Flat',
  checkInTime: '15:00',
  checkOutTime: '11:00',
  cleaningFee: 80,
  petPolicy: 'no_pets',
});

test('a request body over the size cap is rejected with 413', async () => {
  const huge = JSON.stringify({ propertyId: 'prop_a', message: 'x'.repeat(300 * 1024) });
  const { status, body } = await postJson('/api/chat', null, { raw: huge });
  assert.equal(status, 413);
  assert.equal(body.error, 'payload_too_large');
});

test('the body cap applies to admin routes as well', async () => {
  const huge = JSON.stringify({ question: 'q', answer: 'y'.repeat(300 * 1024) });
  const { status, body } = await postJson('/api/knowledge', null, { raw: huge });
  assert.equal(status, 413);
  assert.equal(body.error, 'payload_too_large');
});

test('a body just under the cap is still accepted', async () => {
  const message = 'wifi password '.repeat(1000);
  const { status } = await postJson('/api/chat', { propertyId: 'prop_a', message });
  assert.equal(status, 200);
});

test('overlapping bookings are rejected with 409', async () => {
  const first = await postJson('/api/bookings', {
    propertyId: 'prop_a',
    guestName: 'First Guest',
    checkIn: '2026-12-22',
    checkOut: '2026-12-23',
  });
  assert.equal(first.status, 201);

  const clash = await postJson('/api/bookings', {
    propertyId: 'prop_a',
    guestName: 'Second Guest',
    checkIn: '2026-12-22',
    checkOut: '2026-12-25',
  });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error, 'booking_conflict');
  assert.ok(Array.isArray(clash.body.conflicts));
  assert.equal(clash.body.conflicts.length, 1);

  // The conflicting booking was not stored.
  const stored = collections.bookings.all();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].guestName, 'First Guest');
});

test('a non-overlapping booking is still accepted', async () => {
  const ok = await postJson('/api/bookings', {
    propertyId: 'prop_a',
    guestName: 'Third Guest',
    checkIn: '2026-12-23',
    checkOut: '2026-12-26',
  });
  assert.equal(ok.status, 201);
});

test('an explicit override allows a double booking', async () => {
  const forced = await postJson('/api/bookings', {
    propertyId: 'prop_a',
    guestName: 'Override Guest',
    checkIn: '2026-12-22',
    checkOut: '2026-12-25',
    override: true,
  });
  assert.equal(forced.status, 201);
});

test('an invalid date range is rejected with 400', async () => {
  const bad = await postJson('/api/bookings', {
    propertyId: 'prop_a',
    guestName: 'Backwards Guest',
    checkIn: '2026-12-25',
    checkOut: '2026-12-22',
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_date_range');
});

test('a conversation keeps only the newest turns', async () => {
  const first = await postJson('/api/chat', { propertyId: 'prop_a', message: 'one', conversationId: 'conv_turns' });
  assert.equal(first.status, 200);
  const conversationId = first.body.conversationId;

  for (const message of ['two', 'three', 'four']) {
    const res = await postJson('/api/chat', { propertyId: 'prop_a', message, conversationId });
    assert.equal(res.status, 200);
  }

  const conversation = collections.conversations.byId(conversationId);
  assert.ok(conversation);
  assert.ok(conversation.turns.length <= 4, `expected at most 4 turns, got ${conversation.turns.length}`);
});

test('the conversation collection is pruned when it grows too large', async () => {
  for (let i = 0; i < 6; i += 1) {
    const res = await postJson('/api/chat', { propertyId: 'prop_a', message: `hello ${i}`, conversationId: `conv_${i}` });
    assert.equal(res.status, 200);
  }
  const all = collections.conversations.all();
  assert.ok(all.length <= 3, `expected at most 3 conversations, got ${all.length}`);
});
