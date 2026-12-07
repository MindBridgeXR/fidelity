-- Merchant-submitted provider IDs must not be claimed by two merchants.
CREATE UNIQUE INDEX "WhatsAppSetup_provider_channel_unique"
  ON "WhatsAppSetup" (("messages"->'provider'->>'channelId'))
  WHERE "messages"->'provider'->>'channelId' IS NOT NULL;
