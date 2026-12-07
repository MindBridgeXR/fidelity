CREATE TYPE "LoyaltyMode" AS ENUM ('LEGACY', 'SPEND', 'STAMPS');
CREATE TYPE "LoyaltyEntryKind" AS ENUM ('EARN', 'REDEEM', 'REFUND_EARN', 'REFUND_REDEEM');
CREATE TABLE "LoyaltyProgram" (
  "id" UUID PRIMARY KEY, "restaurantId" UUID NOT NULL REFERENCES "Restaurant"("id") ON DELETE RESTRICT,
  "revision" INTEGER NOT NULL, "mode" "LoyaltyMode" NOT NULL, "pointsPerCurrency" INTEGER NOT NULL,
  "rewardCostMilli" BIGINT NOT NULL, "rewardValueMinor" INTEGER NOT NULL, "rewardItemId" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LoyaltyProgram_restaurantId_revision_key" UNIQUE ("restaurantId", "revision"),
  CONSTRAINT "LoyaltyProgram_rules" CHECK ("pointsPerCurrency" BETWEEN 1 AND 100 AND "rewardCostMilli" BETWEEN 1000 AND 1000000000 AND "rewardValueMinor" BETWEEN 1 AND 10000000 AND ("mode" <> 'STAMPS' OR "rewardItemId" IS NOT NULL))
);
ALTER TABLE "Restaurant" ADD COLUMN "currentLoyaltyProgramId" UUID REFERENCES "LoyaltyProgram"("id") ON DELETE RESTRICT;
ALTER TABLE "Pass" ADD COLUMN "rewardBalanceMilli" BIGINT NOT NULL DEFAULT 0, ADD COLUMN "refundedDrinks" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Pass" ADD CONSTRAINT "Pass_reward_bounds" CHECK ("rewardBalanceMilli" BETWEEN -9007199254740991 AND 9007199254740991 AND "refundedDrinks" >= 0);
ALTER TABLE "Purchase" ADD COLUMN "loyaltyProgramId" UUID REFERENCES "LoyaltyProgram"("id") ON DELETE RESTRICT,
  ADD COLUMN "earnedMilli" BIGINT NOT NULL DEFAULT 0, ADD COLUMN "redeemedMilli" BIGINT NOT NULL DEFAULT 0, ADD COLUMN "rewardItemId" UUID;
CREATE TABLE "PurchaseRefund" (
  "id" UUID PRIMARY KEY, "purchaseId" UUID NOT NULL REFERENCES "Purchase"("id") ON DELETE RESTRICT,
  "actorId" UUID NOT NULL REFERENCES "StaffUser"("id") ON DELETE RESTRICT,
  "idempotencyKey" TEXT NOT NULL UNIQUE, "inputHash" TEXT NOT NULL, "reason" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL CHECK ("quantity" BETWEEN 1 AND 50), "totalMinor" INTEGER NOT NULL CHECK ("totalMinor" >= 0),
  "earnedReversedMilli" BIGINT NOT NULL CHECK ("earnedReversedMilli" >= 0), "redeemedRestoredMilli" BIGINT NOT NULL CHECK ("redeemedRestoredMilli" >= 0),
  "result" JSONB NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PurchaseRefund_purchaseId_idx" ON "PurchaseRefund"("purchaseId");
CREATE TABLE "RefundLine" (
  "id" UUID PRIMARY KEY, "refundId" UUID NOT NULL REFERENCES "PurchaseRefund"("id") ON DELETE RESTRICT,
  "purchaseLineId" UUID NOT NULL REFERENCES "PurchaseLine"("id") ON DELETE RESTRICT,
  "quantity" INTEGER NOT NULL CHECK ("quantity" BETWEEN 1 AND 50), "totalMinor" INTEGER NOT NULL CHECK ("totalMinor" >= 0),
  CONSTRAINT "RefundLine_refundId_purchaseLineId_key" UNIQUE ("refundId", "purchaseLineId")
);
CREATE TABLE "LoyaltyEntry" (
  "id" UUID PRIMARY KEY, "passId" UUID NOT NULL REFERENCES "Pass"("id") ON DELETE RESTRICT,
  "purchaseId" UUID NOT NULL REFERENCES "Purchase"("id") ON DELETE RESTRICT,
  "programId" UUID NOT NULL REFERENCES "LoyaltyProgram"("id") ON DELETE RESTRICT,
  "refundId" UUID REFERENCES "PurchaseRefund"("id") ON DELETE RESTRICT,
  "kind" "LoyaltyEntryKind" NOT NULL, "amountMilli" BIGINT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LoyaltyEntry_sign" CHECK (("kind" IN ('EARN', 'REFUND_REDEEM') AND "amountMilli" > 0) OR ("kind" IN ('REDEEM', 'REFUND_EARN') AND "amountMilli" < 0)),
  CONSTRAINT "LoyaltyEntry_refund_kind" CHECK (("refundId" IS NULL) = ("kind" IN ('EARN', 'REDEEM')))
);
CREATE INDEX "LoyaltyEntry_passId_createdAt_idx" ON "LoyaltyEntry"("passId", "createdAt");
CREATE UNIQUE INDEX "LoyaltyEntry_purchase_kind" ON "LoyaltyEntry"("purchaseId", "kind") WHERE "refundId" IS NULL;
CREATE UNIQUE INDEX "LoyaltyEntry_refund_kind" ON "LoyaltyEntry"("refundId", "kind") WHERE "refundId" IS NOT NULL;
CREATE TRIGGER "LoyaltyProgram_immutable" BEFORE UPDATE OR DELETE ON "LoyaltyProgram" FOR EACH ROW EXECUTE FUNCTION protect_v2_history();
CREATE TRIGGER "LoyaltyEntry_immutable" BEFORE UPDATE OR DELETE ON "LoyaltyEntry" FOR EACH ROW EXECUTE FUNCTION protect_v2_history();
CREATE TRIGGER "PurchaseRefund_immutable" BEFORE UPDATE OR DELETE ON "PurchaseRefund" FOR EACH ROW EXECUTE FUNCTION protect_v2_history();
CREATE TRIGGER "RefundLine_immutable" BEFORE UPDATE OR DELETE ON "RefundLine" FOR EACH ROW EXECUTE FUNCTION protect_v2_history();
