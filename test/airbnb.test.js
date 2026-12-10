import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, makeProperty } from './helpers.js';

const app = await loadApp();
const { airbnb, store } = app;

store.collections.properties.insert(makeProperty('prop_seaside_2b', { name: 'Seaside 2BR Apartment' }));
store.collections.properties.insert(makeProperty('prop_city_loft', { name: 'City Center Loft' }));
store.collections.knowledge.insert({
  id: 'k_wifi',
  propertyId: 'prop_seaside_2b',
  question: 'What is the wifi network and password at the Seaside apartment?',
  answer: 'Network: Seaside2BR - Password: seaside-guest-2026',
  tags: ['wifi', 'password'],
  intent: 'wifi',
});

test('mock inbox sync imports the sample threads once', () => {
  const first = airbnb.syncInbox();
  assert.ok(first.imported >= 3);
  const second = airbnb.syncInbox();
  assert.equal(second.imported, 0);
});

test('drafting produces a reply with intent and confidence, without sending', async () => {
  const message = airbnb.listMessages({ status: 'new' })[0];
  const drafted = await airbnb.draftReply(message.id);
  assert.ok(drafted.aiReply);
  assert.ok(drafted.intent);
  assert.ok(typeof drafted.confidence === 'number');
  assert.equal(drafted.sentAt, undefined);
});

test('sensitive threads are escalated and never auto-sendable', async () => {
  const message = airbnb.ingestInbound({
    threadId: 'th_complaint',
    listingId: 'prop_city_loft',
    propertyId: 'prop_city_loft',
    guestName: 'Angry Guest',
    subject: 'Complaint',
    body: 'This is unacceptable, I want a refund and to speak to the manager.',
  });

  const drafted = await airbnb.draftReply(message.id);
  assert.equal(drafted.needsHost, true);
  assert.equal(drafted.autoSendEligible, false);
  assert.equal(drafted.status, 'escalated');
});

test('sending a drafted message records an outbound copy', async () => {
  await airbnb.draftAllPending();
  const message = airbnb.listMessages({ status: 'drafted' })[0];
  assert.ok(message, 'expected at least one drafted message');
  const result = airbnb.sendMessage(message.id);
  assert.ok(result.outbound);
  assert.equal(result.outbound.direction, 'outbound');
  assert.equal(result.message.status, 'replied');
  assert.ok(result.message.sentAt);
});

test('auto-send stays disabled unless explicitly enabled', async () => {
  const result = await airbnb.autoSendEligible();
  assert.equal(result.enabled, false);
  assert.equal(result.sent.length, 0);
});

test('the channel switch alone does not enable auto-send - the master switch does', async () => {
  const { default: config } = await import('../src/config.js');
  const originalChannel = config.airbnb.autoSendEnabled;
  const originalMaster = config.bot.autoSendEnabled;
  config.airbnb.autoSendEnabled = true;
  config.bot.autoSendEnabled = false;
  try {
    assert.equal(airbnb.autoSendEnabled(), false);
    const result = await airbnb.autoSendEligible();
    assert.equal(result.enabled, false);
    assert.match(result.reason, /BOT_AUTOSEND_ENABLED/);
    assert.equal(result.sent.length, 0);
  } finally {
    config.airbnb.autoSendEnabled = originalChannel;
    config.bot.autoSendEnabled = originalMaster;
  }
});

test('auto-send runs when both switches are enabled', async () => {
  const { default: config } = await import('../src/config.js');
  const originalChannel = config.airbnb.autoSendEnabled;
  const originalMaster = config.bot.autoSendEnabled;
  config.airbnb.autoSendEnabled = true;
  config.bot.autoSendEnabled = true;
  try {
    assert.equal(airbnb.autoSendEnabled(), true);
    const result = await airbnb.autoSendEligible();
    assert.equal(result.enabled, true);
    assert.ok(Array.isArray(result.sent));
  } finally {
    config.airbnb.autoSendEnabled = originalChannel;
    config.bot.autoSendEnabled = originalMaster;
  }
});

test('inbox stats count messages by state', () => {
  const stats = airbnb.inboxStats();
  assert.ok(stats.total >= 4);
  assert.ok(stats.escalated >= 1);
  assert.ok(stats.replied >= 1);
});

test('webhook signature check rejects a bad signature when a secret is set', async () => {
  const { default: config } = await import('../src/config.js');
  const original = config.airbnb.webhookSecret;
  config.airbnb.webhookSecret = 'shhh';
  assert.equal(airbnb.verifyWebhookSignature('{}', 'wrong'), false);
  assert.equal(airbnb.verifyWebhookSignature('{}', undefined), false);
  config.airbnb.webhookSecret = original;
});
