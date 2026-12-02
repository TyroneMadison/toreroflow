-- LD1: a landing page can be deleted; its leads stay as history.
-- The lead's page link becomes optional and is set to NULL when the page goes
-- (it cascaded before). The delete copies the page's title and slug onto its
-- leads first, so the Leads list and CSV still name the page.
-- Safe on live data: new nullable columns and a dropped NOT NULL are
-- metadata-only; the foreign key is re-added over rows that already satisfy it.
ALTER TABLE "LandingLead" ADD COLUMN "pageTitle" TEXT;
ALTER TABLE "LandingLead" ADD COLUMN "pageSlug" TEXT;
ALTER TABLE "LandingLead" ALTER COLUMN "landingPageId" DROP NOT NULL;
ALTER TABLE "LandingLead" DROP CONSTRAINT "LandingLead_landingPageId_fkey";
ALTER TABLE "LandingLead" ADD CONSTRAINT "LandingLead_landingPageId_fkey" FOREIGN KEY ("landingPageId") REFERENCES "LandingPage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
