ALTER TABLE "Restaurant" ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'UTC';
-- Preserve the demo's intended local calendar without inferring every country's timezone.
UPDATE "Restaurant" SET "timeZone" = 'Asia/Qatar' WHERE "slug" = 'demo-cafe' AND "defaultCountry" = 'QA';

CREATE TYPE "WalletProvider" AS ENUM ('GOOGLE', 'APPLE');
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED');
CREATE TABLE "WalletDelivery" (
  "id" UUID NOT NULL,
  "passId" UUID NOT NULL,
  "provider" "WalletProvider" NOT NULL,
  "revision" BIGINT NOT NULL DEFAULT 1,
  "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedUntil" TIMESTAMPTZ(3),
  "leaseToken" UUID,
  "lastErrorCode" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WalletDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WalletDelivery_passId_fkey" FOREIGN KEY ("passId") REFERENCES "Pass"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "WalletDelivery_attempts_check" CHECK ("attempts" >= 0),
  CONSTRAINT "WalletDelivery_revision_check" CHECK ("revision" > 0)
);
CREATE UNIQUE INDEX "WalletDelivery_passId_provider_key" ON "WalletDelivery"("passId", "provider");
CREATE INDEX "WalletDelivery_provider_status_availableAt_idx" ON "WalletDelivery"("provider", "status", "availableAt");

-- Reconcile existing passes when their providers become available. No secrets or
-- purchase snapshots are copied into delivery records.
INSERT INTO "WalletDelivery" ("id", "passId", "provider")
SELECT gen_random_uuid(), p."id", provider FROM "Pass" p
CROSS JOIN unnest(ARRAY['GOOGLE', 'APPLE']::"WalletProvider"[]) AS provider;
