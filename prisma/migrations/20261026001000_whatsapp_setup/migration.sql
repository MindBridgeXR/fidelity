CREATE TABLE "WhatsAppSetup" (
  "restaurantId" UUID PRIMARY KEY REFERENCES "Restaurant"("id") ON DELETE RESTRICT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "messages" JSONB NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WhatsAppSetup_status_check" CHECK ("status" IN ('PENDING', 'VERIFYING', 'CONNECTED'))
);
CREATE TABLE "WhatsAppSetupInvitation" (
  "id" UUID PRIMARY KEY,
  "restaurantId" UUID NOT NULL REFERENCES "Restaurant"("id") ON DELETE RESTRICT,
  "createdById" UUID NOT NULL,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "revokedAt" TIMESTAMPTZ(3),
  "usedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "WhatsAppSetupInvitation_restaurantId_idx" ON "WhatsAppSetupInvitation"("restaurantId");
