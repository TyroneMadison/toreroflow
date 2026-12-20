-- AI Responder: chat labels, what the AI learned in a chat, the owner text
-- marker, the kind of each AI message, ratings, and the responder knowledge
-- base. Every new column is nullable or has a safe default. Nothing is
-- dropped or renamed.

-- AlterTable
ALTER TABLE "DmThread"
  ADD COLUMN "aiLabel" TEXT,
  ADD COLUMN "aiLabelLocked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "aiFacts" JSONB,
  ADD COLUMN "aiAlertAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "DmAiDraft"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'reply',
  ADD COLUMN "asked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "rating" TEXT;

-- AlterTable
ALTER TABLE "KnowledgeFile"
  ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'studio',
  ADD COLUMN "sourceUrl" TEXT,
  ADD COLUMN "parentId" TEXT,
  ADD COLUMN "fetchedAt" TIMESTAMP(3),
  ADD COLUMN "note" TEXT;

-- CreateIndex
CREATE INDEX "DmThread_dmAccountId_aiLabel_idx" ON "DmThread"("dmAccountId", "aiLabel");

-- CreateIndex
CREATE INDEX "KnowledgeFile_clientId_scope_idx" ON "KnowledgeFile"("clientId", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeFile_clientId_scope_sourceUrl_key" ON "KnowledgeFile"("clientId", "scope", "sourceUrl");

-- AddForeignKey
ALTER TABLE "KnowledgeFile" ADD CONSTRAINT "KnowledgeFile_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "KnowledgeFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
