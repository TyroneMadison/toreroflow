-- Keyword triggers on TikTok, YouTube and X, linked to calendar videos (J1).
-- Adds X (Zernio calls it "twitter") as a platform, the platform post id a
-- published target got, and the rule's platform, delivery and calendar link.
-- Existing Instagram and Messenger rules keep working unchanged: platform is
-- backfilled from their account.

-- AlterEnum
ALTER TYPE "Platform" ADD VALUE 'x';

-- AlterTable
ALTER TABLE "PostTarget" ADD COLUMN     "platformPostId" TEXT;

-- AlterTable
ALTER TABLE "DmAutomation" ADD COLUMN     "appendFormLink" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "bindError" TEXT,
ADD COLUMN     "bindStatus" TEXT,
ADD COLUMN     "boundPostId" TEXT,
ADD COLUMN     "boundUrl" TEXT,
ADD COLUMN     "delivery" TEXT NOT NULL DEFAULT 'dm',
ADD COLUMN     "linkedPostId" TEXT,
ADD COLUMN     "platform" TEXT NOT NULL DEFAULT 'instagram',
ADD COLUMN     "providerAutomationId" TEXT,
ADD COLUMN     "replyIfDmFails" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "DmAutomation_linkedPostId_idx" ON "DmAutomation"("linkedPostId");

-- CreateIndex
CREATE INDEX "DmAutomation_platform_status_idx" ON "DmAutomation"("platform", "status");

-- AddForeignKey
ALTER TABLE "DmAutomation" ADD CONSTRAINT "DmAutomation_linkedPostId_fkey" FOREIGN KEY ("linkedPostId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: every existing rule takes its account's platform (instagram or facebook).
UPDATE "DmAutomation" a SET "platform" = s."platform"::text FROM "SocialAccount" s WHERE s."id" = a."socialAccountId";
