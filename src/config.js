import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

function num(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).toLowerCase());
}

function str(name, fallback) {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

export const config = {
  host: str('HOST', '127.0.0.1'),
  port: num('PORT', 8890),
  dataDir: path.resolve(ROOT, str('DATA_DIR', 'data')),
  webDir: path.resolve(ROOT, str('WEB_DIR', 'web')),

  server: {
    // Hard cap for a single request body (bytes). Bigger payloads are rejected with 413.
    maxBodyBytes: num('MAX_BODY_BYTES', 256 * 1024),
  },

  chat: {
    // The guest chat endpoint is public by design, so it is rate limited per client IP.
    rateLimitPerMinute: num('CHAT_RATE_LIMIT_PER_MINUTE', 30),
    // Only the newest N turns of a conversation are kept on disk.
    maxTurnsPerConversation: num('CHAT_MAX_TURNS', 40),
    // Oldest conversations are pruned once the collection grows past this size.
    maxConversations: num('CHAT_MAX_CONVERSATIONS', 500),
    // Optional: require the admin token on the public chat route as well.
    requireToken: bool('CHAT_REQUIRE_TOKEN', false),
  },

  llm: {
    // 'none' | 'openai-compatible' (llama.cpp server, LM Studio, Ollama, vLLM, OpenAI, ...)
    provider: str('LLM_PROVIDER', 'none'),
    baseUrl: str('LLM_BASE_URL', 'http://127.0.0.1:8080/v1'),
    model: str('LLM_MODEL', 'local-model'),
    apiKey: str('LLM_API_KEY', ''),
    timeoutMs: num('LLM_TIMEOUT_MS', 20000),
    temperature: num('LLM_TEMPERATURE', 0.3),
    maxTokens: num('LLM_MAX_TOKENS', 400),
  },

  bot: {
    // Minimum retrieval score required to answer from the knowledge base without the LLM.
    faqMinScore: num('BOT_FAQ_MIN_SCORE', 0.34),
    // Minimum retrieval score required before a reply is auto-sent to a guest.
    autoSendMinScore: num('BOT_AUTOSEND_MIN_SCORE', 0.62),
    // Master switch for sending anything to guests unattended.
    autoSendEnabled: bool('BOT_AUTOSEND_ENABLED', false),
    // Intents that must never be answered automatically, whatever the score.
    neverAutoSend: ['booking_change', 'refund', 'complaint', 'emergency', 'payment_request'],
    defaultLanguage: str('BOT_DEFAULT_LANG', 'en'),
  },

  accounting: {
    // Days after the due date before a follow-up reminder is generated.
    reminderDelayDays: num('ACCT_REMINDER_DELAY_DAYS', 1),
    // Days overdue after which the escalation tier increases.
    escalationDays: num('ACCT_ESCALATION_DAYS', 7),
    currency: str('ACCT_CURRENCY', 'USD'),
  },

  scheduling: {
    defaultCleaningMinutes: num('SCHED_CLEANING_MINUTES', 90),
    turnoverBufferMinutes: num('SCHED_TURNOVER_BUFFER', 30),
    defaultCheckinHour: num('SCHED_CHECKIN_HOUR', 15),
    defaultCheckoutHour: num('SCHED_CHECKOUT_HOUR', 11),
  },

  airbnb: {
    // 'mock' (local sample inbox) | 'webhook' (real inbound events posted to /api/webhooks/airbnb)
    mode: str('AIRBNB_MODE', 'mock'),
    webhookSecret: str('AIRBNB_WEBHOOK_SECRET', ''),
    // Auto-send AI drafts to the guest when the guardrails allow it.
    autoSendEnabled: bool('AIRBNB_AUTOSEND_ENABLED', false),
  },

  admin: {
    // Shared secret for the admin API. Empty = no auth (local only).
    token: str('ADMIN_TOKEN', ''),
  },
};

export default config;
