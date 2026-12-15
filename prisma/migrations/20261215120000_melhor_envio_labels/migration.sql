-- Etiquetas compradas no Melhor Envio
ALTER TABLE "fulfillments" ADD COLUMN "melhorEnvioOrderId" TEXT;
ALTER TABLE "fulfillments" ADD COLUMN "melhorEnvioStatus" TEXT;
ALTER TABLE "fulfillments" ADD COLUMN "labelCostCents" INTEGER;
ALTER TABLE "fulfillments" ADD COLUMN "labelPurchasedAt" TIMESTAMP(3);
ALTER TABLE "fulfillments" ADD COLUMN "labelError" TEXT;
ALTER TABLE "fulfillments" ADD COLUMN "trackingSyncedAt" TIMESTAMP(3);
CREATE INDEX "fulfillments_melhorEnvioOrderId_idx" ON "fulfillments"("melhorEnvioOrderId");
