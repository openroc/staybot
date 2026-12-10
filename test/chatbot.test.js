import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, makeProperty } from './helpers.js';

const app = await loadApp();
const { chatbot, store, scheduling, accounting } = app;

function seed() {
  store.collections.properties.insert(makeProperty('prop_a', { name: 'Seaside Flat' }));
  store.collections.properties.insert(makeProperty('prop_b', { name: 'City Loft' }));
  store.collections.knowledge.insertMany([
    {
      id: 'k_wifi',
      propertyId: 'prop_a',
      question: 'What is the wifi network and password at the Seaside flat?',
      answer: 'Network: TestNet - Password: test-pass-123',
      tags: ['wifi', 'password'],
      intent: 'wifi',
    },
    {
      id: 'k_parking',
      propertyId: 'prop_a',
      question: 'Where can I park at the Seaside flat?',
      answer: 'One dedicated street spot (#12) is included in your stay.',
      tags: ['parking'],
      intent: 'parking',
    },
  ]);
}

seed();

test('answers a FAQ question from the knowledge base without an LLM', async () => {
  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_a',
    message: 'Hi, what is the wifi password?',
    guestName: 'Maria',
  });
  assert.equal(result.intent, 'wifi');
  assert.match(result.reply, /test-pass-123/);
  assert.equal(result.handledBy, 'knowledge-base');
  assert.equal(result.escalate, false);
  assert.ok(result.sources.length > 0);
});

test('escalates emergencies and flags them for a human', async () => {
  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_a',
    message: 'Emergency: there is a gas leak and smoke everywhere',
    guestName: 'Maria',
  });
  assert.equal(result.intent, 'emergency');
  assert.equal(result.escalate, true);
  assert.equal(result.needsHost, true);
});

test('refund requests always require the host', async () => {
  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_a',
    message: 'I want a refund, the room was dirty and unacceptable',
    guestName: 'Maria',
  });
  assert.ok(['refund', 'complaint'].includes(result.intent));
  assert.equal(result.needsHost, true);
});

test('unknown questions fall back to a host hand-off when no LLM is configured', async () => {
  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_a',
    message: 'Do you sell hand-written postcards from the 1920s?',
    guestName: 'Maria',
  });
  assert.equal(result.handledBy, 'fallback');
  assert.equal(result.needsHost, true);
});

test('answers availability questions from live booking data', async () => {
  scheduling.makeBooking({
    propertyId: 'prop_b',
    guestName: 'Tom',
    checkIn: '2026-12-20',
    checkOut: '2026-12-24',
    guests: 2,
    total: 500,
  });

  const busy = await chatbot.handleGuestMessage({
    propertyId: 'prop_b',
    message: 'Is the apartment available on 2026-12-21?',
    guestName: 'Tom',
  });
  assert.equal(busy.intent, 'availability');
  assert.match(busy.reply, /already booked/i);

  // A single date can only answer for that night, so the bot asks for the
  // check-out date instead of claiming the whole stay is free.
  const free = await chatbot.handleGuestMessage({
    propertyId: 'prop_b',
    message: 'Is the apartment available on 2026-12-26?',
    guestName: 'Tom',
  });
  assert.equal(free.intent, 'availability');
  assert.match(free.reply, /free/i);
  assert.match(free.reply, /check-out/i);
});

test('a date range is answered from the whole range, not the first date', async () => {
  store.collections.properties.insert(makeProperty('prop_c', { name: 'Harbour Flat' }));
  scheduling.makeBooking({
    propertyId: 'prop_c',
    guestName: 'Overlap Guest',
    checkIn: '2026-12-22',
    checkOut: '2026-12-23',
  });

  const clash = await chatbot.handleGuestMessage({
    propertyId: 'prop_c',
    message: 'Is the apartment available from 2026-12-21 to 2026-12-23?',
    guestName: 'New Guest',
  });
  assert.equal(clash.intent, 'availability');
  assert.match(clash.reply, /not available/i);
  assert.doesNotMatch(clash.reply, /available from/i);

  const free = await chatbot.handleGuestMessage({
    propertyId: 'prop_c',
    message: 'Is the apartment available from 2026-12-24 to 2026-12-26?',
    guestName: 'New Guest',
  });
  assert.match(free.reply, /available from 2026-12-24 to 2026-12-26/i);
});

test('a single date inside a booked stay is reported as booked', async () => {
  store.collections.properties.insert(makeProperty('prop_d', { name: 'Old Town Flat' }));
  scheduling.makeBooking({
    propertyId: 'prop_d',
    guestName: 'Night Guest',
    checkIn: '2026-12-22',
    checkOut: '2026-12-24',
  });

  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_d',
    message: 'is it free on 2026-12-22?',
    guestName: 'New Guest',
  });
  assert.match(result.reply, /already booked/i);
});

test('answers a booking status question with booking details', async () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_b',
    guestName: 'Priya',
    checkIn: '2026-12-01',
    checkOut: '2026-12-04',
    guests: 1,
    total: 400,
  });

  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_b',
    message: 'Can you confirm my booking?',
    guestName: 'Priya',
    bookingId: booking.id,
  });
  assert.equal(result.intent, 'booking_status');
  assert.match(result.reply, /2026-12-01/);
});

test('payment questions report the outstanding balance and need a human', async () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_a',
    guestName: 'Lucas',
    checkIn: '2026-11-01',
    checkOut: '2026-11-05',
    guests: 2,
    total: 800,
  });
  accounting.createInvoice({
    propertyId: 'prop_a',
    bookingId: booking.id,
    guestName: 'Lucas',
    items: [{ label: 'Stay', amount: 800 }],
    dueDate: '2026-11-10',
  });

  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_a',
    message: 'How much do I still owe? Please send the invoice.',
    guestName: 'Lucas',
    bookingId: booking.id,
  });
  assert.equal(result.intent, 'payment_request');
  assert.match(result.reply, /800\.00/);
  assert.equal(result.needsHost, true);
});

test('host accounting questions return the follow-up summary', async () => {
  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_a',
    message: 'who owes me money right now?',
    guestName: 'Host',
    channel: 'admin',
  });
  assert.equal(result.intent, 'accounting_followup');
  assert.match(result.reply, /outstanding/i);
});

test('every turn is persisted in the conversation log', async () => {
  const result = await chatbot.handleGuestMessage({
    propertyId: 'prop_a',
    message: 'What is the wifi password?',
    guestName: 'Maria',
  });
  const conversation = store.collections.conversations.byId(result.conversationId);
  assert.ok(conversation);
  assert.equal(conversation.turns.length, 2);
  assert.equal(conversation.turns[0].from, 'guest');
  assert.equal(conversation.turns[1].from, 'bot');
});
