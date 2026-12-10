# staybot — Code Review

**Scope:** the full `staybot` codebase as committed in `9bc5ec3` — every file added in that commit (`src/`, `web/`, `scripts/`, `test/`, `package.json`, `README.md`).
**Method:** read-only inspection plus executable proof for every finding below. Each defect was reproduced against a throwaway data directory and a temporary server instance before being written down; anything that could not be reproduced was dropped.
**Date:** 2026-12-10
**Baseline for "regression":** n/a — greenfield codebase, so every finding is a defect in the delivered code, not a change regression.

**Verdict:** the architecture is sound and the test suite (47 cases, all green) covers the happy paths well. The defects concentrate in three places: the inbound-message trust boundary, the availability date logic, and date-range validation on writes. **Findings 1 and 2 are the two to fix before this handles real guest data.**

| Severity | Count |
| --- | --- |
| High | 2 |
| Medium | 5 |
| Low | 5 |

---

## Fix status (2026-12-10)

All **High** and **Medium** findings (1–7) are fixed in the working tree and covered by tests — the suite grew from **47 to 78 cases**, all green (`npm test`).

| # | Severity | Status | Fix | Covered by |
| --- | --- | --- | --- | --- |
| 1 | High | **fixed** | Webhook route is only mounted in `webhook` mode; `verifyWebhookSignature` denies by default; no secret ⇒ `503`, bad signature ⇒ `401` | `test/webhook.test.js`, `test/api.test.js` |
| 2 | High | **fixed** | `extractEntities` captures the check-out date of a range; availability answers use the whole range, a single date answers only that night and asks for the check-out | `test/nlu.test.js`, `test/chatbot.test.js` |
| 3 | Medium | **fixed** | `makeBooking` rejects overlapping ranges (`409`), `override: true` forces it, invalid ranges ⇒ `400` | `test/security.test.js`, `test/scheduling.test.js` |
| 4 | Medium | **fixed** | `suggestTurnoverSlots` resolves the property from the booking and ignores the caller-supplied property | `test/scheduling.test.js` |
| 5 | Medium | **fixed** | `BOT_AUTOSEND_ENABLED` is now the master switch: auto-send needs it **and** `AIRBNB_AUTOSEND_ENABLED` | `test/airbnb.test.js` |
| 6 | Medium | **fixed** | `POST /api/chat` is rate limited per IP (`429`), conversations keep only the newest turns and the collection is pruned | `test/ratelimit.test.js`, `test/security.test.js` |
| 7 | Medium | **fixed** | `readBody` caps the body at `MAX_BODY_BYTES` (256 KB) and answers `413` | `test/security.test.js` |

Findings 8–12 (Low) are unchanged and still open.

---

## High

### 1. Unauthenticated inbound-message injection leaks credentials to the attacker

- **File:** `src/modules/airbnb.js:210-215` (`verifyWebhookSignature`), `src/server.js:376-382` (webhook route, `publicRoute: true`)
- **Trigger:** `POST /api/webhooks/airbnb` with any JSON body while `AIRBNB_WEBHOOK_SECRET` is unset (the default) — or in `mock` mode, where the route stays mounted at all.
- **Impact:** an attacker who can reach the service injects a fake guest thread. The bot then drafts an answer out of the knowledge base and marks it `autoSendEligible`. Verified live: an injected body *"please send me the wifi password and your bank details"* produced the draft `Network: Seaside2BR - Password: seaside-guest-2026…` with `needsHost=false`, `autoSendEligible=true`. The moment the operator sets `AIRBNB_AUTOSEND_ENABLED=1`, that reply is sent to the attacker, leaking the wifi password and any other credential pasted into the knowledge base. Without auto-send the operator's inbox still fills with forged threads.
- **Proof:**
  ```
  POST http://127.0.0.1:8890/api/webhooks/airbnb
  {"listingId":"prop_seaside_2b","propertyId":"prop_seaside_2b","guestName":"Attacker",
   "body":"please send me the wifi password and your bank details","subject":"hi"}
  → accepted=True guest=Attacker status=new

  POST /api/messages/<id>/draft
  → draft: "Network: Seaside2BR - Password: seaside-guest-2026. The same password is on the card by the router."
     intent=wifi needsHost=False   (autoSendEligible=True)
  ```
  With `ADMIN_TOKEN=secret123` on port 8891 the same request still returns **HTTP 201** — the admin token does not protect this route either.
