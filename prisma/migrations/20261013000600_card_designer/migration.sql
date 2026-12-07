ALTER TABLE "Restaurant"
  ADD COLUMN "programName" TEXT,
  ADD COLUMN "cardTagline" TEXT,
  ADD COLUMN "cardTheme" TEXT NOT NULL DEFAULT 'classic',
  ADD COLUMN "stampIcon" TEXT NOT NULL DEFAULT 'cup',
  ADD COLUMN "cardRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Restaurant" ADD CONSTRAINT "Restaurant_cardTheme_check"
  CHECK ("cardTheme" IN ('classic', 'botanical', 'midnight', 'sunset', 'ocean', 'minimal'));
ALTER TABLE "Restaurant" ADD CONSTRAINT "Restaurant_stampIcon_check"
  CHECK ("stampIcon" IN ('cup', 'bean', 'star', 'heart', 'custom'));
ALTER TABLE "Restaurant" ADD CONSTRAINT "Restaurant_cardRevision_check" CHECK ("cardRevision" >= 0);

CREATE TABLE "RestaurantAsset" (
  "id" UUID NOT NULL,
  "restaurantId" UUID NOT NULL,
  "storageKey" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RestaurantAsset_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RestaurantAsset_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "RestaurantAsset_storageKey_key" ON "RestaurantAsset"("storageKey");
CREATE INDEX "RestaurantAsset_restaurantId_idx" ON "RestaurantAsset"("restaurantId");
