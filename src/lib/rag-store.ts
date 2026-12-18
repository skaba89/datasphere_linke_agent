import { z } from 'zod'
import { db } from '@/lib/db'
import { createRagIndex } from '@/lib/rag-index'

const entrySchema = z.object({
  sourceId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/),
  text: z.string().max(256 * 1024),
}).strict()
const snapshotSchema = z.array(entrySchema).max(3200)
type Entry = z.infer<typeof entrySchema>
type Snapshot = { revision: number; documents: unknown }

export class RagStoreError extends Error {
  constructor(readonly code: 'RAG_CONFLICT' | 'RAG_CORRUPT') { super(code) }
}

// Rebuild per operation from bounded persistent state; never share a corpus cache.
export function hydratePrivateCorpus(userId: string, snapshot: Snapshot | null) {
  const index = createRagIndex(userId)
  if (!snapshot) return { index, entries: [] as Entry[], revision: 0 }
  const parsed = snapshotSchema.safeParse(snapshot.documents)
  if (!parsed.success || snapshot.revision !== parsed.data.length
    || parsed.data.reduce((bytes, entry) => bytes + Buffer.byteLength(entry.text), 0) > 2 * 1024 * 1024) {
    throw new RagStoreError('RAG_CORRUPT')
  }
  try {
    for (const entry of parsed.data) {
      const previous = index.history(userId, entry.sourceId).length
      const next = index.ingest(userId, entry.sourceId, entry.text)
      if (next.version !== previous + 1) throw new RagStoreError('RAG_CORRUPT')
    }
  } catch {
    // Do not leak corrupt document content or disclose underlying errors.
    throw new RagStoreError('RAG_CORRUPT')
  }
  return { index, entries: parsed.data, revision: snapshot.revision }
}

export function planPrivateIngest(userId: string, snapshot: Snapshot | null, sourceId: string, text: string) {
  const { index, entries, revision } = hydratePrivateCorpus(userId, snapshot)
  const previous = index.history(userId, sourceId).length
  const reference = index.ingest(userId, sourceId, text)
  const changed = reference.version !== previous
  return { reference, changed, revision, documents: changed ? [...entries, { sourceId, text }] : entries }
}

// The only scope selector is the verified session user ID from the route.
// Prisma CAS checks the exact snapshot and prevents lost updates / quota bypass.
export async function ingestPrivateDocument(userId: string, sourceId: string, text: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await db.ragCorpus.findUnique({ where: { userId }, select: { revision: true, documents: true } })
    const plan = planPrivateIngest(userId, row, sourceId, text)
    if (!plan.changed) return plan.reference
    const data = { revision: plan.revision + 1, documents: plan.documents }
    const result = row
      ? await db.ragCorpus.updateMany({ where: { userId, revision: plan.revision }, data })
      : await db.ragCorpus.createMany({ data: [{ userId, ...data }], skipDuplicates: true })
    if (result.count === 1) return plan.reference
  }
  throw new RagStoreError('RAG_CONFLICT')
}

async function load(userId: string) {
  const snapshot = await db.ragCorpus.findUnique({ where: { userId }, select: { revision: true, documents: true } })
  return hydratePrivateCorpus(userId, snapshot).index
}

export async function searchPrivateCorpus(userId: string, query: string, limit?: number) {
  return (await load(userId)).search(userId, query, limit)
}

export async function privateDocumentHistory(userId: string, sourceId: string) {
  return (await load(userId)).history(userId, sourceId)
}
