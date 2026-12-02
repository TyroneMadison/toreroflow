-- TikTok DMs in the Inbox and AI replies (TT1). When AI replies were last
-- turned on for an account: TikTok chats answer only messages that came after
-- it, never the history the first sync pulled in. Additive: one nullable
-- column, nothing existing changes.

ALTER TABLE "DmAiSettings" ADD COLUMN "enabledAt" TIMESTAMP(3);
