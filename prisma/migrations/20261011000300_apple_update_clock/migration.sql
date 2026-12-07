-- A sequence can allocate tags in an order different from transaction commit
-- order. A row-locked clock keeps a later visible tag from hiding an earlier
-- transaction that is still committing on another pass.
CREATE TABLE "PassUpdateClock" (
  "id" INTEGER NOT NULL,
  "value" BIGINT NOT NULL DEFAULT 0,
  CONSTRAINT "PassUpdateClock_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PassUpdateClock_singleton" CHECK ("id" = 1),
  CONSTRAINT "PassUpdateClock_nonnegative" CHECK ("value" >= 0)
);
INSERT INTO "PassUpdateClock" ("id", "value") SELECT 1, COALESCE(MAX("updateTag"), 0) FROM "Pass";
ALTER TABLE "Pass" ALTER COLUMN "updateTag" SET DEFAULT 0;
DROP SEQUENCE IF EXISTS "Pass_updateTag_seq";
ALTER TABLE "AppleRegistration" ADD COLUMN "updateTag" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "AppleDevice" ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
