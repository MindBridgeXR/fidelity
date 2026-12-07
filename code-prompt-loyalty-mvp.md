# Project: QR → Wallet Loyalty Card (MVP)

You are a senior full-stack engineer. Build the MVP described below from scratch in this repository. Work in the phases listed at the end. **Complete one phase at a time, run the tests, summarize what you did, and stop for my review before starting the next phase.** Keep the code simple, readable and boring: no microservices, no premature abstractions.

## 1. Product summary

A restaurant (multi-restaurant ready, but only a few at first) gives customers a digital loyalty card in Apple Wallet or Google Wallet. No app.

1. **Enrollment:** the customer scans a QR code at the restaurant → mobile web form (name + phone) → the system creates a wallet card and offers "Add to Apple Wallet" or "Add to Google Wallet".
2. **The card:** shows a row of N drink icons (N is set per restaurant). Each confirmed drink fills one more icon. The card also shows the customer's current rank and discount, and its color changes with the rank (starts at rank 0, 0% discount, red). The card carries a QR code with an opaque random token.
3. **Staff scanner:** a separate login-protected web app (PWA) for restaurant staff. Staff scan the customer's wallet QR, see name / rank / discount to apply, then tap **Confirm drink**. The backend records the drink, adds one point, recomputes icons and rank, and pushes the updated card to the customer's wallet.

Everything restaurant-specific (icon count, ranks, discounts, colors, logo) is configured at onboarding and stored in the database. No admin UI yet: provide a seed script that reads a JSON file.

## 2. Tech stack (use exactly this unless something is impossible)

- Node.js 20+, TypeScript (strict), ESM
- **Fastify** for the HTTP server
- **PostgreSQL** + **Prisma** (migrations committed)
- `passkit-generator` for Apple `.pkpass` files
- `googleapis` / `google-auth-library` for Google Wallet (Loyalty class + object, "Save to Google Wallet" signed JWT link)
- `sharp` to render the drink-icon strip image (SVG → PNG)
- `zod` for request validation, `pino` for logging
- Frontend: plain server-rendered HTML + a little vanilla JS (no React). The scanner uses `html5-qrcode`.
- Tests: `vitest` (unit tests for rules, integration tests for the API with a test DB)
- `docker-compose.yml` for local Postgres; `.env.example` listing every variable
- Package manager: pnpm

## 3. Domain rules

- **Points** = total number of `drink_events` for a pass (lifetime). Never store a mutable balance; derive it from the append-only ledger (a cached counter column is allowed only if updated in the same DB transaction).
- **Icons filled** = `points % N` for the current card, except when `points > 0 && points % N === 0`, in which case show all N filled (card complete). The icon display never exceeds N.
- **Rank** is chosen from the restaurant's `tiers` by the highest `min_points` that is ≤ lifetime points. Tier 0 always exists (`min_points = 0`, default name "Bronze", 0%, red).
- **Discount timing:** the discount shown to staff and applied to the current purchase is the rank the customer had *before* this drink is confirmed. After confirming, recompute the rank for the next visit.
- **Duplicate sign-up:** `(restaurant_id, phone)` is unique. If the phone already exists, return the existing card instead of creating a new one. Normalize phones to E.164 (use `libphonenumber-js`; accept a default country from restaurant config).
- **Abuse protection:** a pass cannot receive more than one drink within a configurable cooldown (default 120 s, per restaurant). The confirm endpoint is idempotent via a client-generated `idempotencyKey`.
- **QR content:** only a random 128-bit token (base64url). Never put the phone number or name in the QR.

## 4. Data model (Prisma)

```
Restaurant   id, slug (unique), name, logoUrl, brandColor, stampCount (N),
             defaultCountry, cooldownSeconds, iconSvg (the drink icon, optional)
Tier         id, restaurantId, name, minPoints, discountPct, color   (unique restaurantId+minPoints)
StaffUser    id, restaurantId, email (unique), passwordHash, name
Customer     id, restaurantId, name, phoneE164, createdAt   (unique restaurantId+phoneE164)
Pass         id, customerId (unique), token (unique), appleSerial (unique),
             googleObjectId (unique), createdAt
AppleDevice  id, deviceLibraryId, pushToken
AppleRegistration  passId, deviceId   (unique pair)
DrinkEvent   id, passId, staffUserId, idempotencyKey (unique), createdAt   (append-only)
```

