# Membership card presentation

The customer web card and merchant designer now share `src/views/membership.ts`.
The hierarchy is merchant identity and member name, decorative branding artwork,
tier/discount, a horizontal progress meter, exact qualification text and a large
plain QR. There are no stamp rewards, redeemable balances or invented expiry dates.

`src/cards/membership.ts` obtains qualification exclusively from `tierState`.
The meter uses the current tier interval, clamps to 0–100%, and completes at the
highest tier. Single-tier merchants show their fixed discount on all drinks and
do not suggest another tier. Tier badges use published tier colors. The card's
foreground and meter accent retain readable contrast even for low-contrast admin
color selections.

## Designer and persistence

Open **Card designer** at `/staff/design`. Branding includes the existing logo
and tagline plus optional banner artwork, background and accent colors. Use the
preview's tier selector or qualifying-purchase input to inspect sample states.
Sample QR codes are labeled and cannot identify a real customer. Tier names,
thresholds and tier colors remain in **Loyalty program** (`/staff/loyalty`).

Artwork uses the existing PNG/JPEG/WebP upload pipeline: 3 MB limit, bounded pixel
count, single-frame validation, metadata-stripping PNG conversion, merchant-owned
asset IDs and immutable asset paths. Banners are bounded to 1600×600; logos remain
bounded to 512×512. Unsupported SVG/animated/corrupt uploads are rejected. The
generated neutral fallback artwork contains no merchant/provider logo or reward
symbols. The QR has its own white quiet zone, no artwork overlay and the original
opaque token; the QR download route is unchanged.

The optional MongoDB document fields are `heroUrl`, `cardBackgroundColor` and
`cardAccentColor`. Missing fields have presentation defaults, so no backfill is
required. The existing Prisma schema remains a development type-generation input;
MongoDB remains the runtime persistence layer. No SQL migration is added.
Existing clients may omit the new optional design settings. Publication uses the
existing restaurant lock, revision checks, card invalidation and durable wallet
outbox transaction. Previews and uploads do not publish a design.

## Safe preview and screenshots

After installing dependencies, run `pnpm db:generate` to refresh the development
types for the optional document fields. This does not connect to or migrate a database.

Use the separate test database setup in [TIER_ACCEPTANCE.md](TIER_ACCEPTANCE.md).
Do not point fixture commands at the application database.

```sh
# Explicit TIER_FIXTURE_URI must select a separate database ending in _test.
NODE_ENV=development pnpm fixtures:tiers
NODE_ENV=development pnpm dev:acceptance
```

The fixture command prints real test-card routes. The isolated preview app is at
`http://127.0.0.1:3001`; log in with `tier-a-admin@example.test` and password
`tier-test-only-2026`. Use Wallet enrollment for new sample cards and Card designer
for branding. Neither command targets live data by default; both refuse production
and require an explicit separate test target.

With `MONGODB_TEST_URI` set to the dedicated local replica set:

```sh
pnpm test:membership
pnpm test:acceptance
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

`test:membership` writes screenshots to `.cache/card-redesign/`: starting,
threshold, midpoint, highest tier, single-tier merchant, designer mobile/desktop,
and Arabic long names at 320px. The screenshot QR is decoded back to the original
test token. Browser tests also exercise upload, preview without publication,
publish, card/outbox revisions and matching native payload values. Existing tier
browser tests cover card refresh and downgrade following a full refund.

## Native wallet limits

Apple keeps its store-card customer, tier, discount, purchase-count and progress
fields; its signed strip artwork contains the decorative banner and a meter.
Google retains native account/tier/discount/progress fields and QR barcode, using
the same generated artwork as its hero image. Configured colors and branding
flow through the existing signing/synchronization and asynchronous update paths.
Essential dynamic values remain text fields rather than being baked into images.

Apple and Google control field placement, text truncation, image sizing, barcode
placement and accessibility. The native passes cannot reproduce the web layout
pixel-for-pixel. Signed local Apple packages and Google payloads are verified with
test identities; real-device layout and live refresh remain **blocked** until live
provider credentials, issued passes and devices are supplied. Mock delivery does
not prove device refresh. No provider setup or enrollment enablement was changed.

No deployment, live merchant design publication or live database changes were
performed for this redesign.

## Changed files and executed checks

- Shared model/layout: `src/cards/membership.ts`, `src/views/membership.ts`,
  `src/views/card.ts`, `src/views/designer.ts`, `public/membership.css`.
- Designer configuration/publishing: `src/cards/settings.ts`, `src/cards/assets.ts`,
  `src/db/cardDesign.ts`, `src/db/mongo.ts`, `prisma/schema.prisma`,
  `src/routes/cardDesigner.ts`, `public/designer.js`.
- Rendering and wallets: `src/cards/presentation.ts`, `src/cards/preview.ts`,
  `src/render/membershipBanner.ts`, `src/render/card.ts`, `src/render/colors.ts`,
  `src/wallet/apple.ts`, `src/wallet/payload.ts`, `src/commerce/tiers.ts`.
- Routes/localization/assets: `src/routes/card.ts`, `src/routes/staff.ts`,
  `src/routes/pwa.ts`, `src/views/workspace.ts`, `src/i18n/index.ts`, `public/staff-sw.js`.
- Verification: new unit, integration and browser membership suites; updated
  Apple/Google unit fixtures and tier browser assertions; `package.json` adds
  `test:membership`. README and TIER_PROGRAM link/document the new presentation.

Executed against disposable MongoDB and Chromium: **158 unit tests, 20 targeted
integration tests and three browser workflows passed** across the verification
runs. Typecheck, lint, both build stages and formatting checks passed. Screenshots
were inspected at 390px, 320px Arabic/RTL and desktop designer widths. The physical
camera/device wallet checks were not executed and remain blocked as noted above.
The entire historical integration suite and Docker deployment smoke were not run.
