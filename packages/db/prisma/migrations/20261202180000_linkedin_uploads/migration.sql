-- LinkedIn video posts, manual-upload matches and per-video analytics (J2,
-- Torerone only). Adds LinkedIn as a platform (through Zernio) and the table
-- that ties a LinkedIn post made by hand to its calendar video.

-- AlterEnum
ALTER TYPE "Platform" ADD VALUE 'linkedin';

-- CreateTable
CREATE TABLE "LinkedInManualPost" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "linkedinPostId" TEXT NOT NULL,
    "url" TEXT,
    "content" TEXT,
    "postedAt" TIMESTAMP(3),
    "durationSec" DOUBLE PRECISION,
    "status" TEXT NOT NULL,
    "calendarPostId" TEXT,
    "postTargetId" TEXT,
    "score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "candidates" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinkedInManualPost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LinkedInManualPost_socialAccountId_linkedinPostId_key" ON "LinkedInManualPost"("socialAccountId", "linkedinPostId");

-- CreateIndex
CREATE INDEX "LinkedInManualPost_calendarPostId_idx" ON "LinkedInManualPost"("calendarPostId");

-- CreateIndex
CREATE INDEX "LinkedInManualPost_clientId_status_idx" ON "LinkedInManualPost"("clientId", "status");
