> Historical reference: setup and feature contracts may be superseded. Follow [README](README.md) and [DEPLOYMENT](DEPLOYMENT.md); local database instructions are retired.

# V2 · Delivered scope and setup

The delivered milestones cover role-based access, assisted merchant setup, manual menus,
purchase recording, versioned rewards, redemption, and partial/full refunds.
[V2_PLAN.md](V2_PLAN.md) remains the full product roadmap; [V2_REWARDS.md](V2_REWARDS.md)
documents the implemented reward and refund rules.

## Delivered

| Area             | Implemented behavior                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| Roles            | `OPERATOR`, `RESTAURANT_ADMIN`, `SUPER_ADMIN`; server-side page/API authorization                    |
| Operator         | Scanner-only navigation, drink/variant selection, quantities, quote, purchase confirmation           |
| Restaurant admin | Overview, scanner, menu/purchase history, staff access, existing card designer                       |
| Super admin      | Searchable merchant/customer-membership directory and explicit merchant workspaces                   |
| Onboarding       | Draft merchant with country, currency and timezone; manual menu; staff invitations; activation       |
| Invitations      | Hashed 48-hour single-use tokens, revocation, password setup, scoped roles                           |
| Staff management | Change role or disable account, revoke existing sessions, preserve a last active admin               |
| Menu             | Up to 100 purchasable drink/variant rows, categories, listed prices, optimistic publication revision |
| Currencies       | QAR/DZD two-decimal amounts and TND three-decimal amounts, stored in integer minor units             |
| Purchases        | Up to 50 drinks per basket, immutable line/price snapshots, server-computed tier discount            |
| Reliability      | Transaction locks, payload-bound idempotency, stale quote detection, pending-basket recovery         |
| History          | One linked drink event per purchased unit; existing card/wallet/count-based tier logic preserved     |
| Audit            | Merchant creation/activation/context selection, invitations, staff changes, and menu publication     |
| Languages        | English and Arabic labels with mobile/RTL support                                                    |

**Loyalty program** now offers legacy drink-count tiers, spend-based points redeemable for a fixed
discount, and buy-X-get-a-selected-drink rewards. Settings are versioned. The scanner supports one
reward per purchase and checks the pre-purchase balance atomically. **Purchases and refunds** gives
admins a paginated history and partial/full refund workflow with replay protection.

Customer cards and Apple/Google Wallet payloads show the current reward balance. Refunds append
reversal entries and can create a negative balance when previously earned points have already been
spent. Legacy drink history is retained and never automatically converted to spend-based points.
OCR/CSV, commercial agreements, billing statements, and expanded analytics remain upcoming milestones.
WhatsApp setup and provider verification have been removed from the current product scope.

Listed prices are treated as the merchant's displayed amounts, including any embedded tax. No tax
breakdown or separate tax calculation is applied. Legacy programs use the pre-purchase tier percentage,
rounded once to the nearest minor currency unit (half up). Spend/stamp programs apply their reward
instead of stacking a tier discount. Newly earned rewards apply to subsequent purchases.
Reports describe operator-confirmed purchases and externally handled refunds, not payment-provider
reconciliation. The existing overview's drink metrics remain gross confirmation counts; use the
purchase/refund history for reversals and the customer card for the net balance.

## Existing workspace and database setup

MongoDB indexes and the singleton Apple update clock are installed idempotently:

```sh
pnpm db:init
```

For an existing PostgreSQL installation, use the separate PostgreSQL-to-MongoDB import and cutover
procedure in [DEPLOYMENT.md](DEPLOYMENT.md). It preserves the V2 purchases, immutable reward entries,
refunds, customer/pass IDs, and legacy loyalty behavior; do not run the retired Prisma migration
commands against MongoDB.

**Existing staff become `OPERATOR`.** Assign restaurant owners explicitly using the platform
workspace below. The demo seed explicitly assigns `RESTAURANT_ADMIN`; an omitted seed role creates
an operator and does not replace a role on an existing user. Do not rerun a merchant seed merely to
change access, because seeding also rewrites settings and listed credentials.

No live database was migrated as part of this change. Complete the documented backup, dry-run,
write-freeze, validation, cutover, and rollback steps with the database owner.

## Create the first super admin

Set these environment variables using your usual local/secret-management mechanism:

- `FIDELITY_ADMIN_EMAIL`
- `FIDELITY_ADMIN_NAME`
- `FIDELITY_ADMIN_PASSWORD` — at least 12 characters and at most 72 UTF-8 bytes

Then run:

```sh
pnpm admin:bootstrap
pnpm dev
```

The bootstrap command creates a new platform account with no restaurant assignment. It does not
overwrite an existing email/account and does not print the password. Remove the bootstrap password
from the environment after use. Production builds can run `node dist/ops/bootstrap-admin.js`.

If `pnpm` is unavailable, use `corepack pnpm` or the fallback described in [README.md](README.md).

## Try the workflow

