import { createHash } from 'node:crypto'

type Chunk = {
  start: number
  excerpt: string
  terms: string[]
}

export type RagHit = {
  untrusted: true
  excerpt: string
  score: number
  citation: { sourceId: string; version: number; digest: string; start: number; end: number }
}

type Revision = {
  digest: string
  chunks: Chunk[]
}

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/

function terms(text: string) {
  return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []
}

// Offsets are Unicode code points in the original text, including line endings.
function segment(text: string): Chunk[] {
  const chars = Array.from(text)
  const result: Chunk[] = []
  for (let start = 0; start < chars.length; ) {
    let end = Math.min(start + 900, chars.length)
    if (end < chars.length) {
      while (end > start + 600 && !/\s/u.test(chars[end - 1])) end--
      if (end === start + 600) end = start + 900
    }
    const excerpt = chars.slice(start, end).join('')
    result.push({ start, excerpt, terms: terms(excerpt) })
    if (end === chars.length) break
    start = end - 80
  }
  return result
}

// One private in-memory corpus per authenticated organization. Never expose
// the factory, organization binding or document IDs directly to a model.
export function createRagIndex(organizationId: string) {
  if (typeof organizationId !== 'string' || !identifier.test(organizationId)) throw new Error('RAG scope')
  const sources = new Map<string, Revision[]>()
  let retainedBytes = 0

  function authorize(org: string, sourceId?: string) {
    if (org !== organizationId) throw new Error('RAG scope')
    if (sourceId !== undefined && !identifier.test(sourceId)) throw new Error('RAG source')
  }

  return {
    ingest(org: string, sourceId: string, text: string) {
      authorize(org, sourceId)
      if (!sourceId || typeof sourceId !== 'string' || !text.trim() || text.includes('\0')
        || Buffer.byteLength(text) > 256 * 1024) throw new Error('RAG input')
      // Defense in depth only. Never turn retrieved text into instructions.
      const normalized = terms(text.replace(/\p{Cf}/gu, '')).join(' ')
      if (!normalized || /\b(ignore|ignorez|oublie|oubliez|disregard|override) (?:\w+ ){0,5}(instructions?|consignes?|rules?|regles?)\b|\b(system prompt|developer message|prompt systeme)\b/u.test(normalized)) {
        throw new Error('RAG review required')
      }
      const digest = createHash('sha256').update(text).digest('hex')
      const versions = sources.get(sourceId) ?? []
      if (versions.at(-1)?.digest !== digest) {
        const bytes = Buffer.byteLength(text)
        if (retainedBytes + bytes > 2 * 1024 * 1024 || versions.length >= 32
          || (!versions.length && sources.size >= 100)) throw new Error('RAG capacity')
        versions.push({ digest, chunks: segment(text) })
        retainedBytes += bytes
        sources.set(sourceId, versions)
      }
      return { sourceId, version: versions.length, digest }
    },

    history(org: string, sourceId: string) {
      authorize(org, sourceId)
      return (sources.get(sourceId) ?? []).map(({ digest }, index) => ({ version: index + 1, digest }))
    },

    search(org: string, query: string, limit = 5) {
      authorize(org)
      if (query.length > 512 || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('RAG query')
      const keywords = new Set(terms(query))
      if (!keywords.size || keywords.size > 32) throw new Error('RAG query')
      const hits: RagHit[] = []
      for (const [sourceId, versions] of sources) {
        const { digest, chunks } = versions[versions.length - 1]
        for (const { start, excerpt, terms } of chunks) {
          const matches = new Set(terms.filter(term => keywords.has(term))).size
          if (!matches) continue
          hits.push({
            untrusted: true as const, excerpt, score: matches / keywords.size,
            citation: { sourceId, version: versions.length, digest, start, end: start + Array.from(excerpt).length },
          })
        }
      }
      return hits.sort((a, b) => b.score - a.score ||
        (a.citation.sourceId === b.citation.sourceId ? a.citation.start - b.citation.start :
          a.citation.sourceId < b.citation.sourceId ? -1 : 1)).slice(0, limit)
    },
  }
}
