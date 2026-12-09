import { collections } from '../store.js';
import config from '../config.js';
import { detectIntent, detectSentiment } from '../nlu.js';
import { searchKnowledge, buildContext } from '../retrieval.js';
import { answerWithContext, llmConfigured } from '../llm.js';
import { nowIso, truncate, uid } from '../util.js';
import { isAvailable, listBookings, scheduleSummary, suggestTurnoverSlots, blockedRanges } from './scheduling.js';
import { accountSummary, listInvoices, listReminders, generateReminders } from './accounting.js';

const EMERGENCY_REPLY = [
  'I am very sorry - this sounds urgent. I have flagged this for the host to contact you right away.',
  'If anyone is in immediate danger please call the local emergency number now.',
  'If you are able to, tell me what is happening (for example: no heating, water leak, lock broken) and I will keep the message with the host.',
].join(' ');

const HOST_ESCALATION_REPLY = [
  'Thanks for the details - I have passed this to the host so they can confirm and reply to you directly.',
  'Someone will get back to you shortly.',
].join(' ');

function propertyOf(propertyId) {
  return collections.properties.byId(propertyId);
}

function findBooking({ bookingId, confirmationCode, guestName }) {
  const bookings = collections.bookings.all();
  if (bookingId) return bookings.find((b) => b.id === bookingId || b.confirmationCode === bookingId) || null;
  if (confirmationCode) return bookings.find((b) => b.confirmationCode === confirmationCode) || null;
  if (guestName) {
    const needle = String(guestName).toLowerCase();
    return bookings.find((b) => (b.guestName || '').toLowerCase().includes(needle)) || null;
  }
  return null;
}

function answerAvailability({ propertyId, entities }) {
  const property = propertyOf(propertyId);
  const name = property?.name || propertyId;
  const date = entities.date;
  if (!date) {
    const blocked = blockedRanges(propertyId).slice(0, 5);
    return {
      reply: [
        `Happy to check ${name} for you. Which dates are you thinking of? (Please send check-in and check-out dates.)`,
        blocked.length ? `The next booked dates are: ${blocked.map((b) => `${b.from} to ${b.to}`).join('; ')}.` : '',
      ].filter(Boolean).join(' '),
      sources: [],
      handledBy: 'availability',
      needsHost: false,
      escalate: false,
    };
  }

  const checkIn = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
  if (!checkIn) {
    return {
      reply: `Sure - could you give me the exact check-in date (format YYYY-MM-DD)? Then I can confirm whether ${name} is free.`,
      sources: [],
      handledBy: 'availability',
      needsHost: false,
      escalate: false,
    };
  }

  const checkOut = entities.checkOut || null;
  const free = isAvailable(propertyId, checkIn, checkOut || checkIn);
  return {
    reply: free
      ? `Good news - ${name} is available from ${checkIn}. How many nights and how many guests? I can check the rest and pass it to the host for confirmation.`
      : `Unfortunately ${name} is already booked for ${checkIn}. If you tell me your full date range I can suggest the closest available option.`,
    sources: [],
    handledBy: 'availability',
    needsHost: false,
    escalate: false,
  };
}

function answerBookingStatus({ bookingId, confirmationCode, guestName }) {
  const booking = findBooking({ bookingId, confirmationCode, guestName });
  if (!booking) {
    return {
      reply: 'I could not find a booking with those details. Could you share your confirmation code, or the email address you booked with?',
      sources: [],
      handledBy: 'booking_status',
      needsHost: true,
      escalate: false,
    };
  }
  return {
    reply: [
      `I found your booking at ${propertyOf(booking.propertyId)?.name || booking.propertyId}.`,
      `Check-in ${booking.checkIn}, check-out ${booking.checkOut}, ${booking.guests || 1} guest(s), confirmation ${booking.confirmationCode}.`,
      booking.status === 'confirmed' ? 'It is confirmed.' : `Current status: ${booking.status}.`,
    ].join(' '),
    sources: [],
    handledBy: 'booking_status',
    needsHost: false,
    escalate: false,
  };
}

