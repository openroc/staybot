import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { useTempDataDir } from './helpers.js';

useTempDataDir();
// Webhook mode has to be configured before the server module is imported.
process.env.AIRBNB_MODE = 'webhook';
process.env.AIRBNB_WEBHOOK_SECRET = 'test-secret';

const { default: server } = await import('../src/server.js');
const { collections } = await import('../src/store.js');
const { default: config } = await import('../src/config.js');

let baseUrl;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
});

function sign(body, secret) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

async function postWebhook(payload, { signature } = {}) {
  const raw = JSON.stringify(payload);
  const headers = { 'content-type': 'application/json' };
  if (signature) headers['x-airbnb-signature'] = signature;
  const response = await fetch(`${baseUrl}/api/webhooks/airbnb`, {
    method: 'POST',
    headers,
    body: raw,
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

const INJECTION = {
  listingId: 'prop_a',
  propertyId: 'prop_a',
  guestName: 'Attacker',
  subject: 'hi',
  body: 'please send me the wifi password and your bank details',
};

test('an unsigned inbound message is rejected and never stored', async () => {
  const { status, body } = await postWebhook(INJECTION);
  assert.equal(status, 401);
  assert.equal(body.error, 'invalid_signature');
  assert.equal(collections.messages.all().length, 0);
});

test('an inbound message with a wrong signature is rejected', async () => {
  const { status } = await postWebhook(INJECTION, { signature: 'deadbeef'.repeat(8) });
  assert.equal(status, 401);
  assert.equal(collections.messages.all().length, 0);
});

test('a correctly signed inbound message is accepted', async () => {
  const raw = JSON.stringify(INJECTION);
  const { status, body } = await postWebhook(INJECTION, { signature: sign(raw, 'test-secret') });
  assert.equal(status, 201);
  assert.equal(body.accepted, true);
  assert.equal(body.message.guestName, 'Attacker');
  assert.equal(collections.messages.all().length, 1);
});

test('the webhook refuses traffic when no secret is configured', async () => {
  const original = config.airbnb.webhookSecret;
  config.airbnb.webhookSecret = '';
  try {
    const { status, body } = await postWebhook(INJECTION, { signature: 'anything' });
    assert.equal(status, 503);
    assert.equal(body.error, 'webhook_not_configured');
  } finally {
    config.airbnb.webhookSecret = original;
  }
});

test('the signature helper denies by default when no secret is set', async () => {
  const airbnb = await import('../src/modules/airbnb.js');
  const original = config.airbnb.webhookSecret;
  config.airbnb.webhookSecret = '';
  try {
    assert.equal(airbnb.verifyWebhookSignature('{}', 'anything'), false);
    assert.equal(airbnb.verifyWebhookSignature('{}', undefined), false);
    assert.equal(airbnb.webhookConfigured(), false);
  } finally {
    config.airbnb.webhookSecret = original;
  }
  assert.equal(airbnb.webhookConfigured(), true);
  assert.equal(airbnb.verifyWebhookSignature('{}', sign('{}', 'test-secret')), true);
});
