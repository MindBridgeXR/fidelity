CREATE SCHEMA IF NOT EXISTS "public";

CREATE TABLE "Restaurant" (
  "id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "logoUrl" TEXT,
  "brandColor" TEXT NOT NULL DEFAULT '#B71C1C',
  "stampCount" INTEGER NOT NULL DEFAULT 8,
  "defaultCountry" TEXT NOT NULL DEFAULT 'QA',
  "cooldownSeconds" INTEGER NOT NULL DEFAULT 120,
  "iconSvg" TEXT,
  CONSTRAINT "Restaurant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Restaurant_stampCount_check" CHECK ("stampCount" BETWEEN 1 AND 24),
  CONSTRAINT "Restaurant_cooldownSeconds_check" CHECK ("cooldownSeconds" >= 0)
);

CREATE TABLE "Tier" (
  "id" UUID NOT NULL,
  "restaurantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "minPoints" INTEGER NOT NULL,
  "discountPct" INTEGER NOT NULL,
  "color" TEXT NOT NULL,
  CONSTRAINT "Tier_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Tier_minPoints_check" CHECK ("minPoints" >= 0),
  CONSTRAINT "Tier_discountPct_check" CHECK ("discountPct" BETWEEN 0 AND 100)
);

CREATE TABLE "StaffUser" (
  "id" UUID NOT NULL,
  "restaurantId" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  CONSTRAINT "StaffUser_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Customer" (
  "id" UUID NOT NULL,
  "restaurantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "phoneE164" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Pass" (
  "id" UUID NOT NULL,
  "customerId" UUID NOT NULL,
  "token" TEXT NOT NULL,
  "appleSerial" TEXT NOT NULL,
  "appleAuthToken" TEXT NOT NULL,
  "googleObjectId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUpdated" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updateTag" BIGSERIAL NOT NULL,
  CONSTRAINT "Pass_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AppleDevice" (
  "id" UUID NOT NULL,
  "deviceLibraryId" TEXT NOT NULL,
  "pushToken" TEXT NOT NULL,
  CONSTRAINT "AppleDevice_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AppleRegistration" (
  "passId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  CONSTRAINT "AppleRegistration_pkey" PRIMARY KEY ("passId", "deviceId")
);

CREATE TABLE "DrinkEvent" (
  "id" UUID NOT NULL,
  "passId" UUID NOT NULL,
  "staffUserId" UUID NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DrinkEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Restaurant_slug_key" ON "Restaurant"("slug");
CREATE UNIQUE INDEX "Tier_restaurantId_minPoints_key" ON "Tier"("restaurantId", "minPoints");
CREATE UNIQUE INDEX "StaffUser_email_key" ON "StaffUser"("email");
CREATE INDEX "StaffUser_restaurantId_idx" ON "StaffUser"("restaurantId");
CREATE UNIQUE INDEX "Customer_restaurantId_phoneE164_key" ON "Customer"("restaurantId", "phoneE164");
CREATE UNIQUE INDEX "Pass_customerId_key" ON "Pass"("customerId");
CREATE UNIQUE INDEX "Pass_token_key" ON "Pass"("token");
CREATE UNIQUE INDEX "Pass_appleSerial_key" ON "Pass"("appleSerial");
CREATE UNIQUE INDEX "Pass_appleAuthToken_key" ON "Pass"("appleAuthToken");
CREATE UNIQUE INDEX "Pass_googleObjectId_key" ON "Pass"("googleObjectId");
CREATE UNIQUE INDEX "AppleDevice_deviceLibraryId_key" ON "AppleDevice"("deviceLibraryId");
CREATE INDEX "AppleRegistration_deviceId_idx" ON "AppleRegistration"("deviceId");
CREATE UNIQUE INDEX "DrinkEvent_idempotencyKey_key" ON "DrinkEvent"("idempotencyKey");
CREATE INDEX "DrinkEvent_passId_createdAt_idx" ON "DrinkEvent"("passId", "createdAt");
CREATE INDEX "DrinkEvent_staffUserId_createdAt_idx" ON "DrinkEvent"("staffUserId", "createdAt");

ALTER TABLE "Tier" ADD CONSTRAINT "Tier_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StaffUser" ADD CONSTRAINT "StaffUser_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Pass" ADD CONSTRAINT "Pass_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AppleRegistration" ADD CONSTRAINT "AppleRegistration_passId_fkey" FOREIGN KEY ("passId") REFERENCES "Pass"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AppleRegistration" ADD CONSTRAINT "AppleRegistration_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "AppleDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DrinkEvent" ADD CONSTRAINT "DrinkEvent_passId_fkey" FOREIGN KEY ("passId") REFERENCES "Pass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DrinkEvent" ADD CONSTRAINT "DrinkEvent_staffUserId_fkey" FOREIGN KEY ("staffUserId") REFERENCES "StaffUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The lifetime ledger is append-only, including for accidental application writes.
CREATE FUNCTION reject_drink_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DrinkEvent is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER drink_event_append_only
BEFORE UPDATE OR DELETE ON "DrinkEvent"
FOR EACH ROW EXECUTE FUNCTION reject_drink_event_mutation();
