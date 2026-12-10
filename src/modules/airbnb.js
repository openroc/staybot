import crypto from 'node:crypto';
import { collections } from '../store.js';
import config from '../config.js';
import { handleGuestMessage } from './chatbot.js';
import { nowIso, uid } from '../util.js';

/**
 * Airbnb message centre.
 *
 * Two supported modes:
 *  - mock    : a local sample inbox so the whole flow can be exercised offline
 *  - webhook : inbound events are POSTed to /api/webhooks/airbnb (HMAC verified)
 *
 * Sending is deliberately host-gated: the bot drafts, the host approves, and only
 * clearly low-risk FAQ answers can be auto-sent when AIRBNB_AUTOSEND_ENABLED=true.
 */

export const MOCK_THREADS = [
  {
    guestName: 'Maria Gonzalez',
    subject: 'Wifi password?',
    body: 'Hi! What is the wifi password for the apartment? We arrive tonight around 9pm.',
    propertyId: 'prop_seaside_2b',
    offsetMinutes: 240,
  },
  {
    guestName: 'Tom Berger',
    subject: 'Parking and late check-out',
    body: 'Is there free parking near the building? Also could we check out at 13:00 on Sunday?',
    propertyId: 'prop_seaside_2b',
    offsetMinutes: 95,
  },
  {
    guestName: 'Priya Raman',
    subject: 'Air conditioning not working',
    body: 'The air conditioning is not working and it is very hot. Could someone come and look at it today please?',
    propertyId: 'prop_city_loft',
    offsetMinutes: 30,
  },
  {
    guestName: 'Lucas Meyer',
    subject: 'Invoice for my stay',
    body: 'I would like the invoice for my stay and to know how much I still owe.',
    propertyId: 'prop_city_loft',
    offsetMinutes: 12,
  },
];

export function listMessages({ propertyId = null, status = null, needsHost = null } = {}) {
  return collections.messages
    .all()
    .filter((message) => !propertyId || message.propertyId === propertyId)
    .filter((message) => !status || message.status === status)
    .filter((message) => (needsHost === null ? true : Boolean(message.needsHost) === needsHost))
    .sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')));
}

export function getMessage(id) {
  return collections.messages.byId(id);
}

function threadIdFor(listingId, guestName) {
  return `th_${crypto.createHash('sha1').update(`${listingId}|${guestName}`).digest('hex').slice(0, 12)}`;
}

/**
 * Pull new messages. In mock mode the sample inbox is seeded once.
 */
export function syncInbox() {
  if (config.airbnb.mode !== 'mock') {
    return { mode: config.airbnb.mode, imported: 0, messages: [] };
  }

  const existing = collections.messages.all();
  const created = [];

  for (const thread of MOCK_THREADS) {
    const threadId = threadIdFor(thread.propertyId, thread.guestName);
    if (existing.some((message) => message.threadId === threadId)) continue;

    const receivedAt = new Date(Date.now() - thread.offsetMinutes * 60000).toISOString();
    created.push(
      collections.messages.insert({
        threadId,
        listingId: thread.propertyId,
        propertyId: thread.propertyId,
        guestName: thread.guestName,
        direction: 'inbound',
        subject: thread.subject,
        body: thread.body,
        receivedAt,
        status: 'new',
        aiReply: null,
        intent: null,
        confidence: null,
        needsHost: false,
        autoSendEligible: false,
        source: 'mock',
      }),
    );
  }

  return { mode: config.airbnb.mode, imported: created.length, messages: created };
}

/**
 * Create an AI draft for an inbound message. Never sends anything.
 */
export async function draftReply(messageId, { actor = 'bot' } = {}) {
  const message = getMessage(messageId);
  if (!message) return null;

  const result = await handleGuestMessage({
    propertyId: message.propertyId,
    message: message.body,
    guestName: message.guestName,
    channel: 'airbnb',
    source: `airbnb:${message.threadId}`,
    language: message.language || null,
  });

  const autoSendEligible =
    !result.needsHost &&
    !result.escalate &&
    !config.bot.neverAutoSend.includes(result.intent) &&
    result.confidence >= config.bot.autoSendMinScore;

  const updated = collections.messages.update(messageId, {
    aiReply: result.reply,
    intent: result.intent,
    confidence: result.confidence,
    conversationId: result.conversationId,
    needsHost: Boolean(result.needsHost || result.escalate),
    escalate: Boolean(result.escalate),
    autoSendEligible,
    status: result.needsHost || result.escalate ? 'escalated' : 'drafted',
    draftedBy: actor,
    draftedAt: nowIso(),
  });

  return updated;
}

