# Cashier discount confirmations

The merchant Dashboard links to Card Scanner (`/staff/scan`). Scan the wallet QR,
apply the displayed discount in the external POS, then select **Confirm discount
granted**. This is a cashier attestation: without POS integration Fidelity cannot
independently prove that a sale occurred or that its discount was applied.

Only trusted `Customer.mobileVerifiedAt` data enables confirmation. Existing
customers remain unverified; neither a readable QR nor wallet mock mode grants
verification. Mandatory SMS verification is now implemented through Twilio Verify;
see [SMS verification setup](SMS_VERIFICATION.md). Existing customers must verify
through their merchant enrollment flow; they are never automatically verified.

Mobile verification is mandatory. Temporary cashier verification bypass settings have been removed.

Older cards may additionally require the explicit tier-progress backfill described
in [Tier rules and transition](TIER_PROGRAM.md). The scanner reports
`TIER_MIGRATION_REQUIRED` separately from `PROGRAM_UNAVAILABLE`; a valid published
program does not mean historical card progress has been converted. Review the
dry-run report before applying a merchant-scoped backfill. It preserves QR and
wallet identifiers and legacy reward balances, and does not verify mobile numbers.

Each accepted confirmation earns one qualifying purchase point. Its recorded
discount is the tier shown before confirmation; an unlocked tier applies to the
next purchase. The event has no sale amount, currency, basket, or payment status.
It contributes to progress and activity, but never monetary sales totals.

## Safety and corrections

- Server-side checks cover staff scope, membership, verification, merchant status,
  entitlement, and the published program. Master support uses the explicit
  `/platform/merchants/:merchantId/scan` workspace.
- Opaque scan sessions expire after two minutes and bind the staff member,
  merchant, membership, card version, program revision, and displayed discount.
  Expired or changed details require a new explicit confirmation.
- The scan is consumed in the same transaction as the immutable event, progress,
  card revision, wallet outbox, and audit entry. Idempotent retries recover the
  committed result. Concurrent staff requests and new scans obey the cooldown.
- Pending requests retain their session and idempotency key in browser session
  storage through reloads. Retry after an uncertain network response; success is
  shown only after the server confirms it. Browser storage must be available for
  recovery across reloads.
- Purchases and refunds history includes **Void loyalty confirmation**. Enter a
  reason to reverse exactly one point and refresh the current tier/card. The
  original event and audited void remain. Refund or cancel any payment separately
  in the POS. Existing detailed purchases and refunds retain their accounting.
- Apple/Google delivery remains asynchronous through the durable outbox. QR and
  wallet identities stay unchanged.

## Isolated manual test

Use Node 22 and an isolated Mongo replica-set database ending in `_test`. The
fixture command refuses production mode and the application's configured database.
It creates a dedicated verified member, without verifying existing customers.

```sh
export NODE_ENV=development
export TIER_FIXTURE_URI='mongodb://127.0.0.1:27018/cashier_preview_test?replicaSet=fidelity-test&directConnection=true'
pnpm fixtures:cashier
TIER_FIXTURE_PORT=3002 pnpm dev:acceptance
```

The fixture prints the verified and unverified card paths/tokens. Sign in at
`http://127.0.0.1:3002/staff/login` with `billing-paid@example.test` and
`billing-test-only-2026`. These credentials belong only to the isolated fixture.

1. Open Card Scanner from Dashboard. Click Scan, allow camera access, and scan
   the verified fixture's wallet/card QR on another device. Manual token entry is
   available if camera access fails. Camera use requires a secure browser context.
2. Check **Verified**, the customer name, Starter tier, and **Apply 15% off all
   drinks**. Scanning must leave progress unchanged.
3. Apply the discount manually in your test POS, then confirm. Check one new point
   and the recorded discount. A second confirmation reaches Silver, still records
   15% for that purchase, and shows 20% for the next purchase.
4. Disconnect during a confirmation and retry/reload. Progress must increase only
   once. Wait over two minutes before confirming a fresh scan to check that
   refreshed details require a second click.
5. Open Purchases and refunds, void the confirmation with a reason, and check the
   one-point reversal, preserved event/void history, and unchanged monetary totals.
6. Scan the unverified fixture: **Mobile verification required**, confirmation
   disabled. Check Arabic, narrow screens, and camera-denial/manual fallback.

Physical camera performance and native Apple/Google delivery require device
testing. Automated browser checks simulate QR decoding and camera denial.

## Focused checks

```sh
pnpm typecheck
pnpm build
MONGODB_TEST_URI='mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true' pnpm test:cashier
```

Tests create and drop unique isolated databases. They cover verification, merchant
scope, trusted discounts, one-point confirmations, retries and concurrency,
threshold crossings, expiry/program changes, subscriptions, transactional rollback,
audited voids, card/wallet values, monetary reporting, and mobile English/Arabic UI.
These tests do not verify live customers or migrate live loyalty data. Existing
cards may require the separately reviewed and authorized backfill described above.
