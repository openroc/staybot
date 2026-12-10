# staybot — AI concierge for short-term rentals

A self-contained AI assistant for an Airbnb rental operation. One Node.js service covers four jobs:

| Module | What it does |
| --- | --- |
| **Guest chatbot** (`src/modules/chatbot.js`) | Answers common guest questions instantly from a per-property knowledge base, falls back to an LLM when configured, and escalates anything sensitive to a human. |
| **Airbnb messages** (`src/modules/airbnb.js`) | Pulls inbound threads, drafts a reply for each one, and sends only what the guardrails allow. Human approval is one click. |
| **Scheduling** (`src/modules/scheduling.js`) | Availability, turnover/cleaning task generation, conflict detection (double-booked cleaning, cleaning during an occupied stay, tight turnovers) and suggested slots. |
| **Accounting follow-up** (`src/modules/accounting.js`) | Invoices, payments, aging buckets, overdue detection, reminder drafts, escalation tiers and month-end reconciliation. |

No npm dependencies. Node's standard library only, so `npm install` is never required and nothing can break on a registry hiccup.

---

## Screenshot

![staybot operator dashboard](screenshots/Screenshot-main.jpg)

*The operator dashboard at `http://127.0.0.1:8890` — overview, inbox, chatbot tester, scheduling, accounting and knowledge base.*

---

## Quick start

```bash
npm run seed     # demo properties, knowledge base, bookings and invoices
npm start        # http://127.0.0.1:8890
npm test         # 78 tests, node:test
```

Open <http://127.0.0.1:8890> for the operator dashboard (dashboard, inbox, chatbot tester, scheduling, accounting, knowledge base).

## Connecting the language model (optional)

The bot answers most questions from the knowledge base with **no model at all** — instant and free. Add a model for anything outside the knowledge base:

```bash
# llama.cpp server (local, no cost)
set LLM_PROVIDER=openai-compatible
set LLM_BASE_URL=http://127.0.0.1:8080/v1
set LLM_MODEL=local-model

# or any OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, OpenAI, ...)
set LLM_API_KEY=sk-...
npm start
```

The prompt is constrained to the retrieved context: the model is told to answer only from what it was given and to hand off when the answer is missing, so it cannot invent wifi passwords, prices or availability.

---

## Airbnb connection — read this first

Airbnb does not hand out message-sending API access to ordinary hosts; it requires approval as a **Airbnb API Partner / Connecting Airbnb** integration. Two paths are built in:

1. **Mock mode (default)** — a local sample inbox with four realistic guest threads so you can exercise the full draft → approve → send flow today.
2. **Webhook mode** — point your integration (Airbnb approved API, Zapier/Make, or your own relay) at `POST /api/webhooks/airbnb`. Inbound events are stored, drafted and queued exactly like mock messages.

```bash
set AIRBNB_MODE=webhook
set AIRBNB_WEBHOOK_SECRET=your-shared-secret
```

> In mock mode the inbound endpoint is **not mounted at all** (`404`), and in webhook mode it refuses traffic unless a secret is configured (`503`). An unsigned or wrongly signed request is rejected with `401` and nothing is stored — a forged guest message can never reach the inbox, let alone the auto-send queue.

Inbound payload:

```json
{
  "threadId": "th_abc",
  "listingId": "prop_city_loft",
  "propertyId": "prop_city_loft",
  "guestName": "Maria Gonzalez",
  "subject": "Wifi password?",
  "body": "What is the wifi password?",
  "bookingId": "bk_123"
}
```

Requests are authenticated with an HMAC-SHA256 signature in the `x-airbnb-signature` header, computed over the raw body with `AIRBNB_WEBHOOK_SECRET`.

**Sending**: `POST /api/messages/:id/send` records the outbound reply. Wiring it to a real Airbnb channel is one adapter away — the outbound message object (`direction: 'outbound'`, body, threadId, sentAt) is exactly what a send endpoint needs.

---

## Guardrails (why it is safe to leave running)

* The bot **drafts**; it does not send, unless you turn auto-send on explicitly — and auto-send needs **both** switches: `BOT_AUTOSEND_ENABLED=1` (master) *and* `AIRBNB_AUTOSEND_ENABLED=1` (channel).
* Refunds, complaints, booking changes, emergencies and payment requests are **always** escalated to a human, regardless of confidence score.
* Negative sentiment automatically flags the thread for a personal reply.
* Emergency wording (gas leak, fire, flood, no heat, locked out) triggers an immediate escalation with a safety line — it never tries to handle the situation alone.
* Auto-send only applies to FAQ-class answers above `BOT_AUTOSEND_MIN_SCORE`.
* Availability answers always use the **whole** requested range; with a single date the bot answers only for that night and asks for the check-out date.
* Overlapping bookings are refused (`409`) instead of silently double-booking the unit.

## Configuration

