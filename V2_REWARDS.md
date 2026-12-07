> Historical reference: setup and feature contracts may be superseded. Follow [README](README.md) and [DEPLOYMENT](DEPLOYMENT.md); local database instructions are retired.

# V2 rewards and refunds · Implemented rules

This milestone implements configurable earning/redemption and immutable full/partial refunds.
For installation and account setup, see [V2_BUILD.md](V2_BUILD.md).

## Program modes

| Mode                     | Earning                                                                       | Benefit                                                | Tier behavior                                                     |
| ------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------- |
| Legacy drink-count tiers | One point per confirmed drink, less refunded units                            | Existing configurable percentage discounts             | Qualification uses net drink count; new tiers apply next purchase |
| Spend-based points       | Configurable integer points per currency unit, retaining three decimal places | One fixed-value discount at the configured point cost  | Legacy tier discounts do not stack                                |
| Buy X, get a drink       | One stamp per paid drink; the redeemed drink earns no stamp                   | One selected menu item, capped at the configured value | Legacy tier discounts do not stack                                |

All active menu drinks participate in earning in this release. A stamp reward applies to one unit
of the configured item even if the basket contains several. Any amount above its price cap is paid
by the customer; that rewarded unit still earns no stamp. Before removing a selected reward item
from the menu, publish a program version selecting its replacement.

Only the balance available **before the purchase** can be redeemed. One reward is supported per
purchase. The cost is fixed even when the basket is worth less than the configured reward value;
the discount itself cannot exceed the basket total. The scanner shows the actual discount before
confirmation. There is no cash payout for unused reward value.

### Precision and earning basis

Money is stored in integer minor units: two decimals for QAR/DZD, three for TND. Points/stamps use
integer milli-units, with 1,000 milli-units equal to one point/stamp.

```text
spend points in milli-units = floor(
  net purchase amount in minor currency units
  × points per currency unit
  × 1,000
  ÷ minor currency units per currency unit
)
```

Example: TND 8.505 at one point per TND earns 8.505 points. Redeeming a TND 5 reward against that
purchase leaves TND 3.505 payable and earns 3.505 points. No reward is earned on the discount.

The menu currently stores listed prices, including any embedded tax. This implementation does not
extract embedded tax, collect payments, or model separate tips/service charges. Those refinements
remain explicit follow-up work rather than silently inferred amounts.

## Program publication and balance policy

Open `/staff/loyalty` as a restaurant admin or a super admin in merchant context.

1. Choose the mode and configure the earning rate, reward cost/value, and selected drink if needed.
2. Review the terms and acknowledge the effect on future purchases/redemptions.
3. Publish a new immutable program version. Existing quotes are invalidated and wallet updates queued.

Legacy merchants start with no reward balance; historical drinks are not converted into spending.
Once a purchase has used a spend/stamp program, the mode is locked. This avoids reinterpreting points
as stamps or losing refund obligations when a balance happens to be zero. Same-mode edits preserve
numeric balances and apply the newly acknowledged terms to future transactions. Past purchases and
refunds use their saved version and amounts.

Balances do not expire in this release. Automatic expiration, discretionary balance adjustments,
cross-mode migration, and rolling spending-based tiers remain future options. The card designer's
legacy tiers remain editable, but do not control spend/stamp earning or discounts.

## Purchase transaction

```mermaid
sequenceDiagram
    actor Operator
    participant API as Purchase API
    participant DB as MongoDB replica set
    participant Worker as Wallet worker
    Operator->>API: Request basket and optional reward quote
    API-->>Operator: Amount, points, menu/program revisions, pass version
    Operator->>API: Confirm exact payload and idempotency key
    API->>DB: Lock key, merchant program, and customer pass
    API->>DB: Recheck quote, balance, and reward item
    API->>DB: Append purchase, lines, earned/redeemed entries, drink events
    API->>DB: Update cached balance and append wallet delivery intents
    DB-->>API: Commit original confirmation snapshot
    API-->>Operator: Confirmed amount and new balance
    Worker->>DB: Claim committed delivery work
```

The pass lock prevents concurrent spending of the same points. Same-key/same-payload retries return
the original confirmation, even after later purchases or program/menu changes. Changed payloads
conflict. A stale pass version requires a new quote. The browser retains the exact pending basket,
redemption selection, versions, and key in tab storage for lost-response recovery.

## Refund workflow

Open `/staff/purchases` as an admin. Select returned quantities, enter a reason, review the calculated
refund, handle the payment outside Fidelity, and confirm the refund record.

