import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from './config.js';
import { collections, initDb } from './store.js';
import { nowIso } from './util.js';
import { handleGuestMessage, listConversations, runReminderSweep } from './modules/chatbot.js';
import {
  createTask, detectConflicts, generateTurnoverTasks, listBookings, listTasks,
  makeBooking, scheduleSummary, suggestTurnoverSlots, updateTask,
} from './modules/scheduling.js';
import {
  accountSummary, addPayment, createInvoice, generateReminders, listInvoices,
  listReminders, markReminderSent, reconcile,
} from './modules/accounting.js';
import {
  autoSendEligible, autoSendEnabled, draftAllPending, draftReply, getMessage, ingestInbound,
  inboxStats, listMessages, sendMessage, syncInbox, verifyWebhookSignature, webhookConfigured,
} from './modules/airbnb.js';
import { searchKnowledge } from './retrieval.js';

initDb();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

/**
 * Error carrying an HTTP status, so route handlers can reject a request
 * (e.g. an oversized body) without killing the process.
 */
class HttpError extends Error {
  constructor(status, code, detail) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

async function readBody(req, { limit = config.server.maxBodyBytes } = {}) {
  const chunks = [];
  let size = 0;
  let overflow = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      // Stop buffering, keep draining so the client still receives a clean 413.
      overflow = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  if (overflow) {
    throw new HttpError(413, 'payload_too_large', `request body exceeds ${limit} bytes`);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return { raw, data: {} };
  try {
    return { raw, data: JSON.parse(raw) };
  } catch {
    return { raw, data: {} };
  }
}

/**
 * Tiny in-memory fixed-window rate limiter, used for the public chat route.
 */
const rateBuckets = new Map();

function rateLimit(key, limit, windowMs = 60000) {
  const now = Date.now();
  if (rateBuckets.size > 10000) {
    for (const [bucketKey, bucket] of rateBuckets) {
      if (bucket.resetAt <= now) rateBuckets.delete(bucketKey);
    }
  }
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  return {
    allowed: bucket.count <= limit,
    remaining: Math.max(0, limit - bucket.count),
    resetAt: bucket.resetAt,
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

function authorized(req, url) {
  if (!config.admin.token) return true;
  const header = req.headers['x-admin-token'];
  const query = url.searchParams.get('token');
  return header === config.admin.token || query === config.admin.token;
}

const routes = [];
function route(method, pattern, handler, { publicRoute = false } = {}) {
  routes.push({ method, pattern, handler, publicRoute });
}

// ---------- health & meta ----------
route('GET', '/api/health', async (req, res) => {
  sendJson(res, 200, {
    ok: true,
    service: 'staybot',
    time: nowIso(),
    llm: { provider: config.llm.provider, model: config.llm.model, configured: config.llm.provider !== 'none' },
    airbnb: {
      mode: config.airbnb.mode,
      autoSend: autoSendEnabled(),
      autoSendMaster: config.bot.autoSendEnabled,
      autoSendChannel: config.airbnb.autoSendEnabled,
      webhookConfigured: webhookConfigured(),
    },
  });
}, { publicRoute: true });

route('GET', '/api/stats', async (req, res) => {
  const accounting = accountSummary();
  const schedule = scheduleSummary();
  sendJson(res, 200, {
    generatedAt: nowIso(),
    accounting: accounting.totals,
    schedule: schedule.totals,
    inbox: inboxStats(),
    properties: collections.properties.all().length,
    conversations: collections.conversations.all().length,
  });
});

// ---------- properties ----------
route('GET', '/api/properties', async (req, res) => {
  sendJson(res, 200, { items: collections.properties.all() });
});

route('GET', '/api/properties/:id', async (req, res, params) => {
  const property = collections.properties.byId(params.id);
  if (!property) return sendJson(res, 404, { error: 'property_not_found' });
  sendJson(res, 200, property);
});

// ---------- knowledge ----------
route('GET', '/api/knowledge', async (req, res, params, url) => {
  const propertyId = url.searchParams.get('propertyId');
  const items = collections.knowledge
    .all()
    .filter((item) => !propertyId || item.propertyId === propertyId);
  sendJson(res, 200, { items });
});

route('POST', '/api/knowledge/search', async (req, res) => {
  const { data } = await readBody(req);
  const results = searchKnowledge(data.q || '', {
    propertyId: data.propertyId || null,
    intent: data.intent || null,
    limit: data.limit || 8,
  });
  sendJson(res, 200, { results });
});

route('POST', '/api/knowledge', async (req, res) => {
  const { data } = await readBody(req);
  if (!data.question || !data.answer) return sendJson(res, 400, { error: 'question_and_answer_required' });
  const payload = {
    propertyId: data.propertyId || 'global',
    question: data.question,
    answer: data.answer,
    tags: data.tags || [],
    intent: data.intent || null,
    pinned: Boolean(data.pinned),
  };
  if (data.id) {
    const updated = collections.knowledge.update(data.id, payload);
    if (!updated) return sendJson(res, 404, { error: 'not_found' });
    return sendJson(res, 200, updated);
  }
  sendJson(res, 201, collections.knowledge.insert(payload));
});

// ---------- chatbot ----------
route('POST', '/api/chat', async (req, res, params, url) => {
  // The guest chat endpoint stays public by default, but an operator can lock
  // it down with CHAT_REQUIRE_TOKEN=1.
  if (config.chat.requireToken && !authorized(req, url)) {
    return sendJson(res, 401, { error: 'unauthorized', hint: 'pass x-admin-token header or ?token=' });
  }

  const limit = config.chat.rateLimitPerMinute;
  if (Number.isFinite(limit) && limit > 0) {
    const ip = req.socket?.remoteAddress || 'unknown';
    const verdict = rateLimit(`chat:${ip}`, limit);
    if (!verdict.allowed) {
      res.setHeader('retry-after', String(verdict.retryAfterSeconds));
      return sendJson(res, 429, {
        error: 'rate_limited',
        retryAfterSeconds: verdict.retryAfterSeconds,
        limitPerMinute: limit,
      });
    }
  }

  const { data } = await readBody(req);
  if (!data.message) return sendJson(res, 400, { error: 'message_required' });
  const result = await handleGuestMessage({
    propertyId: data.propertyId || 'default',
    message: data.message,
    guestName: data.guestName || 'Guest',
    conversationId: data.conversationId || null,
    channel: data.channel || 'web',
    language: data.language || null,
    bookingId: data.bookingId || null,
    source: data.source || 'web',
  });
  sendJson(res, 200, result);
}, { publicRoute: true });

route('GET', '/api/conversations', async (req, res, params, url) => {
  const items = listConversations({
    propertyId: url.searchParams.get('propertyId'),
    status: url.searchParams.get('status'),
  });
  sendJson(res, 200, { items });
});

route('GET', '/api/conversations/:id', async (req, res, params) => {
  const conversation = collections.conversations.byId(params.id);
  if (!conversation) return sendJson(res, 404, { error: 'not_found' });
  sendJson(res, 200, conversation);
});

// ---------- bookings & scheduling ----------
route('GET', '/api/bookings', async (req, res, params, url) => {
  const items = listBookings({ propertyId: url.searchParams.get('propertyId') });
  sendJson(res, 200, { items });
});

route('POST', '/api/bookings', async (req, res) => {
  const { data } = await readBody(req);
  if (!data.propertyId || !data.checkIn || !data.checkOut) {
    return sendJson(res, 400, { error: 'propertyId_checkIn_checkOut_required' });
  }
  try {
    const booking = makeBooking({
      propertyId: data.propertyId,
      guestName: data.guestName || 'Guest',
      guestEmail: data.guestEmail || '',
      checkIn: data.checkIn,
      checkOut: data.checkOut,
      guests: data.guests || 1,
      total: data.total || 0,
      status: data.status || 'confirmed',
      source: data.source || 'direct',
      notes: data.notes || '',
      override: Boolean(data.override),
    });
    sendJson(res, 201, booking);
  } catch (error) {
    if (error.code === 'booking_conflict') {
      return sendJson(res, 409, {
        error: 'booking_conflict',
        detail: error.message,
        conflicts: error.conflicts,
        hint: 'pass override=true to book anyway',
      });
    }
    if (error.code === 'invalid_date_range') {
      return sendJson(res, 400, { error: 'invalid_date_range', detail: error.message });
    }
    throw error;
  }
});

route('GET', '/api/availability', async (req, res, params, url) => {
  const propertyId = url.searchParams.get('propertyId');
  const checkIn = url.searchParams.get('checkIn');
  const checkOut = url.searchParams.get('checkOut');
  if (!propertyId || !checkIn || !checkOut) {
    return sendJson(res, 400, { error: 'propertyId_checkIn_checkOut_required' });
  }
  const { isAvailable } = await import('./modules/scheduling.js');
  sendJson(res, 200, { propertyId, checkIn, checkOut, available: isAvailable(propertyId, checkIn, checkOut) });
});

route('GET', '/api/schedule/summary', async (req, res, params, url) => {
  sendJson(res, 200, scheduleSummary({ propertyId: url.searchParams.get('propertyId') }));
});

route('GET', '/api/schedule/conflicts', async (req, res, params, url) => {
  sendJson(res, 200, { items: detectConflicts({ propertyId: url.searchParams.get('propertyId') }) });
});

route('GET', '/api/schedule/tasks', async (req, res, params, url) => {
  const items = listTasks({
    propertyId: url.searchParams.get('propertyId'),
    from: url.searchParams.get('from'),
    to: url.searchParams.get('to'),
  });
  sendJson(res, 200, { items });
});

route('POST', '/api/schedule/tasks', async (req, res) => {
  const { data } = await readBody(req);
  if (!data.propertyId || !data.start) return sendJson(res, 400, { error: 'propertyId_start_required' });
  const task = createTask({
    propertyId: data.propertyId,
    type: data.type || 'cleaning',
    start: data.start,
    durationMinutes: data.durationMinutes,
    assignee: data.assignee || null,
    notes: data.notes || '',
    bookingId: data.bookingId || null,
  });
  sendJson(res, 201, task);
});

route('PATCH', '/api/schedule/tasks/:id', async (req, res, params) => {
  const { data } = await readBody(req);
  const updated = updateTask(params.id, data);
  if (!updated) return sendJson(res, 404, { error: 'not_found' });
  sendJson(res, 200, updated);
});

route('POST', '/api/schedule/generate', async (req, res) => {
  const { data } = await readBody(req);
  const created = generateTurnoverTasks({ propertyId: data.propertyId || null });
  sendJson(res, 200, { created: created.length, tasks: created });
});

route('GET', '/api/schedule/suggestions', async (req, res, params, url) => {
  const bookingId = url.searchParams.get('bookingId');
  const booking = collections.bookings.byId(bookingId);
  if (!booking) return sendJson(res, 404, { error: 'booking_not_found' });
  sendJson(res, 200, { items: suggestTurnoverSlots({ propertyId: booking.propertyId, bookingId }) });
});

// ---------- accounting ----------
route('GET', '/api/accounting/summary', async (req, res, params, url) => {
  sendJson(res, 200, accountSummary({
    propertyId: url.searchParams.get('propertyId'),
    month: url.searchParams.get('month'),
  }));
});

route('GET', '/api/accounting/invoices', async (req, res, params, url) => {
  const items = listInvoices({
    propertyId: url.searchParams.get('propertyId'),
    status: url.searchParams.get('status'),
    guestName: url.searchParams.get('guestName'),
  });
  sendJson(res, 200, { items });
});

route('POST', '/api/accounting/invoices', async (req, res) => {
  const { data } = await readBody(req);
  if (!data.propertyId || !data.guestName) return sendJson(res, 400, { error: 'propertyId_guestName_required' });
  const invoice = createInvoice({
    propertyId: data.propertyId,
    bookingId: data.bookingId || null,
    guestName: data.guestName,
    guestEmail: data.guestEmail || '',
    items: data.items || [],
    amount: data.amount ?? null,
    dueDate: data.dueDate || null,
    status: data.status || 'sent',
    notes: data.notes || '',
  });
  sendJson(res, 201, invoice);
});

route('POST', '/api/accounting/invoices/:id/payments', async (req, res, params) => {
  const { data } = await readBody(req);
  if (!data.amount) return sendJson(res, 400, { error: 'amount_required' });
  const invoice = addPayment(params.id, data);
  if (!invoice) return sendJson(res, 404, { error: 'not_found' });
  sendJson(res, 200, invoice);
});

route('GET', '/api/accounting/reminders', async (req, res, params, url) => {
  const items = listReminders({
    propertyId: url.searchParams.get('propertyId'),
    status: url.searchParams.get('status'),
  });
  sendJson(res, 200, { items });
});

route('POST', '/api/accounting/reminders/generate', async (req, res) => {
  const { data } = await readBody(req);
  const created = generateReminders({ propertyId: data.propertyId || null, force: Boolean(data.force) });
  sendJson(res, 200, { created: created.length, reminders: created });
});

route('POST', '/api/accounting/reminders/:id/send', async (req, res, params) => {
  const updated = markReminderSent(params.id);
  if (!updated) return sendJson(res, 404, { error: 'not_found' });
  sendJson(res, 200, updated);
});

route('GET', '/api/accounting/reconcile', async (req, res, params, url) => {
  sendJson(res, 200, reconcile({
    month: url.searchParams.get('month') || new Date().toISOString().slice(0, 7),
    propertyId: url.searchParams.get('propertyId'),
  }));
});

// ---------- airbnb messages ----------
route('GET', '/api/messages/inbox', async (req, res, params, url) => {
  sendJson(res, 200, {
    items: listMessages({
      propertyId: url.searchParams.get('propertyId'),
      status: url.searchParams.get('status'),
      needsHost: url.searchParams.get('needsHost') === 'true' ? true : url.searchParams.get('needsHost') === 'false' ? false : null,
    }),
    stats: inboxStats(),
  });
});

route('POST', '/api/messages/sync', async (req, res) => {
  sendJson(res, 200, syncInbox());
});

route('POST', '/api/messages/draft-all', async (req, res) => {
  const drafted = await draftAllPending();
  sendJson(res, 200, { drafted: drafted.length, messages: drafted });
});

route('GET', '/api/messages/:id', async (req, res, params) => {
  const message = getMessage(params.id);
  if (!message) return sendJson(res, 404, { error: 'not_found' });
  sendJson(res, 200, message);
});

route('POST', '/api/messages/:id/draft', async (req, res, params) => {
  const message = await draftReply(params.id);
  if (!message) return sendJson(res, 404, { error: 'not_found' });
  sendJson(res, 200, message);
});

route('POST', '/api/messages/:id/send', async (req, res, params) => {
  const result = sendMessage(params.id);
  if (!result) return sendJson(res, 404, { error: 'not_found' });
  if (result.error) return sendJson(res, 400, result);
  sendJson(res, 200, result);
});

route('POST', '/api/messages/auto-send', async (req, res) => {
  sendJson(res, 200, await autoSendEligible());
});

// ---------- webhooks ----------
// The inbound endpoint only exists in webhook mode, and only with a configured
// secret. In mock mode the route is not mounted at all, and without a secret
// it answers 503 instead of accepting forged guest messages.
if (config.airbnb.mode === 'webhook') {
  route('POST', '/api/webhooks/airbnb', async (req, res) => {
    if (!webhookConfigured()) {
      return sendJson(res, 503, {
        error: 'webhook_not_configured',
        hint: 'set AIRBNB_WEBHOOK_SECRET and restart the service',
      });
    }
    const { raw, data } = await readBody(req);
    const signature = req.headers['x-airbnb-signature'] || req.headers['x-webhook-signature'];
    if (!verifyWebhookSignature(raw, signature)) return sendJson(res, 401, { error: 'invalid_signature' });
    const message = ingestInbound(data);
    sendJson(res, 201, { accepted: true, message });
  }, { publicRoute: true });
}

// ---------- static web ----------
function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const target = path.join(config.webDir, relative);
  if (!target.startsWith(config.webDir)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    const fallback = path.join(config.webDir, 'index.html');
    if (fs.existsSync(fallback)) {
      const html = fs.readFileSync(fallback);
      res.writeHead(200, { 'content-type': MIME['.html'] });
      res.end(html);
      return;
    }
    res.writeHead(404).end('not found');
    return;
  }
  const type = MIME[path.extname(target)] || 'application/octet-stream';
  const content = fs.readFileSync(target);
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(content);
}

function matchRoute(method, pathname) {
  for (const entry of routes) {
    if (entry.method !== method) continue;
    const names = [];
    const pattern = entry.pattern.replace(/:[A-Za-z]+/g, (match) => {
      names.push(match.slice(1));
      return '([^/]+)';
    });
    const regex = new RegExp(`^${pattern}$`);
    const match = pathname.match(regex);
    if (match) {
      const params = {};
      names.forEach((name, index) => {
        params[name] = decodeURIComponent(match[index + 1]);
      });
      return { entry, params };
    }
  }
  return null;
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
    const matched = matchRoute(req.method, pathname);
    if (!matched) return sendJson(res, 404, { error: 'route_not_found', path: pathname });
    if (!matched.entry.publicRoute && !authorized(req, url)) {
      return sendJson(res, 401, { error: 'unauthorized', hint: 'pass x-admin-token header or ?token=' });
    }
    try {
      await matched.entry.handler(req, res, matched.params, url);
    } catch (error) {
      if (error?.status) {
        return sendJson(res, error.status, {
          error: error.code || 'request_failed',
          detail: error.detail,
        });
      }
      sendJson(res, 500, { error: 'handler_failed', detail: String(error?.message || error) });
    }
    return;
  }

  if (req.method === 'GET') {
    serveStatic(req, res, pathname);
    return;
  }
  res.writeHead(405).end('method not allowed');
});

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  server.listen(config.port, config.host, () => {
    console.log(`staybot listening on http://${config.host}:${config.port}`);
    console.log(`  data dir : ${config.dataDir}`);
    console.log(`  llm      : ${config.llm.provider} (${config.llm.baseUrl})`);
    console.log(`  airbnb   : ${config.airbnb.mode} mode`);
    if (config.airbnb.mode === 'webhook' && !webhookConfigured()) {
      console.warn('  WARNING   : AIRBNB_MODE=webhook but AIRBNB_WEBHOOK_SECRET is not set - inbound webhooks are refused (503).');
    }
    if (config.airbnb.autoSendEnabled && !config.bot.autoSendEnabled) {
      console.warn('  WARNING   : AIRBNB_AUTOSEND_ENABLED is on but BOT_AUTOSEND_ENABLED (master switch) is off - nothing is sent automatically.');
    }
    runReminderSweep();
  });
}

export default server;
