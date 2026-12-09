-- Remove ten features (2026-12-08): Fan-out and Preflight, Templates,
-- Approvals, Studio Edit and Clips, Brand kit, Assets, the Carousels writer
-- and Sunra, Requests, Rollup and Comments. Every table, column and enum
-- dropped here was read and written only by those features. Kept: the
-- knowledge base (KnowledgeNote, KnowledgeFile), RateLimitBucket (signing and
-- landing pages), Workflow (Auto-post rules), BotIdentity (fullAccess),
-- DriveImport and VideoAnalysis.
--
-- IF EXISTS and CASCADE so the migration cannot stop halfway on a constraint
-- name that drifted; CASCADE only reaches foreign keys between these tables.

-- Columns
ALTER TABLE "Client"
  DROP COLUMN IF EXISTS "autoImport",
  DROP COLUMN IF EXISTS "censorWords",
  DROP COLUMN IF EXISTS "judgeTuning",
  DROP COLUMN IF EXISTS "trends";
ALTER TABLE "PostTarget" DROP COLUMN IF EXISTS "overrides";
ALTER TABLE "BotIdentity" DROP COLUMN IF EXISTS "scopes";

-- Tables
DROP TABLE IF EXISTS
  "ApprovalComment",
  "ApprovalLink",
  "Template",
  "PreflightOverride",
  "CarouselDraft",
  "SunraQuote",
  "ContentRequest",
  "RequestFormLink",
  "RequestFormAudit",
  "BrandKit",
  "LibraryAsset",
  "RepurposeJob",
  "ClipCollectionItem",
  "ClipCollection",
  "ClipActivity",
  "ClipCandidate",
  "ClipJob",
  "YouTubeImport",
  "Recipe",
  "EditComment",
  "EditVersion",
  "ReviewLink",
  "EditAsset",
  "EditProject",
  "CaptionTemplate"
  CASCADE;

-- Enums
DROP TYPE IF EXISTS "TemplateScope";
