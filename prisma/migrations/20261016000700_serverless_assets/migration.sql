-- Public, content-addressed PNGs survive serverless instance replacement.
-- Never store signed pass ZIPs or customer QR credentials in this table.
CREATE TABLE "StoredAsset" (
  "key" TEXT NOT NULL,
  "content" BYTEA NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoredAsset_pkey" PRIMARY KEY ("key")
);
