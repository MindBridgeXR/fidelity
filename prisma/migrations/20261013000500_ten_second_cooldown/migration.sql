ALTER TABLE "Restaurant" ALTER COLUMN "cooldownSeconds" SET DEFAULT 10;

-- Update the standard cooldown and the demo restaurant used for scanner tests.
-- Other restaurants with explicitly customized intervals keep their settings.
UPDATE "Restaurant" SET "cooldownSeconds" = 10
WHERE "cooldownSeconds" = 120 OR "slug" = 'demo-cafe';