All settings are environment variables (see `src/config.js`).

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `HOST` | `8890` / `127.0.0.1` | Where the service listens |
| `DATA_DIR` | `./data` | Where the JSON store lives |
| `LLM_PROVIDER` | `none` | `openai-compatible` to enable the model |
| `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` | local llama.cpp | Model endpoint |
| `BOT_AUTOSEND_ENABLED` | `false` | **Master switch** for unattended replies — required together with the channel switch |
| `BOT_AUTOSEND_MIN_SCORE` | `0.62` | Confidence floor for unattended replies |
| `BOT_FAQ_MIN_SCORE` | `0.34` | Below this the bot tries the LLM, then escalates |
| `AIRBNB_MODE` | `mock` | `mock` (webhook route not mounted) or `webhook` |
| `AIRBNB_WEBHOOK_SECRET` | – | HMAC secret for inbound webhooks; without it the webhook answers `503` |
| `AIRBNB_AUTOSEND_ENABLED` | `false` | Channel switch for auto-sending drafts; only effective with the master switch on |
| `CHAT_RATE_LIMIT_PER_MINUTE` | `30` | Requests per minute and client IP on the public `POST /api/chat` (`429` when exceeded) |
| `CHAT_MAX_TURNS` | `40` | Turns kept per conversation (oldest are dropped) |
| `CHAT_MAX_CONVERSATIONS` | `500` | Conversations kept before the oldest are pruned |
| `CHAT_REQUIRE_TOKEN` | `false` | Require the admin token on `POST /api/chat` as well |
| `MAX_BODY_BYTES` | `262144` | Maximum request body size (256 KB); bigger bodies are refused with `413` |
| `ACCT_ESCALATION_DAYS` | `7` | Overdue days before a reminder escalates |
| `SCHED_CLEANING_MINUTES` | `90` | Default cleaning duration |
| `ADMIN_TOKEN` | – | If set, `/api/*` requires `x-admin-token` (or `?token=`) |

## API surface

**Chatbot** — `POST /api/chat`, `GET /api/conversations`, `GET /api/conversations/:id`
**Messages** — `GET /api/messages/inbox`, `POST /api/messages/sync`, `POST /api/messages/draft-all`, `POST /api/messages/:id/draft`, `POST /api/messages/:id/send`, `POST /api/messages/auto-send`, `POST /api/webhooks/airbnb`
**Scheduling** — `GET /api/availability`, `GET|POST /api/bookings`, `GET /api/schedule/summary`, `GET /api/schedule/tasks`, `POST /api/schedule/tasks`, `PATCH /api/schedule/tasks/:id`, `POST /api/schedule/generate`, `GET /api/schedule/suggestions`, `GET /api/schedule/conflicts`
**Accounting** — `GET /api/accounting/summary`, `GET|POST /api/accounting/invoices`, `POST /api/accounting/invoices/:id/payments`, `GET /api/accounting/reminders`, `POST /api/accounting/reminders/generate`, `POST /api/accounting/reminders/:id/send`, `GET /api/accounting/reconcile`
**Knowledge** — `GET /api/knowledge`, `POST /api/knowledge`, `POST /api/knowledge/search`
**Misc** — `GET /api/health`, `GET /api/stats`, `GET /api/properties`

Status codes worth knowing: `409` booking conflict, `413` body over `MAX_BODY_BYTES`, `429` chat rate limit, `503` webhook without a secret.

Example:

```bash
curl -s -X POST http://127.0.0.1:8890/api/chat ^
  -H "content-type: application/json" ^
  -d "{\"propertyId\":\"prop_seaside_2b\",\"message\":\"What is the wifi password?\",\"guestName\":\"Maria\"}"
```

```json
{
  "reply": "Network: Seaside2BR - Password: seaside-guest-2026 ...",
  "intent": "wifi",
  "confidence": 0.78,
  "sources": [{ "question": "What is the wifi network and password...", "score": 0.71 }],
  "handledBy": "knowledge-base",
  "escalate": false,
  "needsHost": false,
  "conversationId": "c_1a2b3c"
}
```

## Project layout

```
src/
  server.js            HTTP router, static hosting, webhook endpoint
  config.js            environment configuration
  store.js             JSON document store (one file per collection)
  nlu.js               intent + sentiment detection (offline, deterministic)
  retrieval.js         lexical FAQ retrieval with scoring
  llm.js               OpenAI-compatible client with safe fallback
  modules/
    chatbot.js         guest-facing engine and conversation log
    scheduling.js      availability, turnover tasks, conflicts
    accounting.js      invoices, aging, reminders, reconciliation
    airbnb.js          inbox sync, drafting, guardrails, sending
scripts/seed.js        demo data
test/                  node:test suites (nlu, chatbot, scheduling, accounting, airbnb, api, security, webhook, ratelimit)
web/                   operator dashboard
screenshots/           README images
data/                  runtime JSON store (created on first run)
```

## Production notes

* **Storage**: the JSON store is deliberate for a single operator or small portfolio. Move to Postgres before running several properties at once — the store API (`src/store.js`) is the only thing you need to swap.
* **Auth**: set `ADMIN_TOKEN` and put the service behind a TLS reverse proxy before exposing it beyond localhost. The guest-facing `POST /api/chat` stays public by design (that is the guest channel) — it is rate limited, capped and optionally token protected (`CHAT_REQUIRE_TOKEN=1`).
* **Inbound webhooks**: `AIRBNB_MODE=webhook` requires `AIRBNB_WEBHOOK_SECRET`; the endpoint refuses unsigned traffic. Rotate the secret if it ever leaks, and never expose the service directly to the internet without a reverse proxy in front of it.
* **Scheduler**: call `POST /api/schedule/generate` and `POST /api/accounting/reminders/generate` on a cron (the service also sweeps reminders on boot).
* **Payments**: the bot quotes balances and prepares payment requests; it never charges a card itself. Keep it that way unless you have PCI-compliant infrastructure.
* **Housekeeping**: `npm run seed` clears the store — never run it against a live dataset.
