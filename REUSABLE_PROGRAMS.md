# Reusable loyalty programs and two staff roles

This is the current contract; it supersedes the role names and merchant-local tier editors described in older guides. The application still uses the existing MongoDB adapter, authentication, dashboards, billing services and durable wallet outbox. The PostgreSQL-shaped Prisma schema remains development type generation only.

## Behavior

- Exactly two staff roles are accepted: `MASTER_ADMIN` and `MERCHANT`. Memberships are end-user data, not staff roles. One login page reads trusted server-side role and merchant ownership, then sends masters to `/platform` and merchants to `/staff/stats`. External and unauthorized return paths are ignored. Invalid or unmigrated staff roles and missing merchant ownership fail closed.
- Merchants have three primary navigation items: Dashboard, Card Scanner, Card Designer. The contextual **Subscription & billing** Dashboard link retains own read-only plan, price, interval, payments, coverage/grace dates and entitlement. Merchants cannot record payments, change subscriptions, grant access, change roles or read another merchant's billing. Billing rules, fees and manual collection are unchanged.
- Former operators become full `MERCHANT` accounts and gain merchant card-designer publication and the same own-merchant operational/history permissions as other merchants. Account role/ownership changes and disabling revoke that account's sessions. Staff access is managed under company **Staff and access**; merchant invitations issue only `MERCHANT` accounts. Bootstrap creates `MASTER_ADMIN` accounts using the existing environment variables.
- Independent `TierProgram` entities have name, description, draft tiers, status and publication revision. Immutable `TierProgramRevision` records retain each published rule set. These are separate from `BillingPlan` subscriptions and the historical `LoyaltyProgram` reward-accounting collection.
- A merchant's active program/revision is projected into its existing tier rows. This keeps enrollment, server pricing, confirmations, refunds, cards and wallet payloads on the same calculation path. The starting discount remains 15% immediately; one confirmed purchase earns one qualifying purchase regardless of basket quantity. Counts, memberships, branding, menus and billing stay merchant-specific.
- Save changes as a draft first. Preview publication displays old/proposed rules, all affected merchants, membership counts and resulting tier/discount transitions. Confirmation atomically inserts an immutable revision, updates all assigned merchants, advances card/pricing revisions and queues durable wallet updates. Stale previews/quotes are rejected. Purchase rows retain their original prices and now additionally snapshot the independent program ID, revision and full tier rules.
- Assignment is additive for selected merchants only, not replacement of the program's entire merchant list. Switching a merchant previews the effect of its existing lifetime count, then updates only that merchant. No removal-to-null endpoint exists; a replacement is required. Other merchants' cards/outbox revisions stay untouched. Archiving is rejected while any merchant still has the program assigned. Duplicating creates an unassigned draft.
- Merchant-local tier publication is retired. Card Designer may publish merchant branding, but cannot change linked program rules, even through a forged payload or a legacy master API. New runtime/onboarding merchants receive their own initial program; seed reruns cannot overwrite rules of an already linked program.

## Navigation and routes

| Action                                                                          | Route                                                    |
| ------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Program list/create                                                             | `/platform/loyalty`                                      |
| Draft/detail/duplicate/publish/archive; assigned merchants and multi-assignment | `/platform/loyalty/:programId`                           |
| Select/change a merchant's active program                                       | `/platform/merchants/:merchantId/loyalty`                |
| Master staff access/ownership                                                   | `/platform/staff`                                        |
| Merchant own billing                                                            | Dashboard → **Subscription & billing**, `/staff/billing` |

Program APIs are under `/api/platform/programs`, `/api/platform/programs/:id/draft`, `/:id/duplicate`, `/:id/publish/preview`, `/:id/publish`, and `/:id/archive`. Multi-merchant assignment uses `/api/platform/program-assignments/preview` and `/api/platform/program-assignments`. Single-merchant controls use `/api/platform/merchants/:merchantId/program/preview` and `/program`. Account changes use `/api/platform/accounts/:id/access`. All use the existing master session/CSRF protection, with explicit merchant-bound scope where applicable; mutations also validate the actual enabled master in the service.

