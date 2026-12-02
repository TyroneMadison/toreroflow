-- L2 (Torerone only): sender name and Reply-To, the thank-you next step, one
-- lead per (page, lower-cased email) with every submit kept as a touch, and a
-- log of every email sent through Resend. New columns are nullable or have
-- defaults; existing duplicate leads are merged, keeping the earliest row (the
-- first touch) and every submit as a LeadTouch, before the unique index.

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "senderName" TEXT,
ADD COLUMN     "replyTo" TEXT;

-- AlterTable
ALTER TABLE "LandingPage" ADD COLUMN     "nextStepLabel" TEXT,
ADD COLUMN     "nextStepUrl" TEXT;

-- AlterTable
ALTER TABLE "LandingLead" ADD COLUMN     "touchCount" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "lastTouchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "verifiedAt" TIMESTAMP(3),
ADD COLUMN     "openedAt" TIMESTAMP(3),
ADD COLUMN     "unsubscribedAt" TIMESTAMP(3),
ADD COLUMN     "emailMessageId" TEXT,
ADD COLUMN     "emailDelivery" TEXT;

-- CreateTable
CREATE TABLE "LeadTouch" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "landingPageId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmContent" TEXT,
    "keyword" TEXT,
    "platform" TEXT,
    "heardAbout" TEXT,
    "heardAboutOther" TEXT,
    "referrer" TEXT,
    "uaHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadTouch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailSend" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "toEmail" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "fromName" TEXT NOT NULL,
    "replyTo" TEXT,
    "subject" TEXT NOT NULL,
    "leadId" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "providerId" TEXT,
    "delivery" TEXT,
    "deliveryAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailSend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LeadTouch_leadId_createdAt_idx" ON "LeadTouch"("leadId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSend_providerId_key" ON "EmailSend"("providerId");

-- CreateIndex
CREATE INDEX "EmailSend_clientId_kind_createdAt_idx" ON "EmailSend"("clientId", "kind", "createdAt");

-- AddForeignKey
ALTER TABLE "LeadTouch" ADD CONSTRAINT "LeadTouch_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "LandingLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill 1: emails trimmed and lower case (K1 already stored them that way).
UPDATE "LandingLead" SET "email" = lower(btrim("email")) WHERE "email" <> lower(btrim("email"));

-- Backfill 2: every existing row is one touch, attached to the row that
-- survives for its page and email (the earliest, so first touch stays first).
INSERT INTO "LeadTouch" ("id", "leadId", "landingPageId", "clientId", "slug", "utmSource", "utmMedium", "utmCampaign", "utmContent", "keyword", "platform", "heardAbout", "heardAboutOther", "referrer", "uaHash", "createdAt")
SELECT 'lt_' || r."id", r."keepId", r."landingPageId", r."clientId", p."slug", r."utmSource", r."utmMedium", r."utmCampaign", r."utmContent", r."keyword", r."platform", r."heardAbout", r."heardAboutOther", r."referrer", NULL, r."createdAt"
FROM (
    SELECT l.*, first_value(l."id") OVER (PARTITION BY l."landingPageId", l."email" ORDER BY l."createdAt", l."id") AS "keepId"
    FROM "LandingLead" l
) r
JOIN "LandingPage" p ON p."id" = r."landingPageId";

-- Backfill 3: the surviving row gets the touch count, the last touch, and the
-- latest submit's email outcome (that is the email the person waited for).
WITH keep AS (
    SELECT DISTINCT ON ("landingPageId", "email") "id", "landingPageId", "email"
    FROM "LandingLead" ORDER BY "landingPageId", "email", "createdAt", "id"
), latest AS (
    SELECT DISTINCT ON ("landingPageId", "email") "landingPageId", "email", "emailStatus", "emailError", "emailAttempts", "emailSentAt"
    FROM "LandingLead" ORDER BY "landingPageId", "email", "createdAt" DESC, "id" DESC
), agg AS (
    SELECT "landingPageId", "email", count(*)::int AS n, max("createdAt") AS "last"
    FROM "LandingLead" GROUP BY "landingPageId", "email"
)
UPDATE "LandingLead" l
SET "touchCount" = agg.n,
    "lastTouchAt" = agg."last",
    "repeat" = agg.n > 1,
    "emailStatus" = latest."emailStatus",
    "emailError" = latest."emailError",
    "emailAttempts" = latest."emailAttempts",
    "emailSentAt" = latest."emailSentAt"
FROM keep
JOIN agg ON agg."landingPageId" = keep."landingPageId" AND agg."email" = keep."email"
JOIN latest ON latest."landingPageId" = keep."landingPageId" AND latest."email" = keep."email"
WHERE l."id" = keep."id";

-- Backfill 4: drop the later duplicates (their submits live on as touches).
DELETE FROM "LandingLead" l
WHERE EXISTS (
    SELECT 1 FROM "LandingLead" o
    WHERE o."landingPageId" = l."landingPageId" AND o."email" = l."email"
      AND (o."createdAt" < l."createdAt" OR (o."createdAt" = l."createdAt" AND o."id" < l."id"))
);

-- DropIndex
DROP INDEX "LandingLead_landingPageId_email_idx";

-- CreateIndex
CREATE UNIQUE INDEX "LandingLead_landingPageId_email_key" ON "LandingLead"("landingPageId", "email");
