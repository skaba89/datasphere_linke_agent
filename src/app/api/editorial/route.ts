import { db } from '@/lib/db'
import { getCurrentUserId } from '@/lib/auth'
import { approved, authorize, command, compose, records, Refusal, spaces } from '@/lib/editorial'
import type { Command } from '@/lib/editorial'
import type { Prisma } from '@prisma/client'

export const dynamic = 'force-dynamic'

async function authenticated(run: (userId: string) => Promise<unknown>) {
  try {
    const userId = await getCurrentUserId()
    if (!userId) throw new Refusal(401, 'Connexion requise.')
    return Response.json(await run(userId), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const failure = error instanceof Refusal ? error : new Refusal(500, 'Opération interrompue.')
    return Response.json({ error: failure.message }, { status: failure.status })
  }
}

export function GET() {
  return authenticated(userId => db.$transaction(tx => spaces(tx,userId)))
}

function conflict(): never {
  throw new Refusal(409, 'Élément absent, déjà traité ou modifié. Actualisez la liste.')
}

async function apply(tx: Prisma.TransactionClient, userId: string, cmd: Command) {
  const scope = await authorize(tx,userId,cmd)
  const audit = (targetType: string, targetId: string) => tx.auditLog.create({ data: {
    actorId: userId, actorEmail: '', targetId, targetType,
    action: 'editorial.' + cmd.action, details: JSON.stringify(scope)
  } })
  switch (cmd.action) {
    case 'list': {
      const docs = await tx.agentMemory.findMany({
        where: { ...scope, category: 'editorial' }, orderBy: { createdAt: 'desc' },
        select: { id: true, documentTitle: true, approvedAt: true, value: true }
      })
      const replies = await tx.commentReply.findMany({
        where: scope, orderBy: { createdAt: 'desc' }, take: 100,
        select: { id: true, revision: true, status: true, sourceUrl: true,
          generatedReply: true, editedReply: true, commenterText: true,
          warning: true, citations: true }
      })
      return { docs, replies }
    }
    case 'listLeads': {
      const leads = await tx.prospect.findMany({
        where: scope, orderBy: [{ score: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, name: true, company: true, title: true, origin: true,
          score: true, qualification: true }
      })
      return { leads }
    }
    case 'source':
      return tx.agentMemory.create({
        data: { ...scope, key: crypto.randomUUID(), category: 'editorial', documentTitle: cmd.title, value: cmd.value },
        select: { id: true }
      })
    case 'approveSource': {
      const changed = await tx.agentMemory.updateMany({
        where: { ...scope, id: cmd.id, category: 'editorial', approvedAt: null },
        data: { approvedAt: new Date() }
      })
      if (!changed.count) conflict()
      await audit('AgentMemory',cmd.id)
      return { approved: true }
    }
    case 'import': {
      const rows = records(cmd)
      const { count } = await tx.prospect.createMany({
        data: rows.map(row => ({ ...row, ...scope, scoredAt: new Date() })), skipDuplicates: true
      })
      return { added: count, duplicates: rows.length - count }
    }
    case 'edit':
    case 'approve': {
      const updated = await tx.commentReply.updateMany({
        where: { ...scope, id: cmd.id, revision: cmd.revision, status: { in: ['pending','edited'] } },
        data: { revision: { increment: 1 }, ...(cmd.action === 'edit'
          ? { editedReply: cmd.reply, status: 'edited' } : { status: 'approved' }) }
      })
      if (!updated.count) conflict()
      if (cmd.action === 'approve') await audit('CommentReply',cmd.id)
      return { revision: cmd.revision + 1 }
    }
    case 'copy': {
      const item = await tx.commentReply.findFirst({
        where: { ...scope, id: cmd.id, revision: cmd.revision, status: 'approved' }
      })
      if (!item) conflict()
      return { text: item.editedReply ?? item.generatedReply }
    }
    default: throw new Refusal(400,'Opération invalide.')
  }
}

export function POST(request: Request) {
  return authenticated(async userId => {
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        request.headers.get('sec-fetch-site') === 'cross-site') {
      throw new Refusal(403, 'Requête refusée.')
    }
    if (Number(request.headers.get('content-length')) > 900000) throw new Refusal(413,'Import trop volumineux.')
    const parsed = command.safeParse(await request.json().catch(() => null))
    if (!parsed.success) throw new Refusal(400, 'Champs invalides ou autorisation manquante.')
    const cmd = parsed.data
    if (cmd.action !== 'generate') return db.$transaction(tx => apply(tx,userId,cmd))

    // No network calls in the transaction. Recheck membership and evidence after inference.
    const docs = await db.$transaction(async tx => approved(tx,await authorize(tx,userId,cmd)))
    const draft = await compose(cmd,docs)
    return db.$transaction(async tx => {
      const scope = await authorize(tx,userId,cmd)
      const current = await approved(tx,scope)
      if (draft.citations.some(c => !current.some(d => c.id === d.id && d.value.includes(c.quote)))) conflict()
      return tx.commentReply.create({
        data: { ...scope, ...draft, commenterName: 'Manuel', commenterText: cmd.topic, sourceUrl: cmd.url || null },
        select: { id: true }
      })
    })
  })
}
