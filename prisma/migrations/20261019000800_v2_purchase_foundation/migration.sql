CREATE TYPE "StaffRole" AS ENUM ('OPERATOR', 'RESTAURANT_ADMIN', 'SUPER_ADMIN');
CREATE TYPE "MerchantStatus" AS ENUM ('DRAFT', 'ACTIVE');
ALTER TABLE "StaffUser" ALTER COLUMN "restaurantId" DROP NOT NULL;
ALTER TABLE "StaffUser" ADD COLUMN "role" "StaffRole" NOT NULL DEFAULT 'OPERATOR', ADD COLUMN "disabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "StaffUser" ADD CONSTRAINT "StaffUser_role_scope" CHECK (("role" = 'SUPER_ADMIN' AND "restaurantId" IS NULL) OR ("role" <> 'SUPER_ADMIN' AND "restaurantId" IS NOT NULL));
ALTER TABLE "Restaurant" ADD COLUMN "status" "MerchantStatus" NOT NULL DEFAULT 'ACTIVE', ADD COLUMN "currency" TEXT, ADD COLUMN "purchaseMode" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "menuRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Restaurant" ADD CONSTRAINT "Restaurant_purchase_currency" CHECK (NOT "purchaseMode" OR ("currency" IS NOT NULL AND "currency" IN ('QAR', 'TND', 'DZD')));
ALTER TABLE "StaffSession" ADD COLUMN "restaurantContextId" UUID REFERENCES "Restaurant"("id") ON DELETE SET NULL;

CREATE TABLE "StaffInvitation" (
  "id" UUID PRIMARY KEY, "restaurantId" UUID NOT NULL REFERENCES "Restaurant"("id") ON DELETE RESTRICT,
  "email" TEXT NOT NULL, "name" TEXT NOT NULL, "role" "StaffRole" NOT NULL,
  "tokenHash" TEXT NOT NULL UNIQUE, "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "acceptedAt" TIMESTAMPTZ(3), "revokedAt" TIMESTAMPTZ(3), "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StaffInvitation_merchant_role" CHECK ("role" <> 'SUPER_ADMIN')
);
CREATE INDEX "StaffInvitation_restaurantId_idx" ON "StaffInvitation"("restaurantId");
CREATE TABLE "AuditEvent" (
  "id" UUID PRIMARY KEY, "actorId" UUID NOT NULL, "restaurantId" UUID, "action" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AuditEvent_restaurantId_createdAt_idx" ON "AuditEvent"("restaurantId", "createdAt");
CREATE TABLE "MenuItem" (
  "id" UUID PRIMARY KEY, "restaurantId" UUID NOT NULL REFERENCES "Restaurant"("id") ON DELETE RESTRICT,
  "name" TEXT NOT NULL, "category" TEXT NOT NULL, "variant" TEXT NOT NULL, "priceMinor" INTEGER NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true, CONSTRAINT "MenuItem_price" CHECK ("priceMinor" > 0 AND "priceMinor" <= 10000000)
);
CREATE INDEX "MenuItem_restaurantId_active_idx" ON "MenuItem"("restaurantId", "active");
CREATE TABLE "Purchase" (
  "id" UUID PRIMARY KEY, "restaurantId" UUID NOT NULL REFERENCES "Restaurant"("id") ON DELETE RESTRICT,
  "passId" UUID NOT NULL REFERENCES "Pass"("id") ON DELETE RESTRICT,
  "staffUserId" UUID NOT NULL REFERENCES "StaffUser"("id") ON DELETE RESTRICT,
  "idempotencyKey" TEXT NOT NULL UNIQUE, "inputHash" TEXT NOT NULL, "currency" TEXT NOT NULL,
  "menuRevision" INTEGER NOT NULL, "programRevision" INTEGER NOT NULL,
  "subtotalMinor" INTEGER NOT NULL, "discountMinor" INTEGER NOT NULL, "totalMinor" INTEGER NOT NULL,
  "quantity" INTEGER NOT NULL, "result" JSONB NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Purchase_totals" CHECK ("subtotalMinor" > 0 AND "discountMinor" >= 0 AND "totalMinor" >= 0 AND "totalMinor" = "subtotalMinor" - "discountMinor" AND "quantity" BETWEEN 1 AND 50)
);
CREATE INDEX "Purchase_restaurantId_createdAt_idx" ON "Purchase"("restaurantId", "createdAt");
CREATE TABLE "PurchaseLine" (
  "id" UUID PRIMARY KEY, "purchaseId" UUID NOT NULL REFERENCES "Purchase"("id") ON DELETE RESTRICT,
  "menuItemId" UUID NOT NULL REFERENCES "MenuItem"("id") ON DELETE RESTRICT,
  "name" TEXT NOT NULL, "variant" TEXT NOT NULL, "unitPriceMinor" INTEGER NOT NULL, "quantity" INTEGER NOT NULL,
  CONSTRAINT "PurchaseLine_amount" CHECK ("unitPriceMinor" > 0 AND "quantity" BETWEEN 1 AND 50)
);
ALTER TABLE "DrinkEvent" ADD COLUMN "purchaseId" UUID REFERENCES "Purchase"("id") ON DELETE RESTRICT;
CREATE INDEX "DrinkEvent_purchaseId_idx" ON "DrinkEvent"("purchaseId");

CREATE FUNCTION protect_v2_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'V2 history is append-only'; END;
$$;
CREATE TRIGGER "Purchase_immutable" BEFORE UPDATE OR DELETE ON "Purchase" FOR EACH ROW EXECUTE FUNCTION protect_v2_history();
CREATE TRIGGER "PurchaseLine_immutable" BEFORE UPDATE OR DELETE ON "PurchaseLine" FOR EACH ROW EXECUTE FUNCTION protect_v2_history();
CREATE TRIGGER "AuditEvent_immutable" BEFORE UPDATE OR DELETE ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION protect_v2_history();