## 5. HTTP API

Public (customer):
- `GET /join/:slug` → sign-up page (restaurant logo + colors, name + phone form)
- `POST /join/:slug` → create or fetch customer + pass; redirect to `/card/:token`
- `GET /card/:token` → page with "Add to Apple Wallet" / "Add to Google Wallet" buttons (show the Apple button on iOS, Google on Android, both on desktop)
- `GET /card/:token/apple.pkpass` → generated pass
- `GET /card/:token/google` → redirects to the Google "Save to Wallet" URL

Apple PassKit web service (required for live updates; follow Apple's spec exactly):
- `POST   /v1/devices/:deviceId/registrations/:passTypeId/:serial`
- `DELETE /v1/devices/:deviceId/registrations/:passTypeId/:serial`
- `GET    /v1/devices/:deviceId/registrations/:passTypeId?passesUpdatedSince=`
- `GET    /v1/passes/:passTypeId/:serial` (honor `If-Modified-Since`)
- `POST   /v1/log`
- Authenticate with the `authenticationToken` stored in the pass.

Staff:
- `GET /staff/login`, `POST /staff/login` (session cookie, httpOnly, sameSite=lax, bcrypt/argon2)
- `GET /staff/scan` → scanner PWA
- `POST /api/staff/lookup` `{ token }` → `{ customerName, rank, discountPct, points, iconsFilled, stampCount, cooldownRemainingSeconds }`
- `POST /api/staff/confirm-drink` `{ token, idempotencyKey }` → same shape plus `rankUp: boolean`; triggers wallet update

Health: `GET /healthz`.

## 6. Wallet card design

**Apple (storeCard):** logo, restaurant name, strip image (the drink-icon row), secondary fields for rank and discount, primary field for customer name, QR barcode (token), background color = current tier color. Generate a high-quality 2x/3x strip.
**Google (Loyalty object):** hero image = the same strip image (hosted at a public URL), text modules for rank/discount, barcode type QR with the token, `hexBackgroundColor` = tier color.

**Strip image renderer** (`src/render/strip.ts`):
- Input: `{ stampCount, filled, iconSvg?, filledColor, emptyColor, bgColor }`
- Output: PNG buffer. Draw N drink icons in a clean grid (up to 2 rows for N > 6), filled = solid color, empty = outlined/greyed.
- There are only N+1 possible fill states per restaurant/tier color, so **cache rendered PNGs on disk keyed by a hash of the input** and serve them from `GET /assets/strip/:hash.png`.
- Provide a default drink icon (a simple cup SVG) if the restaurant has none.

**Updating cards after a confirmed drink:**
- Apple: bump the pass `lastUpdated`, send an empty APNs push to every registered device push token for that pass. (Wrap APNs in an interface so it can be mocked in tests.)
- Google: `PATCH` the loyalty object (hero image, text modules, background color).
- Wallet updates run after the DB transaction commits and must not fail the confirm request. Log failures and retry in a simple in-process queue with backoff.

## 7. Security and quality requirements

- Validate every input with zod. Rate-limit `/join` (per IP) and `/api/staff/*` (per user).
- Staff endpoints require a valid session and may only access passes of their own restaurant.
- No PII in logs (mask phone numbers). Secrets only through env vars. Never commit certificates.
- All confirm-drink work (idempotency check, cooldown check, insert event) happens in **one DB transaction**.
- Return clear, user-friendly errors (for example "Drink already added 40 seconds ago").
- Arabic and English support: the sign-up page and scanner should support RTL layout and use a `lang` query param or the `Accept-Language` header. Keep all UI strings in one `i18n` file.
- Lint (eslint) + prettier + `pnpm test` + `pnpm typecheck` must pass.

## 8. Environment variables (put in `.env.example`)

```
DATABASE_URL=
BASE_URL=https://localhost:3000
SESSION_SECRET=

# Apple Wallet
APPLE_PASS_TYPE_ID=
APPLE_TEAM_ID=
APPLE_SIGNER_CERT_PATH=
APPLE_SIGNER_KEY_PATH=
APPLE_SIGNER_KEY_PASSPHRASE=
APPLE_WWDR_CERT_PATH=
APPLE_APNS_KEY_PATH=      # or reuse the pass certificate
APPLE_APNS_KEY_ID=

# Google Wallet
GOOGLE_ISSUER_ID=
GOOGLE_SERVICE_ACCOUNT_JSON_PATH=
```

If Apple or Google credentials are missing, the app must still run: the corresponding endpoints return a clear 503 message, and a `WALLET_MOCK=true` mode returns a simple HTML preview of the card so the rest of the flow can be developed and tested without credentials.

## 9. Seed file format (`seed/restaurant.example.json`)

```json
{
  "slug": "demo-cafe",
  "name": "Demo Café",
  "brandColor": "#B71C1C",
  "stampCount": 8,
  "defaultCountry": "QA",
  "cooldownSeconds": 120,
  "tiers": [
    { "name": "Red",    "minPoints": 0,  "discountPct": 0,  "color": "#C62828" },
    { "name": "Bronze", "minPoints": 10, "discountPct": 5,  "color": "#8D6E63" },
    { "name": "Silver", "minPoints": 25, "discountPct": 10, "color": "#78909C" },
    { "name": "Gold",   "minPoints": 50, "discountPct": 15, "color": "#F9A825" }
  ],
  "staff": [{ "email": "staff@demo.cafe", "name": "Sara", "password": "change-me" }]
}
```

Tier thresholds (`minPoints`) are **absolute lifetime drink counts**.

## 10. Suggested project structure

```
src/
  server.ts            app bootstrap
  config.ts            env parsing (zod)
  db/                  prisma client + helpers
  domain/              pure functions: points, icons, tiers, cooldown  (100% unit tested)
  routes/              join.ts, card.ts, appleWebService.ts, staff.ts
  wallet/              apple.ts, google.ts, update.ts, apns.ts
  render/              strip.ts, defaultIcon.ts
  views/               html templates (tagged template strings are fine)
  i18n/                en.ts, ar.ts
prisma/schema.prisma
seed/                  seed.ts + restaurant.example.json
tests/
docker-compose.yml
README.md              setup, env, how to get Apple/Google credentials, how to test on a phone
```

## 11. Phases (stop after each one)

**Phase 1: Foundation + logic, no wallets.**
Project setup, Docker Postgres, Prisma schema + migration, seed script, `domain/` pure functions with thorough unit tests (points, icons filled, rank, discount timing, cooldown), the sign-up flow, and `GET /card/:token` showing an HTML preview of the card (use the strip renderer). Done when: seed → open `/join/demo-cafe` → submit → see the card preview; tests pass.

**Phase 2: Staff scanner + confirm-drink.**
Staff login, scanner PWA, `lookup` and `confirm-drink` with the transaction, idempotency, cooldown, and rank-up result. The card preview page auto-refreshes (polling) to reflect changes. Integration tests for double-scan, cooldown, wrong-restaurant access and rank-up. Done when: a staff user can scan a QR in the browser and the preview card updates.

**Phase 3: Google Wallet.**
Create the loyalty class, create the object on sign-up, generate the save link, and PATCH on every confirmed drink. Include a README section on creating the issuer account and service account.

**Phase 4: Apple Wallet.**
Generate `.pkpass`, implement the PassKit web service endpoints, APNs push on update. Include a README section on creating the Pass Type ID certificate and getting the WWDR certificate. Remind me that it needs HTTPS reachable from the phone (suggest a tunnel for local testing).

**Phase 5: Hardening.**
Rate limits, i18n/RTL polish, structured logging, error pages, a `GET /api/staff/stats` endpoint (customers total, drinks today), Dockerfile, and a deployment note.

## 12. How I want you to work

- Before writing code in each phase, post a short plan (files you'll create, key decisions). Then implement.
- If a requirement is ambiguous, pick the simplest sensible option, note the assumption in the README under "Assumptions", and continue. Only ask me when it blocks the work.
- Don't add features beyond this spec (no payments, no marketing, no analytics).
- Finish each phase with: what changed, how to run it, how to test it, and what's next.

Start with **Phase 1**.
