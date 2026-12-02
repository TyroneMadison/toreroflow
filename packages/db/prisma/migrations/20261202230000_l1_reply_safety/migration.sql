-- L1 reply safety (Workflows keyword triggers, Torerone only). Additive only:
-- new columns with defaults on DmAccount, DmAutomation, DmAutomationRun and
-- LandingLead, and two new tables (LandingVisit, YouTubeQuotaDay).

-- AlterTable
ALTER TABLE "DmAccount" ADD COLUMN     "replyHourlyCap" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "DmAutomation" ADD COLUMN     "autoPauseAfter" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "autoPausedAt" TIMESTAMP(3),
ADD COLUMN     "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pauseReason" TEXT,
ADD COLUMN     "replyDelayMaxSec" INTEGER NOT NULL DEFAULT 90,
ADD COLUMN     "replyDelayMinSec" INTEGER NOT NULL DEFAULT 20;

-- AlterTable
ALTER TABLE "DmAutomationRun" ADD COLUMN     "checkAt" TIMESTAMP(3),
ADD COLUMN     "checkedAt" TIMESTAMP(3),
ADD COLUMN     "failKind" TEXT,
ADD COLUMN     "replyText" TEXT,
ADD COLUMN     "variant" INTEGER;

-- AlterTable
ALTER TABLE "LandingLead" ADD COLUMN     "contactedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LandingVisit" (
    "id" TEXT NOT NULL,
    "landingPageId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT '',
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LandingVisit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YouTubeQuotaDay" (
    "day" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 0,
    "replies" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "YouTubeQuotaDay_pkey" PRIMARY KEY ("day")
);

-- CreateIndex
CREATE UNIQUE INDEX "LandingVisit_landingPageId_day_source_key" ON "LandingVisit"("landingPageId", "day", "source");

-- AddForeignKey
ALTER TABLE "LandingVisit" ADD CONSTRAINT "LandingVisit_landingPageId_fkey" FOREIGN KEY ("landingPageId") REFERENCES "LandingPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