1. Sign in at `/staff/login` with the super admin; the landing page is `/platform`.
2. Create a merchant with country, currency and IANA timezone. Its enrollment page stays unavailable
   while it is a draft.
3. In **Menu**, add each drink/size as a row, then publish. Publication enables purchase-aware scanning
   and fixes the merchant currency. Later price/name changes retain historical purchase snapshots.
4. In **Staff access**, create a `RESTAURANT_ADMIN` invitation for the owner. Copy/share the link;
   this milestone does not send invitation email automatically.
5. The owner opens the link, chooses a password, and accepts it. The link cannot be reused.
6. Use **Card designer** for branding and legacy tiers, and **Loyalty program** to choose the reward
   mode, earning rate, redemption cost/value, and selected reward drink. Review and acknowledge terms.
7. Activate the merchant from its Menu page as super admin. Activation requires a published menu
   and at least one enabled restaurant admin.
8. Invite operators from Staff access. Operators land directly on the scanner.
9. Enroll a customer through `/join/:slug`, then scan their QR or use manual-token entry.
10. Select drinks and quantities, optionally choose **Use reward**, select **Review purchase**, then confirm payment received.
11. Check the new balance and open **Purchases and refunds** to inspect history or record a return.

To assign an existing restaurant's owner after migration, open that merchant from `/platform`, go to
Staff access, and change the correct existing operator to Restaurant admin. Access changes sign the
affected user out, including changes made to the currently signed-in user.

Super-admin merchant context is stored in the session and is visible in the workspace header. CSRF
tokens bind to that context, so an old tab cannot submit a mutation to a newly selected merchant.
Refresh other open tabs after switching merchants. Operator/admin accounts always use their assigned
restaurant, never a browser-supplied tenant ID.

## API map

All administration mutations require JSON and `X-CSRF-Token`; invitation acceptance uses a protected
HTML form. Existing designer logo upload remains multipart. Session cookies are required except for
the invitation acceptance flow.

| Method     | Path                                   | Required access                                               |
| ---------- | -------------------------------------- | ------------------------------------------------------------- |
| GET        | `/platform`                            | Super admin; `q` and `offset` support directory search/paging |
| POST       | `/api/platform/merchants`              | Super admin                                                   |
| POST       | `/api/platform/merchants/:id/open`     | Super admin; selects session context                          |
| POST       | `/api/platform/merchants/:id/activate` | Super admin                                                   |
| GET        | `/staff/menu`, `/staff/team`           | Restaurant admin or scoped super admin                        |
| GET        | `/api/staff/catalogue`                 | Any staff member in their merchant context                    |
| POST       | `/api/staff/menu`                      | Restaurant admin or scoped super admin                        |
| POST       | `/api/staff/invitations`               | Restaurant admin or scoped super admin                        |
| POST       | `/api/staff/invitations/:id/revoke`    | Restaurant admin or scoped super admin                        |
| POST       | `/api/staff/team/:id`                  | Restaurant admin or scoped super admin                        |
| GET / POST | `/staff/accept`                        | Valid invitation and login-form CSRF for acceptance           |
| POST       | `/api/staff/quote-purchase`            | Any staff member in their merchant context                    |
| POST       | `/api/staff/confirm-purchase`          | Any staff member in their merchant context                    |

Confirmation carries the exact basket, idempotency key, menu/program revisions, and quoted prior
points. Same-key/same-payload retry returns the original response even after a later menu edit.
Changed payloads conflict. A changed menu, program or customer balance requires a fresh quote.
The legacy `/api/staff/confirm-drink` endpoint rejects new writes once purchase mode is enabled,
while preserving legitimate retries of older legacy confirmations.

## Verification

```sh
pnpm typecheck
pnpm lint
pnpm test:all
pnpm test:domain-coverage
pnpm exec playwright install chromium
pnpm smoke:v2
pnpm build
```

`test:all` covers unit and integration suites. The dedicated browser project is run by `smoke:v2`
after Chromium installation, including in CI. Domain coverage runs separately to avoid instrumenting
the expensive QR-image tests while retaining the existing 100% threshold. Both integration and browser verification create
isolated databases through `MONGODB_TEST_URI`, which must target a local replica set and database
ending in `_test`.

New coverage includes role/API denial, context-bound CSRF, invitations/activation, session revocation,
last-admin protection, currency precision, menu ownership/revisions, duplicate purchases, stale
quotes, immutable price history, and a real mobile browser lost-response/reload recovery flow.

## Next milestones

1. Further loyalty options: expiration, selective earning eligibility, additional reward types,
   cost simulation, and an explicit cross-program balance-conversion workflow. Current modes lock
   after the first reward-program purchase and do not expire balances.
2. Reviewed OCR/CSV menu ingestion and a fuller resumable onboarding wizard.
3. Commercial agreements, billable usage, statements, and recorded external payments.
4. Expanded customer/product reporting and pilot measurements from the V2 plan.
