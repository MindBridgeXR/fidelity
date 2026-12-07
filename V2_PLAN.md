> Historical reference: setup and feature contracts may be superseded. Follow [README](README.md) and [DEPLOYMENT](DEPLOYMENT.md); local database instructions are retired.

# Fidelity V2 · Product and implementation plan

> This is a product roadmap with historical architecture diagrams. Its PostgreSQL/Prisma diagrams
> and serverless scheduling notes are superseded by the MongoDB and Docker architecture in
> [DEPLOYMENT.md](DEPLOYMENT.md). Use that guide for current persistence, backup, and hosting steps.

> **Status:** Implementation in progress. Roles, assisted onboarding, manual menus, purchase recording, rewards, and refunds are implemented. WhatsApp integration is deferred and its setup implementation has been removed. This document retains the original long-term roadmap; see [V2_BUILD.md](V2_BUILD.md) for delivered scope.
> **Planning and research date:** October 19, 2026.
> **Audience:** Product owners, merchant onboarding teams, engineering, and pilot merchants.

## Executive summary

V2 evolves Fidelity into a multi-merchant loyalty platform built around **recorded purchases**.
Operators select the drinks a customer bought after scanning their card. The confirmed purchase
drives rewards, reporting, wallet updates, eligible WhatsApp messages, and contractual billing usage.

The recommended launch package combines three staff roles, assisted merchant onboarding, manual and
OCR-reviewed menus, three loyalty presets, merchant-number WhatsApp messaging, and billing statements.
Retain the existing Fastify, TypeScript, PostgreSQL, and Prisma architecture and extend its
transactional confirmation guarantees.

### Confirmed product decisions

| Decision           | V2 direction                                                         |
| ------------------ | -------------------------------------------------------------------- |
| Geography          | Multiple countries                                                   |
| WhatsApp           | Merchants keep their existing WhatsApp Business app and phone number |
| Merchant billing   | Calculate statements and record externally collected payments first  |
| Merchant structure | One location per merchant initially                                  |
| Onboarding owner   | Our super-admin team prepares and activates merchants                |
| Purchase entry     | Operator scans the customer, then selects purchased drinks           |

Qatar, Tunisia, and Algeria are **provisional initial markets**, based on the current phone-country
catalogue. The exact launch-country list still needs confirmation. Provider choices, loyalty rates,
commercial prices, and pilot targets below are recommendations or validation items.

### Contents

