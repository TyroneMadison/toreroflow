-- Per-video landing pages and their leads (K1, Torerone only), and the
-- per-brand sender address their emails go out from. Additive only: new tables
-- and one nullable column, so every existing row and route is untouched.

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "senderEmail" TEXT;

-- CreateTable
CREATE TABLE "LandingPage" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "calendarPostId" TEXT,
    "title" TEXT NOT NULL,
    "thumbKey" TEXT,
    "destinationUrl" TEXT,
    "keyword" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "fileKey" TEXT,
    "fileName" TEXT,
    "fileSize" INTEGER,
    "fileType" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LandingPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LandingLead" (
    "id" TEXT NOT NULL,
    "landingPageId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "heardAbout" TEXT NOT NULL,
    "heardAboutOther" TEXT,
    "calendarPostId" TEXT,
    "keyword" TEXT,
    "platform" TEXT,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmContent" TEXT,
    "referrer" TEXT,
    "repeat" BOOLEAN NOT NULL DEFAULT false,
    "emailStatus" TEXT NOT NULL DEFAULT 'queued',
    "emailError" TEXT,
    "emailAttempts" INTEGER NOT NULL DEFAULT 0,
    "emailSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LandingLead_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LandingPage_slug_key" ON "LandingPage"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "LandingPage_calendarPostId_key" ON "LandingPage"("calendarPostId");

-- CreateIndex
CREATE INDEX "LandingPage_clientId_createdAt_idx" ON "LandingPage"("clientId", "createdAt");

-- CreateIndex
CREATE INDEX "LandingLead_landingPageId_createdAt_idx" ON "LandingLead"("landingPageId", "createdAt");

-- CreateIndex
CREATE INDEX "LandingLead_landingPageId_email_idx" ON "LandingLead"("landingPageId", "email");

-- CreateIndex
CREATE INDEX "LandingLead_clientId_createdAt_idx" ON "LandingLead"("clientId", "createdAt");

-- CreateIndex
CREATE INDEX "LandingLead_emailStatus_idx" ON "LandingLead"("emailStatus");

-- AddForeignKey
ALTER TABLE "LandingPage" ADD CONSTRAINT "LandingPage_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LandingLead" ADD CONSTRAINT "LandingLead_landingPageId_fkey" FOREIGN KEY ("landingPageId") REFERENCES "LandingPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

