BEGIN;
ALTER TABLE "CommentReply" ALTER COLUMN "userId" DROP NOT NULL,
  ADD COLUMN "teamId" TEXT,
  ADD COLUMN "voice" TEXT,
  ADD COLUMN "sourceUrl" TEXT,
  ADD COLUMN "citations" JSONB,
  ADD COLUMN "warning" TEXT,
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "CommentReply_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "CommentReply_scope" CHECK (
    ("userId" IS NOT NULL AND "teamId" IS NULL AND voice IS NULL)
    OR ("userId" IS NULL AND "teamId" IS NOT NULL AND voice IS NOT NULL AND voice IN ('sekouna','dsig'))
  );
CREATE INDEX "CommentReply_teamId_voice_createdAt_idx" ON "CommentReply" ("teamId", "voice", "createdAt");
ALTER TABLE "AgentMemory" ALTER COLUMN "userId" DROP NOT NULL,
  ADD COLUMN "teamId" TEXT,
  ADD COLUMN "voice" TEXT,
  ADD COLUMN "approvedAt" TIMESTAMP(3),
  ADD COLUMN "documentTitle" TEXT,
  ADD CONSTRAINT "AgentMemory_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "AgentMemory_scope" CHECK (
    ("userId" IS NOT NULL AND "teamId" IS NULL AND voice IS NULL)
    OR ("userId" IS NULL AND "teamId" IS NOT NULL AND voice IS NOT NULL AND voice IN ('sekouna','dsig'))
  );
CREATE INDEX "AgentMemory_teamId_voice_approvedAt_idx" ON "AgentMemory" ("teamId", "voice", "approvedAt");
ALTER TABLE "Prospect" ALTER COLUMN "userId" DROP NOT NULL,
  ADD COLUMN "teamId" TEXT,
  ADD COLUMN "voice" TEXT,
  ADD COLUMN "origin" TEXT,
  ADD COLUMN "qualification" JSONB,
  ADD COLUMN "contactKey" TEXT,
  ADD CONSTRAINT "Prospect_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "Prospect_scope" CHECK (
    ("userId" IS NOT NULL AND "teamId" IS NULL AND voice IS NULL)
    OR ("userId" IS NULL AND "teamId" IS NOT NULL AND voice IS NOT NULL AND voice IN ('sekouna','dsig'))
  );
CREATE INDEX "Prospect_teamId_voice_createdAt_idx" ON "Prospect" ("teamId", "voice", "createdAt");
CREATE UNIQUE INDEX "Prospect_teamId_voice_email_key" ON "Prospect" ("teamId","voice","email");
CREATE UNIQUE INDEX "Prospect_teamId_voice_linkedinUrl_key" ON "Prospect" ("teamId","voice","linkedinUrl");
CREATE UNIQUE INDEX "Prospect_teamId_voice_contactKey_key" ON "Prospect" ("teamId","voice","contactKey");
COMMIT;