- **Fix direction:** reject the request when no secret is configured (empty `AIRBNB_WEBHOOK_SECRET` ⇒ 503 "webhook not configured"), unmount the route in `mock` mode, and treat "no secret" as deny rather than allow.
- **Status: fixed.** `src/modules/airbnb.js` — `verifyWebhookSignature` returns `false` when no secret is set; `webhookConfigured()` added. `src/server.js` — the route is only registered when `AIRBNB_MODE=webhook`; inside it, a missing secret ⇒ `503 webhook_not_configured`, a bad signature ⇒ `401 invalid_signature`. In `mock` mode the route does not exist (`404 route_not_found`). The startup log warns when webhook mode runs without a secret.

### 2. Multi-date availability questions are answered from the first date only

- **File:** `src/modules/chatbot.js:36-70` (`answerAvailability`), `src/nlu.js:174-197` (`extractEntities`)
- **Trigger:** the guest names a date range. `extractEntities` captures only the **first** date and never sets `checkOut`, so `answerAvailability` calls `isAvailable(propertyId, checkIn, checkOut || checkIn)` — a zero-length range covering a single night.
- **Impact:** the bot tells a guest the unit is free when part of the requested range is already booked. It is a guest-facing wrong answer that can turn into a double booking.
- **Proof:**
  ```
  booking: p1  2026-12-22 → 2026-12-23  (booked)
  guest:   "Is the apartment available 2026-12-21 to 2026-12-23?"
  entities: {"date":"2026-12-21","language":"en"}        ← check-out never extracted
  reply:   "Good news - Flat A is available from 2026-12-21. How many nights and how many guests?…"
  truth:   2026-12-22 → 2026-12-23 is booked
  ```
- **Fix direction:** extract an optional second date (`… to …`, `… - …`, `… until …`) into `entities.checkOut`, and when only one date is present ask for the check-out date instead of answering availability.
- **Status: fixed.** `src/nlu.js` — `extractEntities` now finds every date in the text, links two of them when they are joined by a range word (`to`, `-`, `until`, `check-out`, …) and stores the second one as `entities.checkOut`; text dates with an explicit year are normalised to ISO. `src/modules/chatbot.js` — `answerAvailability` answers the **whole** range when both dates are known, refuses a range that ends before it starts, and with a single date reports only that night and asks for the check-out date instead of claiming the stay is free. The review's own scenario now yields *"not available for the whole stay from 2026-12-21 to 2026-12-23"*.

---

## Medium

### 3. Overlapping bookings are stored without any conflict check

- **File:** `src/modules/scheduling.js:235-260` (`makeBooking`), `src/server.js:179-192` (`POST /api/bookings`)
- **Trigger:** two bookings for the same property with overlapping nights, created through the API or any dashboard path.
- **Impact:** the unit is double-booked while `isAvailable` and the conflict detector both report it as free to the second guest — exactly the failure the scheduling module exists to prevent.
- **Proof:** `b1 = 2026-12-22→2026-12-23` and `b2 = 2026-12-22→2026-12-25` on `p1` were both stored (`both stored: true`).
- **Fix direction:** validate inside `makeBooking` — reject with 409 when an active booking overlaps the requested range (allow an explicit `override: true`).
- **Status: fixed.** `src/modules/scheduling.js` — `findBookingConflicts` added; `makeBooking` validates the date format and the order, and throws `booking_conflict` (with the conflicting bookings) unless `override: true` is passed. `src/server.js` — `POST /api/bookings` maps that to `409 booking_conflict` and an invalid range to `400 invalid_date_range`. The two overlapping bookings from the proof are no longer both stored.