## Repeatable transition

**No live database was migrated during implementation.** Back up the intended database, stop its old application during cutover, and review a dry run first. Existing old-role sessions will not be accepted by the new app before migration. Keep the reviewed database URI in `MONGODB_URI`; never use fixture commands on application data.

```sh
pnpm migrate:programs-roles --dry-run
```

The report includes account role mappings, merchant ownership issues, pending invitations and each merchant's independent-program conversion. It prints no password hashes or credentials. Unknown roles, missing/invalid merchant ownership, invalid program references, or tier rules needing review block apply; resolve those records explicitly rather than broadening access or normalizing benefits silently. Existing standalone tier-progress backfill remains a separate command.

```sh
pnpm migrate:programs-roles --apply --actor=EXISTING_MASTER_OR_SUPER_ADMIN_UUID --confirm-database=EXACT_DATABASE_NAME
pnpm migrate:programs-roles --dry-run
```

The actor must be an existing enabled `MASTER_ADMIN` or legacy `SUPER_ADMIN`. Mappings are:

- `SUPER_ADMIN` → `MASTER_ADMIN`.
- `RESTAURANT_ADMIN` and `OPERATOR` → `MERCHANT`.
- Pending legacy merchant staff invitations → `MERCHANT`.

Affected sessions are deleted atomically with each account role change. IDs, password hashes, merchant assignments and existing audit rows are preserved; new migration audits are appended. Each merchant configuration becomes its own published independent program and is linked back to that merchant. Identical-looking configurations are **not merged**. Historical reward programs, balances and references remain intact. Customer/pass rows and wallet identifiers are not changed by this transition.

Apply is resumable: already converted accounts/programs are skipped, and reruns report zero changes. Program conversion and account changes use transactions; there is no automatic invocation at app startup. After the final report has no pending changes/issues, start the new build and sign in again. All normal rule changes then go through the reusable-program editor, not seed files or the retired merchant tier API.

## Short manual test

1. Sign in as master, open **Loyalty programs**, create a program and save its draft. Preview and publish; verify the program has a published revision and no merchants before assignment.
2. Select two merchants, preview assignment, and confirm. Use the same phone at each merchant: memberships and QR tokens remain distinct. Confirm a multi-drink basket at one merchant; only that membership gains one qualifying purchase.
3. Save a higher-tier draft edit; cards must stay unchanged. Preview publication lists both merchants and their resulting tier transitions. Publish, check new discounts and durable wallet revisions, and confirm a pre-publication quote is rejected.
4. Open one merchant's **Loyalty programs** tab and preview switching to another published program. Confirm counts/IDs remain and the other merchant's active program/card revision does not change. Archiving a program still in use must fail. Duplicate an existing program and verify it is an unassigned draft.
5. Sign in as a merchant, including a migrated former operator. Dashboard, scanner and designer work. The contextual billing link shows own plan/history/coverage but no billing mutation controls. Direct master APIs and foreign billing reads must fail. Disable or reassign a test staff account as master; its existing session must stop working.

## Focused verification

```sh
pnpm typecheck
pnpm build
MONGODB_TEST_URI='mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true' pnpm test:programs-roles
```

The focused suite has five integration scenarios and one Chromium workflow covering login/role injection, merchant isolation and billing permissions, shared program publication and outbox rollback, current-vs-historical pricing, stale quotes, progress/identity preservation, switching/archiving/duplication, role/ownership session invalidation, actual migration CLI dry run/apply/reruns, invalid-assignment reporting and preservation of historical references. It uses disposable databases only. No exhaustive historical suite, live payment provider, device-wallet delivery or Atlas connectivity campaign is part of this task.

Verification results: typecheck, both production builds, scoped lint (zero warnings) and formatting checks passed. All six focused tests passed (five integration scenarios and one Chromium workflow). The isolated `billing_preview_test` preview was separately migrated (seven staff, three independent programs) and restarted on port 3001; existing test credentials are unchanged. The application/Atlas database was not read or migrated during this work.
