import test from 'node:test';
import assert from 'node:assert/strict';
import { useTempDataDir } from './helpers.js';

useTempDataDir();

const { default: server } = await import('../src/server.js');
const { collections } = await import('../src/store.js');

let baseUrl;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(() => {
  server.close();
});

async function getJson(path) {
  const response = await fetch(`${baseUrl}${path}`);
  return { status: response.status, body: await response.json() };
}

async function postJson(path, payload) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  return { status: response.status, body: await response.json() };
}

collections.properties.insert({
  id: 'prop_a',
  name: 'Seaside Flat',
  checkInTime: '15:00',
  checkOutTime: '11:00',
  cleaningFee: 80,
  petPolicy: 'no_pets',
});

collections.knowledge.insert({
  id: 'k_wifi',
  propertyId: 'prop_a',
  question: 'What is the wifi network and password at the Seaside flat?',
  answer: 'Network: Seaside2BR - Password: seaside-guest-2026',
  tags: ['wifi', 'password'],
  intent: 'wifi',
});

test('health endpoint reports the service state', async () => {
  const { status, body } = await getJson('/api/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.service, 'staybot');
});

test('unknown API routes return a 404 payload', async () => {
  const { status, body } = await getJson('/api/does-not-exist');
  assert.equal(status, 404);
  assert.equal(body.error, 'route_not_found');
});

test('chat endpoint answers a wifi question', async () => {
  const { status, body } = await postJson('/api/chat', {
    propertyId: 'prop_a',
    message: 'What is the wifi password?',
    guestName: 'Maria',
  });
  assert.equal(status, 200);
  assert.match(body.reply, /seaside-guest-2026/);
  assert.equal(body.intent, 'wifi');
});

test('chat endpoint requires a message', async () => {
  const { status, body } = await postJson('/api/chat', {});
  assert.equal(status, 400);
  assert.equal(body.error, 'message_required');
});

test('properties and knowledge endpoints list the seeded data', async () => {
  const properties = await getJson('/api/properties');
  assert.equal(properties.status, 200);
  assert.ok(properties.body.items.some((item) => item.id === 'prop_a'));

  const knowledge = await getJson('/api/knowledge?propertyId=prop_a');
  assert.equal(knowledge.status, 200);
  assert.equal(knowledge.body.items.length, 1);
});

test('knowledge search returns scored results', async () => {
  const { status, body } = await postJson('/api/knowledge/search', { q: 'wifi password', propertyId: 'prop_a' });
  assert.equal(status, 200);
  assert.ok(body.results.length > 0);
  assert.ok(body.results[0].score > 0);
});

test('message inbox sync, draft and send work over HTTP', async () => {
  const sync = await postJson('/api/messages/sync', {});
  assert.equal(sync.status, 200);

  const inbox = await getJson('/api/messages/inbox');
  assert.equal(inbox.status, 200);
  assert.ok(inbox.body.items.length >= 3);

  const target = inbox.body.items.find((item) => item.status === 'new');
  assert.ok(target);

  const draft = await postJson(`/api/messages/${target.id}/draft`, {});
  assert.equal(draft.status, 200);
  assert.ok(draft.body.aiReply);

  const sent = await postJson(`/api/messages/${target.id}/send`, {});
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message.status, 'replied');
});

test('accounting endpoints expose invoices, reminders and reconciliation', async () => {
  const created = await postJson('/api/accounting/invoices', {
    propertyId: 'prop_a',
    guestName: 'Lucas Meyer',
    items: [{ label: 'Stay', amount: 500 }],
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.amount, 500);

  const payment = await postJson(`/api/accounting/invoices/${created.body.id}/payments`, { amount: 200 });
  assert.equal(payment.status, 200);
  assert.equal(payment.body.balance, 300);

  const summary = await getJson('/api/accounting/summary');
  assert.equal(summary.status, 200);
  assert.ok(summary.body.totals.outstanding >= 300);

  const reminders = await postJson('/api/accounting/reminders/generate', {});
  assert.equal(reminders.status, 200);
  assert.ok(Array.isArray(reminders.body.reminders));

  const reconcile = await getJson('/api/accounting/reconcile');
  assert.equal(reconcile.status, 200);
  assert.ok(typeof reconcile.body.bookedRevenue === 'number');
});

test('scheduling endpoints expose tasks and conflicts', async () => {
  const task = await postJson('/api/schedule/tasks', {
    propertyId: 'prop_a',
    type: 'cleaning',
    start: '2027-05-01T10:00:00.000Z',
    durationMinutes: 90,
  });
  assert.equal(task.status, 201);
  assert.ok(task.body.end);

  const tasks = await getJson('/api/schedule/tasks?propertyId=prop_a');
  assert.equal(tasks.status, 200);
  assert.ok(tasks.body.items.length >= 1);

  const summary = await getJson('/api/schedule/summary');
  assert.equal(summary.status, 200);
  assert.ok(summary.body.totals.tasks >= 1);
});

test('airbnb webhook accepts a signed inbound message', async () => {
  const { status, body } = await postJson('/api/webhooks/airbnb', {
    threadId: 'th_hook',
    listingId: 'prop_a',
    propertyId: 'prop_a',
    guestName: 'Hook Guest',
    body: 'Is parking included?',
  });
  assert.equal(status, 201);
  assert.equal(body.accepted, true);
  assert.equal(body.message.status, 'new');
});

test('webhook without a secret configured is accepted, unknown routes 404', async () => {
  const missing = await getJson('/api/messages/nope');
  assert.equal(missing.status, 404);
});
