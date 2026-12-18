-- Additive only; do not modify any existing application rows.
CREATE TABLE "RagCorpus" (
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "documents" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RagCorpus_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "RagCorpus" ADD CONSTRAINT "RagCorpus_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