function answerPayment({ bookingId, confirmationCode, guestName }) {
  const booking = findBooking({ bookingId, confirmationCode, guestName });
  const invoices = listInvoices({ guestName: booking?.guestName || guestName });
  const invoice = booking
    ? invoices.find((inv) => inv.bookingId === booking.id) || invoices[0]
    : invoices[0];

  if (!invoice) {
    return {
      reply: 'I cannot see an open balance on your booking right now. Could you send your confirmation code so I can check the exact booking?',
      sources: [],
      handledBy: 'payment_request',
      needsHost: true,
      escalate: false,
    };
  }

  return {
    reply: [
      `The outstanding balance on your stay is ${invoice.currency || config.accounting.currency} ${invoice.balance.toFixed(2)}`,
      invoice.dueDate ? `(due ${invoice.dueDate})` : '',
      '.',
      'The payment link is included in your booking receipt - or reply here and the host will resend it right away.',
    ].join(' ').replace(/\s+/g, ' '),
    sources: [],
    handledBy: 'payment_request',
    needsHost: invoice.balance > 0,
    escalate: false,
  };
}

function answerAccountingFollowup() {
  const summary = accountSummary();
  const reminders = listReminders({ status: 'draft' });
  return {
    reply: [
      `Accounting follow-up: ${summary.totals.outstanding.toFixed(2)} ${summary.currency} outstanding in total,`,
      `of which ${summary.totals.overdue.toFixed(2)} ${summary.currency} is overdue across ${summary.overdueInvoices.length} invoice(s).`,
      `${reminders.length} reminder draft(s) are waiting for review.`,
    ].join(' '),
    sources: [],
    handledBy: 'accounting',
    needsHost: false,
    escalate: false,
    data: { summary, reminders: reminders.length },
  };
}

function answerScheduling({ bookingId }) {
  const summary = scheduleSummary();
  const conflicts = summary.conflicts;
  const suggestions = bookingId ? suggestTurnoverSlots({ propertyId: null, bookingId }) : [];
  return {
    reply: [
      `Scheduling: ${summary.totals.openTasks} open task(s), ${summary.totals.conflicts} conflict(s) need attention.`,
      conflicts.length ? `First issue: ${conflicts[0].message}` : 'No conflicts detected.',
      suggestions.length ? `Next free turnover window: ${suggestions.find((s) => s.available)?.start || 'none'}` : '',
    ].filter(Boolean).join(' '),
    sources: [],
    handledBy: 'scheduling',
    needsHost: false,
    escalate: false,
    data: { summary, suggestions },
  };
}

function greetingReply({ language }) {
  return language === 'zh'
    ? '你好！我是这里的 AI 管家。关于入住、WiFi、停车、清洁、退房或周边交通的问题都可以问我。需要我帮你查点什么？'
    : 'Hi! I am the AI concierge for this property. I can help with check-in, WiFi, parking, cleaning, check-out, house rules and local tips. What do you need?';
}

function fallbackReply({ language, propertyName }) {
  return language === 'zh'
    ? `这个问题我需要向房东确认，已经帮你转达了。${propertyName} 的团队会尽快回复你。`
    : `I want to give you an accurate answer, so I have passed this to the host. The ${propertyName} team will get back to you shortly.`;
}

/**
 * Core guest-facing engine. Returns a structured result and persists the turn.
 */