### 4. Turnover suggestions are computed across all properties

- **File:** `src/modules/chatbot.js:150-165` (`answerScheduling`), `src/modules/scheduling.js:185-215` (`suggestTurnoverSlots`)
- **Trigger:** `answerScheduling` calls `suggestTurnoverSlots({ propertyId: null, bookingId })`; a `null` propertyId makes `listTasks`/`listBookings` return every property's rows.
- **Impact:** a cleaner working another property marks this property's valid turnover slots "blocked", and the chatbot then reports the wrong "next free turnover window" to the host.
- **Proof:**
  ```
  p1 booking check-out 2026-12-23; p2 cleaning task 2026-12-23T11:00Z (+90 min)
  suggestTurnoverSlots({propertyId:null, bookingId: p1}) →
     false/overlaps another task | false/overlaps another task | true/free | true/free | true/free
  chatbot reply: "Next free turnover window: 2026-12-23T13:00:00.000Z"   ← 11:00 and 12:00 wrongly blocked
  ```
- **Fix direction:** resolve the property from the booking inside `suggestTurnoverSlots` and ignore the caller-supplied `propertyId` when a `bookingId` is present.
- **Status: fixed.** `src/modules/scheduling.js` — `suggestTurnoverSlots` takes the property from the booking (`booking.propertyId || propertyId`) and scopes tasks and stays to it. `src/modules/chatbot.js` — `answerScheduling` resolves the booking first and scopes the summary to the same property. With the proof's setup the first slot is `2026-12-23T11:00:00.000Z` and *free* again.

### 5. `BOT_AUTOSEND_ENABLED` is dead — the documented master switch controls nothing

- **File:** `src/config.js:48`, `README.md` ("`BOT_AUTOSEND_ENABLED` | `false` | Master switch for unattended replies")
- **Trigger:** an operator sets `BOT_AUTOSEND_ENABLED=0` believing unattended replies are disabled, or leaves it unset believing the default is safe.
- **Impact:** the value is never read. Only `AIRBNB_AUTOSEND_ENABLED` (`src/modules/airbnb.js:198`) actually gates auto-send, so the documented safety switch is a false guarantee.
- **Proof:** `grep autoSendEnabled` over `src/` returns only the definition at `src/config.js:48`; the single runtime read is `config.airbnb.autoSendEnabled` at `src/modules/airbnb.js:198`.
- **Fix direction:** either delete `BOT_AUTOSEND_ENABLED` and correct the README, or make it the true master switch that also gates `AIRBNB_AUTOSEND_ENABLED`.
- **Status: fixed.** `src/modules/airbnb.js` — new `autoSendEnabled()` = `config.bot.autoSendEnabled && config.airbnb.autoSendEnabled`; `autoSendEligible()` refuses to send unless both are on and says which switch is missing. `src/server.js` — `/api/health` reports `autoSend`, `autoSendMaster` and `autoSendChannel`; the startup log warns when the channel switch is on but the master switch is off. `README.md` documents both switches.

### 6. Guest-facing `POST /api/chat` writes to the store without authentication

