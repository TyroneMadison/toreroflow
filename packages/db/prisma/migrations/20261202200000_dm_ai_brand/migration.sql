-- AI replies per brand (client): live knowledge sources, the contact email,
-- the automated-assistant disclosure and the brand's own Anthropic key (both
-- keys encrypted). Additive only: one new table, and the handoff topics
-- default gains "custom" (custom quotes and negotiation) for new rows; existing
-- rows keep the topics they have.

-- AlterTable
ALTER TABLE "DmAiSettings" ALTER COLUMN "handoffTopics" SET DEFAULT ARRAY['price','refund','complaint','person','custom']::TEXT[];

-- CreateTable
CREATE TABLE "DmAiBrand" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "sourceHeader" TEXT NOT NULL DEFAULT 'Authorization',
    "sourceKeyEnc" TEXT,
    "contactEmail" TEXT,
    "disclose" BOOLEAN NOT NULL DEFAULT true,
    "discloseText" TEXT NOT NULL DEFAULT '',
    "anthropicKeyEnc" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DmAiBrand_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DmAiBrand_clientId_key" ON "DmAiBrand"("clientId");

-- AddForeignKey
ALTER TABLE "DmAiBrand" ADD CONSTRAINT "DmAiBrand_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
