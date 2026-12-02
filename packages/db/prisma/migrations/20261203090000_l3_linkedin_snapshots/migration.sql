-- LinkedIn's numbers for each post, once a week, kept for good (L3, item 21,
-- Torerone only). LinkedIn's API only answers for recent posts, so Measure and
-- the monthly report fall back to these rows once a live read stops coming
-- back. Additive: one new table, nothing existing changes.

-- CreateTable
CREATE TABLE "LinkedInMetricSnapshot" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "postTargetId" TEXT NOT NULL,
    "platformPostId" TEXT NOT NULL,
    "postUrn" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT,
    "publishedAt" TIMESTAMP(3),
    "weekOf" DATE NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "views" INTEGER,
    "watchTimeSec" DOUBLE PRECISION,
    "impressions" INTEGER,
    "membersReached" INTEGER,
    "reactions" INTEGER,
    "comments" INTEGER,
    "reposts" INTEGER,
    "clicks" INTEGER,
    "metrics" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LinkedInMetricSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LinkedInMetricSnapshot_postTargetId_weekOf_key" ON "LinkedInMetricSnapshot"("postTargetId", "weekOf");

-- CreateIndex
CREATE INDEX "LinkedInMetricSnapshot_clientId_capturedAt_idx" ON "LinkedInMetricSnapshot"("clientId", "capturedAt");

-- CreateIndex
CREATE INDEX "LinkedInMetricSnapshot_platformPostId_capturedAt_idx" ON "LinkedInMetricSnapshot"("platformPostId", "capturedAt");