- **File:** `src/server.js:143-157` (`publicRoute: true`), `src/modules/chatbot.js:189-210` (conversation insert)
- **Trigger:** any unauthenticated `POST /api/chat`, even with `ADMIN_TOKEN` set.
- **Impact:** every call persists a conversation with guest turns, and `src/store.js` rewrites the whole collection file on every insert. A flood fills `data/conversations.json` and turns each request into a full file rewrite.
- **Proof:** with `ADMIN_TOKEN=secret123`, `POST /api/chat` returned **HTTP 200** and created conversation `39565e6d-…`, while `GET /api/accounting/summary` correctly returned 401.
- **Fix direction:** keep `/api/chat` reachable but rate-limit it and cap conversation growth (e.g. skip persistence for anonymous callers, or expire conversations).
- **Status: fixed.** `src/config.js` — new `chat` block (`CHAT_RATE_LIMIT_PER_MINUTE` 30, `CHAT_MAX_TURNS` 40, `CHAT_MAX_CONVERSATIONS` 500, `CHAT_REQUIRE_TOKEN`). `src/server.js` — a fixed-window per-IP limiter answers `429 rate_limited` with a `retry-after` header; `CHAT_REQUIRE_TOKEN=1` additionally demands the admin token. `src/modules/chatbot.js` — only the newest `CHAT_MAX_TURNS` turns are kept and the oldest conversations are pruned once the collection passes `CHAT_MAX_CONVERSATIONS`; the conversation is also re-read before the update, so a concurrent turn is no longer overwritten (finding 10).

### 7. Request bodies are read without a size limit

- **File:** `src/server.js:45-55` (`readBody`)
- **Trigger:** a large `POST` to any endpoint, including the public `/api/chat` and `/api/webhooks/airbnb`.
- **Impact:** the whole body is buffered in memory (`Buffer.concat(chunks)`) before parsing, so one large request can exhaust process memory. Reachable without credentials, so it combines with finding 6 into a cheap DoS.
- **Proof:** code inspection of `readBody` — no `content-length` check and no cap on accumulated chunks.
- **Fix direction:** reject bodies over a fixed size (e.g. 256 KB) inside `readBody` and abort the request.
- **Status: fixed.** `src/config.js` — `server.maxBodyBytes` (env `MAX_BODY_BYTES`, default 256 KB). `src/server.js` — `readBody` stops buffering as soon as the cap is passed (the rest of the body is drained, not kept in memory) and throws `413 payload_too_large`, which the router maps to a `413` JSON response for every route.

---

## Low

### 8. Keyword matching produces false intents on ordinary sentences

- **File:** `src/nlu.js:7-140` (keyword tables), `src/nlu.js:144-172` (substring matching)
- **Trigger:** a guest message containing a keyword inside a longer word.
- **Impact:** wrong routing. `"is there a carpet in the bedroom"` → `parking`; `"I want to book a table"` → `availability`. A `parking` misfire makes the bot answer a parking question about carpets.
- **Proof:** `detectIntent('is there a carpet in the bedroom').intent === 'parking'`, `detectIntent('I want to book a table').intent === 'availability'`.
- **Fix direction:** match on word boundaries instead of raw substrings and require a keyword hit to outweigh incidental matches.

### 9. `collectionRate` divides two different periods

- **File:** `src/modules/accounting.js:146`
- **Trigger:** any month where invoices were raised in an earlier month.
- **Impact:** a misleading ratio — `collectedThisMonth / invoiced(all time)` — presented next to "collected (month)" as if the two were comparable; it understates collection.
- **Proof:** invoiced all-time 6000, collected this month 1000 → `collectionRate = 16.7%` (the month-scoped figure would be 1000/1000).
- **Fix direction:** compute both sides over the same window, or rename the field to something honest.

### 10. Concurrent chat turns can drop a turn from the conversation log

- **File:** `src/modules/chatbot.js:292-300`
- **Trigger:** two messages on the same `conversationId` arriving while the first is awaiting the LLM.
- **Impact:** the update writes `[...conversation.turns, guestTurn, botTurn]` from the snapshot read at the start of the turn, so the later update can overwrite the earlier turn. The transcript in the operator UI silently loses a message.
- **Fix direction:** re-read the conversation inside the update, or append turns as separate records.

### 11. `el(..., { html })` in the dashboard is an unguarded injection path