export async function handleGuestMessage({
  propertyId = 'default',
  message,
  guestName = 'Guest',
  conversationId = null,
  channel = 'web',
  language = null,
  bookingId = null,
  source = 'web',
}) {
  const text = String(message || '').trim();
  const property = propertyOf(propertyId);
  const propertyName = property?.name || propertyId;
  const detected = detectIntent(text);
  const sentiment = detectSentiment(text);
  const lang = language || detected.entities.language || config.bot.defaultLanguage;

  let conversation = conversationId ? collections.conversations.byId(conversationId) : null;
  if (!conversation) {
    conversation = collections.conversations.insert({
      propertyId,
      guestName,
      channel,
      source,
      bookingId,
      status: 'open',
      turns: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    });
  }

  const base = {
    conversationId: conversation.id,
    intent: detected.intent,
    confidence: detected.confidence,
    sentiment,
    language: lang,
    escalate: false,
    needsHost: false,
    sources: [],
    handledBy: 'knowledge',
    propertyId,
  };

  let result;

  if (!text) {
    result = { ...base, reply: 'Could you type your question? I am happy to help.', handledBy: 'empty' };
  } else if (detected.intent === 'emergency') {
    result = { ...base, reply: EMERGENCY_REPLY, escalate: true, needsHost: true, handledBy: 'safety' };
  } else if (detected.intent === 'accounting_followup') {
    result = { ...base, ...answerAccountingFollowup() };
  } else if (detected.intent === 'scheduling') {
    result = { ...base, ...answerScheduling({ bookingId }) };
  } else if (detected.intent === 'availability') {
    result = { ...base, ...answerAvailability({ propertyId, entities: detected.entities }) };
  } else if (detected.intent === 'booking_status') {
    result = { ...base, ...answerBookingStatus({ bookingId, confirmationCode: detected.entities.confirmationCode, guestName }) };
  } else if (detected.intent === 'payment_request') {
    result = { ...base, ...answerPayment({ bookingId, confirmationCode: detected.entities.confirmationCode, guestName }) };
  } else if (detected.intent === 'greeting') {
    result = { ...base, reply: greetingReply({ language: lang }), handledBy: 'greeting' };
  } else {
    const hits = searchKnowledge(text, { propertyId, intent: detected.intent, limit: 4 });
    const top = hits[0];

    if (top && top.score >= config.bot.faqMinScore) {
      result = {
        ...base,
        reply: top.answer,
        sources: hits.map((hit) => ({ question: hit.question, score: hit.score })),
        handledBy: 'knowledge-base',
        confidence: Math.max(detected.confidence, top.score),
      };
    } else if (llmConfigured()) {
      const llm = await answerWithContext({
        question: text,
        context: buildContext(hits),
        language: lang,
      });
      if (llm.ok && llm.text) {
        result = {
          ...base,
          reply: llm.text,
          sources: hits.map((hit) => ({ question: hit.question, score: hit.score })),
          handledBy: 'llm',
        };
      } else {
        result = { ...base, reply: fallbackReply({ language: lang, propertyName }), escalate: true, needsHost: true, handledBy: 'fallback' };
      }
    } else {
      result = { ...base, reply: fallbackReply({ language: lang, propertyName }), escalate: true, needsHost: true, handledBy: 'fallback' };
    }
  }

  // Guardrails: money, complaints and complaints-adjacent requests always need a human.
  if (config.bot.neverAutoSend.includes(detected.intent)) {
    result.needsHost = true;
    result.escalate = result.escalate || detected.intent !== 'payment_request';
    if (detected.intent === 'complaint' && !result.reply.includes('host')) {
      result.reply = `${result.reply} I have flagged this to the host for a personal reply.`;
    }
  }
  if (sentiment === 'negative') {
    result.escalate = true;
    result.needsHost = true;
  }

  collections.conversations.update(conversation.id, {
    turns: [
      ...(conversation.turns || []),
      {
        at: nowIso(),
        from: 'guest',
        text,
        intent: detected.intent,
        sentiment,
      },
      {
        at: nowIso(),
        from: 'bot',
        text: result.reply,
        handledBy: result.handledBy,
        escalate: result.escalate,
      },
    ],
    status: result.escalate ? 'escalated' : 'open',
    updatedAt: nowIso(),
  });

  return { ...result, reply: truncate(result.reply, 1200) };
}

export function listConversations({ propertyId = null, status = null } = {}) {
  return collections.conversations
    .all()
    .filter((conversation) => !propertyId || conversation.propertyId === propertyId)
    .filter((conversation) => !status || conversation.status === status)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export function runReminderSweep() {
  return generateReminders({ force: true });
}

export { listBookings };