/**
 * Draft a reply for every unanswered inbound message.
 */
export async function draftAllPending({ limit = 50 } = {}) {
  const pending = listMessages({ status: 'new' }).slice(0, limit);
  const drafted = [];
  for (const message of pending) {
    const result = await draftReply(message.id);
    if (result) drafted.push(result);
  }
  return drafted;
}

/**
 * Send a prepared reply. In mock mode this records the outbound message only.
 */
export function sendMessage(messageId, { actor = 'host' } = {}) {
  const message = getMessage(messageId);
  if (!message) return null;
  if (!message.aiReply) return { error: 'no_draft', message };

  const outbound = collections.messages.insert({
    threadId: message.threadId,
    listingId: message.listingId,
    propertyId: message.propertyId,
    guestName: message.guestName,
    direction: 'outbound',
    subject: message.subject ? `Re: ${message.subject}` : 'Your message',
    body: message.aiReply,
    receivedAt: nowIso(),
    status: 'sent',
    aiReply: message.aiReply,
    intent: message.intent,
    confidence: message.confidence,
    needsHost: false,
    autoSendEligible: false,
    sentBy: actor,
    source: config.airbnb.mode,
    replyTo: message.id,
  });

  const updated = collections.messages.update(messageId, {
    status: 'replied',
    sentAt: nowIso(),
    sentBy: actor,
  });

  return { message: updated, outbound };
}

/**
 * Auto-send only what the guardrails allow.
 */
export async function autoSendEligible() {
  if (!autoSendEnabled()) {
    return {
      enabled: false,
      sent: [],
      skipped: [],
      reason: config.bot.autoSendEnabled
        ? 'AIRBNB_AUTOSEND_ENABLED is off'
        : 'BOT_AUTOSEND_ENABLED (master switch) is off',
    };
  }
  const candidates = listMessages({ status: 'drafted' }).filter((message) => message.autoSendEligible);
  const sent = [];
  for (const message of candidates) {
    const result = sendMessage(message.id, { actor: 'bot-auto' });
    if (result && !result.error) sent.push(result.outbound);
  }
  return { enabled: true, sent };
}

/**
 * A webhook secret must be configured before the inbound endpoint accepts
 * anything. Without a secret we deny by default (see verifyWebhookSignature).
 */
export function webhookConfigured() {
  return Boolean(config.airbnb.webhookSecret);
}

/**
 * Unattended sending needs BOTH switches:
 *  - BOT_AUTOSEND_ENABLED  : master switch for the whole bot
 *  - AIRBNB_AUTOSEND_ENABLED: enables it for the Airbnb channel
 */
export function autoSendEnabled() {
  return Boolean(config.bot.autoSendEnabled && config.airbnb.autoSendEnabled);
}

export function verifyWebhookSignature(rawBody, signature) {
  // Deny by default: an unconfigured webhook must never accept traffic.
  if (!config.airbnb.webhookSecret) return false;
  if (!signature) return false;
  const expected = crypto
    .createHmac('sha256', config.airbnb.webhookSecret)
    .update(rawBody)
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Ingest an inbound Airbnb event (webhook mode).
 */
export function ingestInbound({ threadId, listingId, propertyId, guestName, subject, body, receivedAt, bookingId }) {
  const thread = threadId || threadIdFor(listingId || propertyId, guestName || 'Guest');
  const message = collections.messages.insert({
    threadId: thread,
    listingId: listingId || propertyId,
    propertyId: propertyId || listingId,
    guestName: guestName || 'Guest',
    direction: 'inbound',
    subject: subject || '',
    body: body || '',
    receivedAt: receivedAt || nowIso(),
    status: 'new',
    aiReply: null,
    needsHost: false,
    autoSendEligible: false,
    bookingId: bookingId || null,
    source: 'webhook',
  });
  return message;
}

export function inboxStats() {
  const messages = collections.messages.all();
  return {
    total: messages.length,
    new: messages.filter((m) => m.status === 'new').length,
    drafted: messages.filter((m) => m.status === 'drafted').length,
    escalated: messages.filter((m) => m.status === 'escalated').length,
    replied: messages.filter((m) => m.status === 'replied').length,
    needsHost: messages.filter((m) => m.needsHost).length,
    autoSendEligible: messages.filter((m) => m.autoSendEligible).length,
  };
}

export { uid };