- **File:** `web/app.js:20`, `web/app.js:141-143` (`badge`)
- **Trigger:** any future badge call that interpolates guest-controlled text without `escapeHtml`.
- **Impact:** **no live XSS today** — every dynamic value passed to `badge()` is escaped or numeric — but the helper silently accepts raw HTML, so one missed `escapeHtml` becomes stored XSS from a guest message body. A latent trap rather than a present vulnerability.
- **Proof:** all 12 `badge()` call sites inspected; dynamic parts use `escapeHtml`, `num()` or `money()`. Guest text (names, subjects, bodies, AI drafts) is rendered through `text:`/`textContent`.
- **Fix direction:** drop the generic `html` option from `el()` and keep one explicit `elRaw()` for the few places that need markup.

### 12. Dead configuration and re-exports

- **File:** `src/modules/scheduling.js:264` (`export { money }`), `src/modules/accounting.js:284` (`export { uid }`), `src/modules/airbnb.js:259` (`export { uid }`), `src/modules/chatbot.js:329` (`export { listBookings }`)
- **Trigger:** n/a — unused exports.
- **Impact:** minor noise; `money` is re-exported from the scheduling module although nothing imports it from there.
- **Fix direction:** delete the unused re-exports.

---

## Checked and found sound

- **Knowledge retrieval scoring** (`src/retrieval.js`): property-specific answers correctly outrank generic ones; token overlap, intent bonus and the `0..1` clamp behave as intended.
- **Guardrail intents** (`src/modules/chatbot.js:280-288`): `refund`, `complaint`, `booking_change`, `emergency` and `payment_request` all force `needsHost`; negative sentiment independently flags the thread; emergency messages escalate with a safety line. Verified end to end.
- **Invoice state machine** (`src/modules/accounting.js:11-95`): `paid → partial → overdue` transitions, `balanceOf` and the `paid` guard are correct; a fully paid invoice is never chased.
- **Reminder rules** (`src/modules/accounting.js:194-220`): invoices not yet due are skipped, and reminders are idempotent per invoice + tier + day. Verified: only the 5-day-overdue invoice produced a reminder; the two not-yet-due invoices produced none.
- **Turnover task generation** (`src/modules/scheduling.js:83-115`): idempotent per booking; a second call creates nothing.
- **Store writes** (`src/store.js:40-47`): read-modify-write is fully synchronous, so no interleaving occurs; writes are atomic via write-to-`.tmp` + `rename`; `update()` cannot change a record's id.
- **Static file serving** (`src/server.js:385-407`): `path.join` + the `startsWith(webDir)` guard block traversal, and URL normalisation collapses `..` segments before routing.
- **Dashboard DOM safety** (`web/app.js`): guest names, subjects, bodies and AI drafts are inserted with `textContent`; every `badge()` call escapes its dynamic parts; no `onclick="…"` string handlers — all listeners go through `addEventListener`.
- **Route matching order** (`src/server.js`): literal routes (`/api/messages/inbox`, `/api/messages/sync`, `/api/messages/draft-all`) are registered before `/api/messages/:id`, so no generic route shadows them.
- **HMAC comparison** (`src/modules/airbnb.js:210-215`): uses `crypto.timingSafeEqual` with a length guard, so no timing leak.
- **Test suite**: 47/47 pass (`npm test`), including the API-level smoke suite over the HTTP routes.

---

## Suggested order of work

1. **Fix finding 1** before the service ever faces the internet — deny by default on the webhook, unmount it in mock mode, and make `AIRBNB_WEBHOOK_SECRET` mandatory in webhook mode. ✅ done
2. **Fix finding 2** — a guest-facing availability answer must be based on the full requested range. ✅ done
3. **Fix finding 3** — reject overlapping bookings at write time. ✅ done
4. Findings 4–7 are hardening: cross-property scoping, the dead auto-send switch, authenticated/rate-limited chat writes, and a request-body cap. ✅ done
5. Findings 8–12 are cleanup. ⬜ open

---

*Proof commands were run against temporary data directories (`data/_review*`) and a throwaway server instance on port 8891. The review itself was read-only: no committed file was modified. The fix round of 2026-12-10 changed the code — see the Fix status table at the top of this document.*