1. [Current foundation and V2 scope](#1-current-foundation-and-v2-scope)
2. [Target architecture](#2-target-architecture)
3. [Roles and workspaces](#3-roles-and-workspaces)
4. [Loyalty research and recommended programs](#4-loyalty-research-and-recommended-programs)
5. [Merchant onboarding](#5-merchant-onboarding)
6. [Scanner and purchase lifecycle](#6-scanner-and-purchase-lifecycle)
7. [Menu management and OCR](#7-menu-management-and-ocr)
8. [Merchant WhatsApp integration](#8-merchant-whatsapp-integration)
9. [Commercial plans and billing](#9-commercial-plans-and-billing)
10. [Data model and V1 migration](#10-data-model-and-v1-migration)
11. [Reporting and pilot study](#11-reporting-and-pilot-study)
12. [Implementation roadmap](#12-implementation-roadmap)
13. [Verification and release criteria](#13-verification-and-release-criteria)
14. [Decision register](#14-decision-register)
15. [Research references](#15-research-references)

Diagrams use Mermaid and render directly in GitHub's Markdown viewer. Diagram entities, services,
and relationships describe the **proposed V2 design**, unless explicitly identified as existing.

## 1. Current foundation and V2 scope

| Area           | Existing foundation                            | V2 change                                                   |
| -------------- | ---------------------------------------------- | ----------------------------------------------------------- |
| Authentication | Restaurant-scoped staff sessions               | Operator, restaurant admin, platform super admin            |
| Scanner        | QR lookup and one-drink confirmation           | Product basket, quantities, quote, redemption, confirmation |
| Loyalty        | One event equals one point; lifetime tiers     | Configurable earning, rewards, and separate tier progress   |
| Menu           | No product or price catalogue                  | Versioned products, variants, prices, and imports           |
| Onboarding     | JSON seed command                              | Resumable super-admin wizard and invitations                |
| Branding       | Logo pipeline and card designer                | Reuse in onboarding and merchant settings                   |
| Reporting      | Drink counts, customer counts, recent activity | Purchases, products, retention, messaging, and billing      |
| Wallets        | Apple/Google integrations and durable updates  | Program-specific balance, reward, and tier presentation     |
| WhatsApp       | No merchant connection or delivery subsystem   | Coexistence onboarding, consents, messages, campaigns       |
| Billing        | No commercial-plan subsystem                   | Agreements, usage, statements, credits, payments            |

The current customer interface emphasizes QR downloads; wallet entry buttons are paused while wallet
APIs and existing updates remain available. V2 presentation should account for both QR cards and
installed wallet passes.

This roadmap extends the scope of [MVP_PLAN.md](MVP_PLAN.md) and the
[original project brief](code-prompt-loyalty-mvp.md), including their original exclusions for
marketing and payments. Automated collection of our fees, multi-branch management, and POS payment
reconciliation remain follow-on capabilities.

## 2. Target architecture

```mermaid
flowchart TB
    subgraph Interfaces[User interfaces]
        Operator[Operator scanner]
        Admin[Restaurant admin workspace]
        Platform[Super-admin workspace]
        Customer[Customer card and preferences]
    end
    subgraph Application[Fastify and TypeScript application]
        Access[Session and role authorization]
        Merchant[Merchant onboarding and settings]
        Menu[Menu and import services]
        Purchase[Purchase and loyalty services]
        Messaging[WhatsApp and campaign services]
        Billing[Agreement and statement services]
    end
    DB[(PostgreSQL via Prisma)]
    Files[(Private menu source storage)]
    Worker[Durable worker and scheduler]
    WA[Official WhatsApp provider]
    OCR[OCR and structured extraction]
    Wallet[Apple and Google Wallet]

    Operator --> Access
    Admin --> Access
    Platform --> Access
    Customer --> Access
    Access --> Merchant
    Access --> Menu
    Access --> Purchase
    Access --> Messaging
    Access --> Billing
    Merchant --> DB
    Menu --> DB
    Menu --> Files
    Purchase --> DB
    Messaging --> DB
    Billing --> DB
    DB <--> Worker
    Files --> Worker
    Worker --> WA
    Worker --> OCR
    Worker --> Wallet
    WA -->|Verified webhooks| Messaging
```

Customer card access and staff sessions use their respective authorization mechanisms; the access
box does not imply that customers need staff accounts. All merchant-specific services enforce tenant
scope. Platform operations use explicit super-admin authorization.

### Transaction boundary

Purchase lines, reward redemption, points/stamps, billable usage, and delivery intents commit in one
database transaction. External messaging and wallet calls run after commit. A provider outage must
not undo a successful purchase or cause it to be recorded twice.

Add a durable worker/scheduler for OCR, campaigns, delivery retries, and statement generation. The
current daily serverless cron is insufficient for timely V2 processing. Keep deployment compatible
with the existing hosting choices, but verify worker scheduling, shared rate limits, and database
connection budgets before expanding beyond current single-instance assumptions.

## 3. Roles and workspaces

| Capability                        | Operator       | Restaurant admin            | Super admin                |
| --------------------------------- | -------------- | --------------------------- | -------------------------- |
| Scan and confirm purchases        | Own restaurant | Own restaurant              | Explicit merchant context  |
| Apply eligible rewards            | Yes            | Yes                         | Yes                        |
| Overview and customer directory   | No             | Own restaurant              | All merchants              |
| Menu and branding                 | No             | Own restaurant              | All merchants              |
| Loyalty settings                  | No             | Within agreed configuration | All merchants              |
| WhatsApp campaigns                | No             | Own restaurant              | Merchant-scoped management |
| Staff invitations and access      | No             | Own restaurant              | All merchants              |
| Billing statements                | No             | View own restaurant         | Manage all merchants       |
| Create merchants and set our fees | No             | No                          | Yes                        |
| Correct purchases/rewards         | No             | Audited, with reason        | Audited, with reason       |

```mermaid
flowchart LR
    Login[Staff login] --> Role{Authorized role}
    Role -->|Operator| Scan[Scanner workspace]
    Role -->|Restaurant admin| Own[Own restaurant workspace]
    Role -->|Super admin| Global[Platform workspace]
    Own --> Overview[Overview and customers]
    Own --> Manage[Menu, loyalty, WhatsApp, staff, billing]
    Own --> Scan
    Global --> Directory[Merchant and customer directories]
    Global --> Onboard[Merchant onboarding]
    Global --> Context[Explicit merchant context]
    Context --> Own
```

- Operators land directly on the scanner; drink selection and redemption are part of that screen.
- Restaurant admins receive Overview, Scanner, Customers, Menu, Loyalty/Card Design, WhatsApp, Staff,
  and Billing navigation.
- Super admins receive platform reporting, onboarding, merchant/customer search, connection health,
  billing management, and audit history.
- Role checks apply to HTML pages and APIs, including existing statistics, logo, and designer routes.
- Invitations create credentials securely; merchant admins cannot create platform administrators.
- Disabled users and changed roles invalidate or re-evaluate existing sessions.
- Customer records remain merchant-scoped. Global search lists memberships with merchant labels;
  matching phone numbers do not automatically merge customer identities or marketing permissions.

## 4. Loyalty research and recommended programs

### Evidence and its limits

Square's 2025 restaurant research surveyed **2,000 restaurant owners/managers and 4,000 consumers**
across the US, UK, Canada, and Australia. It reports that **83% of restaurant leaders with loyalty
programs** said they drive larger orders, repeat visits, and ROI, and **71% of restaurants** planned
to increase loyalty/rewards investment. Customers valued discounts, rewards, and personalization. [1]

Square and Toast offer spending/visit-based earning and configurable rewards. Square also supports
item/category earning; Toast highlights point value and minimum-spend controls. [2][3]

These are vendor-published signals and product precedents, not proof of causality or of merchant
acceptance in our launch countries. Local interviews and a pilot must validate program fit and price.

### Three launch presets

| Preset               | Best fit                       | Merchant appeal                  | Trade-off                          | Positioning            |
| -------------------- | ------------------------------ | -------------------------------- | ---------------------------------- | ---------------------- |
| Spend-based points   | Varied drink/menu prices       | Reward cost follows spending     | Point value must be understandable | Default                |
| Buy X, get a reward  | Frequent coffee purchases      | Simple explanation and operation | Premium rewards can increase cost  | Simple café option     |
| Tier-based discounts | Businesses focused on regulars | Recognizable status progression  | Recurring discounts reduce margin  | Controlled alternative |

```mermaid
flowchart LR
    Purchase[Eligible purchase] --> Earning{Earning rule}
    Earning --> Spend[Eligible spending]
    Earning --> Items[Eligible drink quantity]
    Earning --> Visits[Qualifying visits]
    Spend --> Progress[Loyalty ledger and progress]
    Items --> Progress
    Visits --> Progress
    Progress --> Redeem[Spendable points or stamps]
    Progress --> Tier[Tier qualification]
    Redeem --> ItemReward[Selected free item]
    Redeem --> Discount[Fixed or percentage discount]
    Tier --> Privilege[Benefit on later purchases]
```

Internally separate **earning rules** from **benefits**. Onboarding presents presets rather than an
unrestricted rule builder. Tier qualification and redeemable balances are distinct counters.

### Preset A: spend-based points

Illustrative QAR example, not a commercial commitment:

- Earn 1 point per QAR 1 of eligible spending.
- Redeem 200 points for QAR 10 off.
- Face-value reward rate: `10 / 200 = 5%` of the spending required to earn the reward.

Configure the earning rate, eligible categories, reward threshold/value, minimum purchase,
redemption cap, and expiration policy. Equivalent numerical settings must not be copied blindly
between currencies. Retain fractional accrual with fixed-point arithmetic and a documented display
and rounding policy.

### Preset B: buy X, get a reward

Illustrative offer: **Buy 9 eligible drinks and receive one selected standard drink.** Configure
earning items, redeemable items or price cap, upgrade/top-up behavior, and refund handling.

A completed stamp cycle creates a real reward entitlement. It is redeemed once, with a recorded
transaction. New rewards become available on a subsequent purchase by default.

### Preset C: tier-based discounts

Offer merchant-defined Bronze/Silver/Gold thresholds and benefits. Recommended behavior:

- Track qualification separately from spendable points.
- Spending points does not demote the customer.
- A new tier applies to the next purchase.
- Specify eligible items, maximum discount, qualification period, and any expiry/downgrade rules.
- Disable discount stacking by default.

### Merchant economics simulator

Before publication, simulate real menu baskets and display:

- Purchases/spending required for the first reward.
- Face-value reward rate and, if cost data exists, estimated fulfillment cost.
- Monthly reward cost under stated purchase and redemption assumptions.
- Our platform/usage fee, messaging charges, and estimated total program cost.

Square recommends broad transaction eligibility and a first reward attainable in roughly 30 days;
its guidance also stresses meaningful reward value. These are benchmarks to test, not mandatory
rates for every merchant. [4]

## 5. Merchant onboarding

```mermaid
flowchart TD
    Create[Create merchant draft] --> Business[Business, country, currency, timezone]
    Business --> Brand[Logo and card branding]
    Brand --> Menu[Create or import menu]
    Menu --> Loyalty[Choose and simulate loyalty preset]
    Loyalty --> Agreement[Choose commercial agreement]
    Agreement --> Invite[Send merchant WhatsApp connection link]
    Invite --> Staff[Invite admin and operators]
    Staff --> Review[Readiness review and test purchase]
    Review --> Ready{Core setup complete?}
    Ready -->|No| Resume[Save progress and resolve missing items]
    Resume --> Review
    Ready -->|Yes| Activate[Activate merchant]
    Invite -.-> WAState[Track WhatsApp connection independently]
    WAState -.-> Review
```

| Step       | Inputs and behavior                                                                       | Output                       |
| ---------- | ----------------------------------------------------------------------------------------- | ---------------------------- |
| Business   | Legal/display name, address, contact, country, currency, timezone, languages, admin email | Merchant draft               |
| Branding   | Validated logo, theme, colors, enrollment/card preview                                    | Saved brand configuration    |
| Menu       | Manual, CSV, or reviewed photo/PDF import                                                 | Published menu version       |
| Loyalty    | Preset, earning/reward rules, simulations                                                 | Published program version    |
| Commercial | Pricing model, currency, rates, caps, start date, messaging payer                         | Effective-dated agreement    |
| WhatsApp   | Expiring invitation and merchant-completed authorization                                  | Verified connection state    |
| Staff      | Admin/operator invitations and credential setup                                           | Authorized staff accounts    |
| Activation | Enrollment, scan, purchase, redemption, permissions, messaging readiness                  | Active merchant and handover |

The wizard is resumable, validates each step, and exposes incomplete items. Merchant lifecycle and
WhatsApp lifecycle are separate: a pending connection may coexist with an active core loyalty
service, with messaging visibly unavailable until ready.

Reuse the existing logo/designer validation. Separate create, partial update, invitations, and
credential reset operations rather than exposing the seed command's replacement behavior as an API.

## 6. Scanner and purchase lifecycle

### Operator interaction

1. Scan the customer card or enter its token through the existing fallback.
2. Show the customer's current balance, tier, and available rewards.
3. Select drink, variant/size, modifiers where applicable, and quantity.
4. Apply an eligible reward if the customer requests it.
5. Review the server-calculated total, discount, and reward accrual.
6. Confirm purchase/payment received.
7. Show a durable confirmation and reset for the next customer.

Use large product buttons, categories, search, and merchant-configured favorites. The proposed pilot
target is **under 10 seconds after scanning** for a routine one-drink purchase. Validate it with real
operators and phones.

### Confirmation sequence

```mermaid
sequenceDiagram
    actor Operator
    participant Scanner
    participant API as Purchase API
    participant DB as PostgreSQL
    participant Worker
    participant Provider as Wallet and WhatsApp providers

    Operator->>Scanner: Scan and select drinks/reward
    Scanner->>API: Request quote
    API->>DB: Read tenant menu, program, and balance
    DB-->>API: Current authoritative state
    API-->>Scanner: Totals, accrual, and revisions
    Operator->>Scanner: Confirm purchase
    Scanner->>API: Basket, quote context, idempotency key
    API->>DB: Begin transaction and acquire locks
    Note over API,DB: Validate tenant, payload, revisions, balance, and cooldown
    alt Identical completed request
        DB-->>API: Original confirmation snapshot
    else New valid purchase
        API->>DB: Append purchase, redemption, rewards, usage, and outbox intents
        API->>DB: Commit
        DB-->>API: Confirmation snapshot
    end
    API-->>Scanner: Durable result
    Worker->>DB: Claim committed delivery jobs
    Worker->>Provider: Deliver independently of checkout
    Provider-->>Worker: Result or delivery status
    Worker->>DB: Record attempts and outcome
```

### Price and reward rules

- Snapshot product identity/name, variant, quantity, unit price, discounts, tax treatment, eligible
  spending, and program version. Later menu edits do not alter historical purchases.
- Calculate prices and eligibility on the server; operators cannot submit arbitrary reward values.
- Default earning basis: eligible spending after discounts, excluding separately identified taxes,
  tips, and service charges. Configure tax-inclusive menu treatment explicitly.
- Free reward items earn no further purchase rewards. Redeem against the pre-purchase balance, with
  one redemption per purchase initially.
- Use integer minor currency units and fixed-point points. QAR and DZD use two decimal places; TND
  uses three. Store currency explicitly rather than deriving it from a phone country.
- Define deterministic allocation and rounding for basket-level discounts and partial refunds.
- Ordinary price overrides are disabled initially; corrections use an audited admin workflow.

### Concurrency, retries, and corrections

Bind each idempotency key to merchant, actor, customer, and canonical purchase payload. An identical
retry returns its original response; changing the basket under the same key returns a conflict.
Persist the pending basket and retry context in the scanner so uncertain responses can be recovered.

Lock and recheck reward availability at confirmation. Stale menu/program quotes require a refreshed
quote and operator confirmation. Retain the existing cooldown protection with explicit multi-item
purchase semantics: a basket is one confirmation, not several artificial scans.

Refunds and corrections append linked reversal entries. Specify how partial refunds affect points,
stamps, redeemed rewards, tier progress, and billable usage. If refunded points were already spent,
retain an explicit deficit/adjustment policy rather than silently losing the debt.

Reports label these records **recorded loyalty sales**. Operator confirmation alone is not external
payment reconciliation or proof of incremental revenue generated by Fidelity.

## 7. Menu management and OCR

### Canonical menu

Support categories, products, variants/sizes, price-affecting modifiers, currency, availability,
loyalty eligibility, and supplied translations. All entry methods share this model and the same
validation/publishing workflow.

Build manual editing first, then CSV import and OCR-assisted drafts.

```mermaid
flowchart TD
    Manual[Manual entry] --> Draft[Editable menu draft]
    CSV[CSV import] --> Validate[Validate structured rows]
    Upload[Private photo or PDF upload] --> Native{Usable native PDF text?}
    Native -->|Yes| Text[Text and layout]
    Native -->|No| OCR[OCR processing job]
    OCR --> Text
    Text --> Extract[Schema-constrained extraction]
    Extract --> Validate
    Validate --> Draft
    Draft --> Review[Human review beside source]
    Review --> Complete{Prices and variants confirmed?}
    Complete -->|No| Draft
    Complete -->|Yes| Publish[Publish immutable menu version]
    Publish --> Scanner[Scanner catalogue]
```

### Recommended technical approach

Evaluate **Google Cloud Vision OCR plus schema-constrained extraction** first. Google documents
Arabic, English, French, and mixed-language recognition. [5] Document AI is a candidate for PDF-heavy
menus, with native PDF parsing, layout extraction, and image-quality checks. [6]

Amazon Textract's documented language list does not include Arabic, making it a weaker default for
these likely markets. [7] Choose the final provider only after a representative benchmark.

The extraction model proposes structure; missing prices stay missing. Source content is data, not
instructions for the extraction system. Validate output against the menu schema before review.

### Review and import requirements

- Display the source next to editable rows, with source references where available.
- Flag missing prices, ambiguous size/price pairings, duplicates, and conflicting currencies.
- Handle Arabic digits, decimal commas/periods, bilingual names, and multi-column layouts.
- Require currency confirmation and explicit publication; OCR never publishes automatically.
- Show additions, changes, and removals when importing over an existing menu.
- Store uploads privately, separate from public logo/branding assets.
- Set upload/page limits, retention, job timeouts, retries, and per-merchant cost limits.

Benchmark **20–30 representative menus**. Measure exact product-price/variant pairing, correction
time, completion rate, latency, and total provider/operator cost. OCR confidence alone is insufficient
to approve a price.

## 8. Merchant WhatsApp integration

### Provider strategy

Use an official **WhatsApp Business App coexistence** flow. **360dialog is the first candidate to
validate**, because its documentation explicitly supports the existing app and number and a
partner-initiated connection flow. [8]

Validate country/account eligibility, partner requirements, real-number onboarding, recurring
per-number costs, messaging costs, webhooks, and reconnection before committing to a provider.
Twilio's documented standard signup path describes deleting an existing app registration; that path
does not satisfy the selected keep-the-app requirement. [9]

As researched on October 19, 2026, 360dialog documents v2/v3 Embedded Signup retirement on October 15,
2026 and the current v4 coexistence configuration. It also documents account-identifier changes.
Implement against the current provider contract and verify it during the integration spike. [10]

### Merchant authorization

```mermaid
sequenceDiagram
    actor Super as Super admin
    actor Merchant
    participant App as Fidelity
    participant Signup as Official provider signup
    participant WA as WhatsApp Business App

    Super->>App: Create merchant-scoped invitation
    App-->>Super: Expiring connection URL
    Super->>Merchant: Share connection URL
    Merchant->>App: Open and verify invitation access
    App->>Signup: Start current coexistence flow
    Merchant->>Signup: Authorize own business assets
    Signup->>WA: Request supported app verification
    Merchant->>WA: Complete verification
    Signup-->>App: Callback and account/channel information
    App->>Signup: Verify ownership and channel state server-side
    Signup-->>App: Confirm live connection
    App-->>Merchant: Connection ready and test-message status
```

Invitations are expiring, revocable, single-use credentials scoped to one merchant. Protect signup
state against replay/substitution; do not trust browser-provided tenant or account identifiers.
The merchant authorizes their own account and retains ownership of the business assets.

Store verified account/channel identifiers and encrypted provider credentials. Handle disconnection,
revocation, template changes, and reconnection. Display connection health and reason codes.

Coexistence has provider-documented operational limitations, including continued app activity and
linked-device behavior. Confirm these with the pilot and include the applicable requirements in the
merchant handover. Optional historical chat sync is not necessary for loyalty messaging. [12]

### Message types and rules

| Purpose                  | Examples                                                      | Handling                                                           |
| ------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------ |
| Purchase/account updates | Earned points, redemption confirmation, requested balance     | Use the actual approved category and customer preference           |
| Milestones/reminders     | Tier reached, reward available, expiry reminder               | Category determined by content and Meta approval                   |
| Marketing                | New drinks, discounts, bonus-point offers, win-back campaigns | Marketing consent, approved templates, budgets, frequency controls |

Record separate merchant-specific preferences for loyalty updates and marketing, plus language,
consent source/time, wording version, and opt-out status. Existing enrollment does not establish
marketing consent.

Outside the customer-service window, use approved templates. **A loyalty QR scan does not open a
WhatsApp customer-service window**; an incoming customer message does. Mixed promotional content
must not be assumed to qualify as utility. [11]

Store provider recipient identifiers alongside phone numbers to support business-scoped identities.
Never use identifiers from one merchant's messaging account to address another merchant's audience.

### Campaign lifecycle

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Ready: Template and audience validated
    Ready --> Scheduled: Budget and schedule confirmed
    Scheduled --> Sending: Recheck consent and sender readiness
    Scheduled --> Cancelled: Cancel before dispatch
    Sending --> Paused: Budget or provider issue
    Paused --> Sending: Resume eligible recipients
    Sending --> Completed: All recipients have outcomes
    Completed --> [*]
    Cancelled --> [*]
```

Support audience preview/count, product-based segments, language selection, merchant-local schedules,
quiet hours, frequency limits, estimated cost, and budget caps. Recheck consent immediately before
each send. Campaign completion does not imply every message was delivered; preserve per-recipient
sent, delivered, read-when-available, failed, suppressed, and unknown outcomes.

### Delivery and pricing

Use a dedicated message outbox and webhook event store. Verify webhook authenticity according to the
chosen provider, map the verified sender to its merchant, deduplicate events, and tolerate
out-of-order status updates. Store provider IDs and attempts. Ambiguous provider timeouts need
reconciliation rather than blind retries that could duplicate messages.

The existing wallet queue coalesces latest-state updates; purchase messages need individual event
identities and delivery histories. Coexistence message echoes must not be mistaken for new customer
requests or trigger repeated automation.

**Pricing is a launch validation item.** Retrieved provider pages disagree about some free/billed
window behavior, and Meta's primary pricing pages were inaccessible during this research. Store
effective-dated rates, budget conservatively, and reconcile actual provider charges. Do not promise
unlimited or universally free messages. [11][13][14]

## 9. Commercial plans and billing

| Model                     | Billable basis                                          | Recommendation                                  |
| ------------------------- | ------------------------------------------------------- | ----------------------------------------------- |
| Monthly subscription      | Fixed agreed period fee                                 | Primary, predictable offer                      |
| Per paid drink            | Eligible paid quantity multiplied by agreed fee         | Low-commitment pilot option                     |
| Recorded-sales commission | Eligible net recorded spending multiplied by percentage | Offer with an agreed measurement basis          |
| Points-based fee          | Contract-defined points multiplied by rate              | Custom option with a frozen billable definition |

Points-based pricing requires extra care: changing reward rates should not unexpectedly change our
commercial fee. Define billable points, bonus exclusions, reversals, program changes, and caps in an
effective-dated agreement. A promotion's bonus points need not be billable purchase points.

```mermaid
flowchart LR
    Agreement[Effective-dated agreement] --> Compute[Period billing calculation]
    Purchase[Committed purchase] --> Usage[Immutable usage event]
    Reversal[Refund or correction] --> Credit[Usage credit]
    Usage --> Compute
    Credit --> Compute
    Provider[Reconciled provider charges] --> Compute
    Compute --> Draft[Statement preview]
    Draft --> Final[Finalized statement]
    Final --> Payment[Externally collected payment record]
    Payment --> Balance[Outstanding balance]
    Final --> Balance
```

Example statement:

```text
Monthly platform fee
+ Eligible usage fees
+ Agreed messaging/provider charges
- Credits and adjustments
= Amount due
```

### Billing requirements

- Version rates, included usage, caps, currency, effective date, period, and messaging-cost payer.
- Tie usage to source transactions; exclude retries, tests, and reversed usage per agreement.
- Generate merchant-visible previews and finalized PDF/CSV statements.
- Finalized statements retain their calculation inputs; later corrections create credits/adjustments.
- Record external payments, references, partial settlement, and outstanding amounts.
- Define partial-period/proration rules before enabling mid-period plan changes.
- Keep menu currency, our billing currency, and provider currency explicit.
- Report platform money totals per currency until an exchange-rate reporting policy is defined.

Automated recurring collection and payment recovery are a later integration. Statements-first scope
does not remove the need to define local tax treatment and legally appropriate billing documents.

## 10. Data model and V1 migration

### Conceptual purchase and loyalty relationships

This ER diagram shows principal relationships, not a final Prisma schema. Tenant ownership must be
enforced across related records, including lines, products, purchases, actors, and customer accounts.

```mermaid
erDiagram
    USER ||--o{ MERCHANT_MEMBERSHIP : has
    MERCHANT ||--o{ MERCHANT_MEMBERSHIP : authorizes
    MERCHANT ||--o{ CUSTOMER : enrolls
    MERCHANT ||--o{ PRODUCT : offers
    PRODUCT ||--|{ PRODUCT_VARIANT : defines
    MERCHANT ||--o{ PROGRAM_VERSION : publishes
    CUSTOMER ||--o{ LOYALTY_ACCOUNT : holds
    PROGRAM_VERSION ||--o{ LOYALTY_ACCOUNT : governs
    CUSTOMER ||--o{ PURCHASE : makes
    PURCHASE ||--|{ PURCHASE_LINE : contains
    PRODUCT_VARIANT ||--o{ PURCHASE_LINE : identifies
    LOYALTY_ACCOUNT ||--o{ LOYALTY_ENTRY : records
    PURCHASE ||--o{ LOYALTY_ENTRY : generates
    LOYALTY_ACCOUNT ||--o{ REDEMPTION : funds
    PURCHASE ||--o| REDEMPTION : applies
    PURCHASE ||--o{ BILLING_USAGE : generates
    MERCHANT ||--o{ BILLING_AGREEMENT : signs
    BILLING_AGREEMENT ||--o{ BILLING_USAGE : rates
    MERCHANT ||--o{ WHATSAPP_CONNECTION : connects
    CUSTOMER ||--o{ COMMUNICATION_CONSENT : grants
    WHATSAPP_CONNECTION ||--o{ MESSAGE : sends
```

`MERCHANT` represents the existing restaurant tenant concept; it does not require an immediate table
rename. A user identity plus merchant role assignment separates platform authority from restaurant
membership. Restrict memberships to the approved V2 scope. Loyalty-account version transitions need
explicit carry-forward entries; do not accidentally reset balances whenever a program is edited.

### Additional record groups

| Domain            | Records and responsibilities                                                             |
| ----------------- | ---------------------------------------------------------------------------------------- |
| Access/onboarding | Invitations, lifecycle/progress, audit events, user disable state                        |
| Menu              | Categories, versions, modifiers, translations, import jobs, private source references    |
| Purchase          | Historical line snapshots, quotes/revisions, reversal links, confirmation snapshots      |
| Loyalty           | Reward definitions/entitlements, accrual/redemption/reversal entries, tier progress      |
| Messaging         | Recipient identities, templates/languages, campaigns, messages, attempts, webhook events |
| Billing           | Plan versions, statements/lines, adjustments, payments                                   |

### V1 migration policy

V1 events contain drink counts, not historical product names or prices. Preserve their meaning.

1. Add schema changes with forward SQL migrations, maintaining existing immutable-event safeguards.
2. Map existing staff to reviewed merchant roles; create platform administrators separately. Do not
   promote every existing staff account to restaurant admin by default.
3. Preserve customer/pass identifiers and existing QR/wallet references.
4. Retain legacy drink history and existing tier/discount behavior under a legacy program version.
5. Publish the merchant menu and enable detailed recording at an explicit cutover.
6. Preview and approve any program conversion, including opening balances and treatment of tier status.
7. Record conversion entries with an auditable source and avoid replaying migration history as
   purchases, WhatsApp notifications, or new billable activity.
8. Update card, wallet, scanner, and reporting read paths together.

Do not fabricate historical revenue or award spend-based points from unknown prices. Maintain
separate drink quantity, purchase count, spending, points, and tier metrics.

Use merchant-level rollout controls. If a V2 workflow is paused, preserve committed records and
recover forward; rollback must not delete purchases or restore an incompatible old writer.

### Main implementation touchpoints

| Existing path                                                       | Planned responsibility                                          |
| ------------------------------------------------------------------- | --------------------------------------------------------------- |
| `prisma/schema.prisma` and `prisma/migrations/`                     | New domains, constraints, data migration                        |
| `src/auth/session.ts`                                               | Role-aware identity and session lifecycle                       |
| `src/routes/staff.ts` and `src/views/workspace.ts`                  | Server permissions and role-specific navigation                 |
| `src/db/drinks.ts` and `src/db/programLocks.ts`                     | Extend/reuse transactional locking and replay patterns          |
| `src/domain/loyalty.ts`                                             | Pure, versioned earning/redemption calculations                 |
| `public/scanner.js` and `src/views/staff.ts`                        | Product selection, quotes, pending-basket recovery              |
| `src/db/stats.ts` and `src/views/stats.ts`                          | Purchase/product/customer reporting                             |
| `src/routes/cardDesigner.ts` and `src/db/cardDesign.ts`             | Reuse branding, versioning, and publication patterns            |
| `src/render/card.ts`, `src/render/customerQr.ts`, and `src/wallet/` | Program-specific presentation and stable QR identity            |
| `src/db/walletDelivery.ts`                                          | Reuse outbox concepts; keep message delivery semantics separate |
| `src/i18n/index.ts` and `src/catalogue/phoneCountries.ts`           | Country/language expansion and RTL compatibility                |

Introduce dedicated purchase, menu, platform-admin, messaging, and billing modules following the
existing route/domain/database separation rather than placing all V2 behavior in `staff.ts`.

## 11. Reporting and pilot study

### Merchant reporting

- Recorded sales, purchases, drink quantities, and average basket value.
- Product/variant popularity and customer purchase histories.
- Returning customers, visit frequency, and cohort retention.
- Earned/redeemed/outstanding rewards and estimated fulfillment costs where inputs exist.
- Campaign recipients, delivery outcomes, attributed redemptions, and messaging spend.
- Billable usage, current statement estimate, and outstanding balance.

### Platform reporting

- Merchant lifecycle, onboarding completion, and time to activation.
- Active merchants, staff usage, and country/currency breakdowns.
- Customer memberships across merchants, with explicit tenant labels.
- Provider connection/template health, queue lag, failures, and costs.
- Statements issued, payments recorded, and aging balances.

### Merchant-acceptance study

| Stage          | Proposed sample                   | Questions or measures                                                |
| -------------- | --------------------------------- | -------------------------------------------------------------------- |
| Interviews     | 4–6 merchants per initial country | Preferred preset, margin concerns, checkout workflow, acceptable fee |
| Menu benchmark | 20–30 representative menus        | Price/variant accuracy, correction time, import cost                 |
| Live pilot     | 6–10 merchants over 6–8 weeks     | Activation, repeat use, reward economics, willingness to pay         |

Use each merchant's real menu to demonstrate all three presets and pricing options. Capture why
merchants reject a model, not only which one they select. Track onboarding completion, time per
purchase, repeat visits, redemption, reward cost/spending, and intent to continue paying.

Where feasible, use randomized eligible-audience holdouts for campaigns. Higher spending among
loyalty members alone is not evidence that Fidelity caused the difference. Keep attributed activity
and measured incremental impact distinct.

## 12. Implementation roadmap

```mermaid
flowchart LR
    P0[0: Product and provider validation] --> P1[1: Roles and platform admin]
    P1 --> P2[2: Onboarding and manual menus]
    P2 --> P3[3: Purchases and loyalty]
    P0 --> W[Coexistence and provider readiness]
    P3 --> P4[4: WhatsApp automation]
    W --> P4
    P2 --> O[OCR benchmark and draft import]
    P3 --> P5[5: OCR and billing completion]
    O --> P5
    P4 --> P6[6: Pilot and staged rollout]
    P5 --> P6
```

**P1 delivery priority:** Immediately after the existing purchase/reward foundation, give each merchant an admin-issued, expiring, one-use link to a public setup page. They choose which purchase, reward, redemption, refund, and tier events should have messages, then complete official WhatsApp Business App coexistence signup with their own number. Verify provider ownership/channel status server-side before marking connected or sending; implement consent, approved templates, outbox/webhooks, and delivery as part of this priority. This priority overrides the phase-number ordering below; OCR and billing follow connection readiness.

Provider readiness begins early and runs alongside core development. Phases express dependencies,
not fixed calendar estimates; estimate delivery after provider validation and schema decisions.

| Phase           | Deliverables                                                                             | Exit criteria                                                             |
| --------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 0 — Validate    | Country matrix, interviews, reward/billing definitions, coexistence pilot, OCR benchmark | Eligible real-number connection; documented currency and commercial rules |
| 1 — Access      | Role model, scanner-only workspace, platform directories, staff invitations, audits      | Role/API matrix and tenant isolation verified                             |
| 2 — Onboarding  | Resumable wizard, branding reuse, manual/CSV menus, agreement selection                  | Complete core merchant preparation without seed scripts                   |
| 3 — Purchases   | Basket scanner, purchase ledger, three presets, rewards/refunds, card/wallet updates     | Correct arithmetic and atomic retry/concurrency behavior                  |
| 4 — WhatsApp    | Coexistence connection, consent, templates, notifications, campaigns, delivery tracking  | Correct sender, enforced opt-outs, reliable event processing              |
| 5 — OCR/billing | Reviewed extraction, usage calculation, statements, external payment records             | Reviewed menus publish; statements reconcile to usage                     |
| 6 — Rollout     | Merchant migrations, operational monitoring, reporting, pilot improvements               | Checkout usability and economics support expansion                        |

**First executable milestone:** roles, super-admin merchant creation, manual menu, and purchase
recording, with coexistence validation progressing alongside them.

## 13. Verification and release criteria

| Area          | Required verification                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| Authorization | Role matrix; HTML/API denial; disabled sessions; foreign merchant/customer/product denied                    |
| Money/rewards | Two/three-decimal currencies; inclusive tax policy; fractional points; rounding; caps; no stacking           |
| Transactions  | Concurrent redemption; identical replay; changed-basket conflict; stale quotes; complete rollback on failure |
| Refunds       | Partial/full reversal; spent-point deficit policy; reward restoration; usage credit                          |
| Migration     | Legacy history/tier preservation; stable QR/pass IDs; explicit conversion; no duplicate billing/messages     |
| WhatsApp      | Wrong-tenant callback; replayed invite; invalid webhook; duplicate/out-of-order events; ambiguous sends      |
| Campaigns     | Opt-out after scheduling; sender disconnection; budget exhaustion; suppression; timezone scheduling          |
| OCR/menu      | Ambiguous prices; Arabic/French/English examples; unpublished isolation; version conflicts; failed jobs      |
| Billing       | Rate changes; period boundaries; currency separation; cap/credit calculation; finalized statement integrity  |
| Browser       | Mobile camera flow, pending-basket recovery, RTL, accessibility, operator speed                              |
| Operations    | Worker recovery, leases/retries, queue lag alerts, provider cost tracking, backup/restore rehearsal          |

Extend existing Vitest domain and PostgreSQL integration suites with meaningful business cases;
use the existing Playwright tooling for end-to-end mobile/RTL flows. Integration verification uses
the isolated test database and committed migrations, never the merchant production database.

Launch requires tested merchant-scoped activation, published menu/program, reviewed role assignment,
successful purchase/redemption, billing reconciliation, and appropriate messaging readiness. Monitor
failed confirmations, delivery backlog, duplicate prevention, redemption deficits, and provider spend.

## 14. Decision register

| Decision                                       | State               | Resolution owner/action                                                    |
| ---------------------------------------------- | ------------------- | -------------------------------------------------------------------------- |
| Multi-country, one location per merchant       | Confirmed           | Product                                                                    |
| Keep existing WhatsApp Business app/number     | Confirmed           | Engineering validates coexistence eligibility                              |
| Statements and external payment records first  | Confirmed           | Product/finance                                                            |
| Exact first countries and interface languages  | Open                | Product confirms list; English/Arabic already exist, French is a candidate |
| Spend-based default plus café/tier presets     | Recommended         | Validate in merchant interviews                                            |
| Reward expiry, refund deficit, tier periods    | Open                | Product defines policies before engine completion                          |
| Loyalty currency and tax-inclusive handling    | Per merchant/market | Capture and validate in onboarding                                         |
| 360dialog coexistence integration              | Candidate           | Real-number pilot, partner approval, cost review                           |
| WhatsApp rates, template categories, limits    | External validation | Confirm live provider contract and maintain effective dates                |
| Google OCR plus structured extraction          | Candidate           | Representative menu benchmark                                              |
| Subscription/usage rates and billing documents | Open                | Local willingness-to-pay and finance review                                |
| Legacy balance/tier conversion                 | Per merchant        | Preview, approve, and audit before program switch                          |
| Worker/scheduler hosting                       | Open                | Choose supported deployment and delivery-latency target                    |

## 15. Research references

Sources below were consulted for the October 19, 2026 plan. Vendor features, eligibility, and pricing
can change. Product/technical precedents do not imply provider availability or merchant acceptance
in every launch country.

1. [Square — 2025 restaurant trends and survey methodology](https://squareup.com/us/en/the-bottom-line/series/foc/restaurant-trends). Survey geography/sample and reported merchant loyalty investment/benefits.
2. [Square Loyalty](https://squareup.com/us/en/software/loyalty). Spending, visit, item/category earning, rewards, and reporting precedents.
3. [Toast Loyalty](https://pos.toasttab.com/products/loyalty). Accrual, redemption, point-value/minimum-spend controls, and promotions.
4. [Square — How to set up a loyalty program](https://squareup.com/us/en/the-bottom-line/reaching-customers/successful-loyalty-program). Eligibility, time-to-reward, and perceived-value guidance.
5. [Google Cloud Vision — OCR language support](https://docs.cloud.google.com/vision/docs/languages). Arabic, English, French, mixed-language recognition, and language hints.
6. [Google Document AI — Enterprise Document OCR](https://docs.cloud.google.com/document-ai/docs/enterprise-document-ocr). PDF text, OCR layout, and image-quality features.
7. [Amazon Textract FAQs](https://aws.amazon.com/textract/faqs/). Documented language and format support.
8. [360dialog — Coexistence onboarding](https://docs.360dialog.com/docs/hub/embedded-signup/coexistence-onboarding). Existing Business app/number and partner-initiated authorization flow.
9. [Twilio — WhatsApp self signup](https://www.twilio.com/docs/whatsapp/self-sign-up). Standard sender onboarding requirements and existing-registration handling.
10. [360dialog — Partner-hosted Embedded Signup](https://docs.360dialog.com/partner/onboarding/partner-hosted-embedded-signup). Partner prerequisites, current signup version, and account model changes.
11. [Twilio — WhatsApp key concepts](https://www.twilio.com/docs/whatsapp/key-concepts). Customer-service windows, approved template categories, and recipient identity evolution.
12. [360dialog — Coexistence](https://docs.360dialog.com/docs/resources/phone-numbers/coexistence). App activity, linked-device limitations, message echoes, and connection behavior.
13. [360dialog — Free vs billed messaging](https://docs.360dialog.com/docs/get-started/pricing/free-vs-billed-messaging). Pricing/window descriptions requiring reconciliation with other documentation.
14. [Twilio — WhatsApp pricing](https://www.twilio.com/en-us/whatsapp/pricing). Provider/Meta fee structure; exact regional and window treatment must be revalidated.

Meta's primary Embedded Signup, pricing, and policy pages could not be retrieved during the original
research. Integration acceptance must verify current official requirements and resolve provider
documentation conflicts; the plan intentionally does not establish fixed per-message prices.