```mermaid
flowchart TD
    Select[Select purchase lines and returned quantities] --> Quote[Review cash and points reversal]
    Quote --> Confirm[Confirm external refund with reason and key]
    Confirm --> Lock[Lock customer pass and recheck prior returns]
    Lock --> Record[Append refund and line records]
    Record --> Earn[Reverse original earned points]
    Earn --> Full{Whole purchase returned?}
    Full -->|Yes| Restore[Restore original redeemed points]
    Full -->|No| Keep[Keep redemption consumed]
    Restore --> Balance[Update balance and reversed drink count]
    Keep --> Balance
    Balance --> Commit[Commit audit and wallet update intents]
```

### Money allocation

- General basket discounts are allocated proportionally to original line gross values using a
  deterministic largest-remainder allocation. Menu-item ID breaks equal-remainder ties.
- Selected-drink reward discounts are assigned to the original rewarded line.
- Each partial line refund is the difference between cumulative rounded net refunds before/after
  the returned quantity. This ensures all partial refunds sum to the exact original amount paid.
- A fully discounted purchase can have a zero-cash refund; reward restoration still applies.

Example: a three-unit line has TND 0.899 net value after discount. Returning one unit at a time refunds
TND 0.299, then TND 0.300, then TND 0.300. The final unit receives the remaining fractional minor-unit
allocation; the total is exactly TND 0.899.

### Points and stamps

- Spend-based accrual is reversed proportionally to cumulative refunded cash, using the original
  saved earned amount. Completing the refund reverses the exact remaining accrual.
- Stamps are reversed by returned paid units. Within a line containing a rewarded unit, paid units
  are counted as returned first for stamp reversal.
- Redeemed points/stamps are restored only when **all purchase units** have been refunded, using
  the original redemption cost. Partial refunds leave the redemption consumed.
- Refunds can create a negative balance when earned points were spent on another purchase.
  New earning clears the deficit; further redemption requires a sufficient positive balance.
- Legacy program refunds reduce net drink qualification without deleting drink events. Original
  overview confirmation counts remain gross historical activity.

An over-refund or stale refund quote fails without writing. Concurrent returns serialize on the
customer pass. The admin browser stores pending refund payloads and can recover after a lost
response or reload, including when the original purchase is on another history page.

## Records and consistency

| Record                          | Purpose                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| `LoyaltyProgram`                | Immutable version of mode, earning rate, reward cost/value, and selected item        |
| `LoyaltyEntry`                  | Signed `EARN`, `REDEEM`, `REFUND_EARN`, or `REFUND_REDEEM` entries                   |
| `Purchase`                      | Original program, earned/redeemed milli-units, item/price snapshots and confirmation |
| `PurchaseRefund` / `RefundLine` | Returned quantities, cash, reward reversals, reason, and replay snapshot             |
| `Pass.rewardBalanceMilli`       | Transactionally maintained balance cache; tests reconcile it to the ledger           |
| `Pass.refundedDrinks`           | Reversed quantity while keeping original drink events immutable                      |

Programs, reward entries, refunds, purchase lines, and purchases are treated as immutable history by
application rules. MongoDB unique indexes protect replay keys and line identities. Purchase/refund
writes, balance changes, audit records, and wallet delivery intents commit together in a replica-set
transaction. External wallet errors cannot undo the committed transaction.

The web card, scanner, Apple pass, and Google object use the same balance calculation. Google reward
balances use its decimal balance field and clear a previous integer field. QR/pass identities remain
stable through publication, redemption, and refunds.

## Endpoints

| Method | Path                                    | Access                                |
| ------ | --------------------------------------- | ------------------------------------- |
| GET    | `/staff/loyalty`, `/api/staff/loyalty`  | Admin in merchant context             |
| POST   | `/api/staff/loyalty`                    | Admin, JSON and CSRF                  |
| GET    | `/staff/purchases?offset=0`             | Admin, 25 records per page            |
| POST   | `/api/staff/purchases/:id/refund-quote` | Admin, JSON and CSRF                  |
| POST   | `/api/staff/purchases/:id/refund`       | Admin, JSON, CSRF and idempotency key |

The existing purchase quote/confirmation endpoints accept `redeem`. Reward-program confirmations
also require the quoted `expectedPassVersion`; legacy pending confirmations remain compatible.

## Verification and deployment

The historical PostgreSQL migrations `20261019000800_v2_purchase_foundation` and
`20261021000900_loyalty_rewards_refunds` describe source records imported by the
PostgreSQL-to-MongoDB migration tool. On MongoDB, run `pnpm db:init` to ensure indexes and the update clock.
Existing PostgreSQL installations must follow the backup, write-freeze, import, verification, and
cutover procedure in [DEPLOYMENT.md](DEPLOYMENT.md); development/test commands do not migrate them.

Verification covers concurrent redemption/replay, program changes, stale quotes, refund limits,
partial rounding, negative balances, immutable history, transactional rollback, legacy compatibility,
wallet payloads, and mobile browser purchase/refund recovery.
