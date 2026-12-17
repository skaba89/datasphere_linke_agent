import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { verifyCronAuth, getCronSecret } from '@/lib/cron-secret'

// A timeout is not evidence that LinkedIn rejected the POST. Keep the proposal
// out of scheduled-publish until an operator reconciles the external account.
const RECOVERY_THRESHOLD_MS = 15 * 60 * 1000
const BATCH_SIZE = 100

export async function GET(request: Request) {
  const secret = getCronSecret()
  if (!secret) {
    return NextResponse.json({ error: 'Server not configured' }, { status: 500 })
  }

  if (!verifyCronAuth(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startTime = Date.now()
  const recoveryThreshold = new Date(startTime - RECOVERY_THRESHOLD_MS)

  logger.info({ route: 'cron/recover-stuck-publishing' }, 'Recovery cron started')

  const recovered = 0 // Legacy response field. An ambiguous delivery cannot be retried safely.
  let failed = 0
  let skipped = 0
  let errors = 0

  try {
    const candidates = await db.postProposal.findMany({
      where: { status: 'publishing', updatedAt: { lt: recoveryThreshold } },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
      select: { id: true, userId: true, title: true, updatedAt: true },
    })

    for (const proposal of candidates) {
      try {
        const quarantined = await db.$transaction(async tx => {
          // A worker may have finished, reclaimed or edited this row after the scan.
          const result = await tx.postProposal.updateMany({
            where: {
              id: proposal.id, userId: proposal.userId, status: 'publishing',
              updatedAt: proposal.updatedAt,
            },
            data: {
              status: 'failed',
              errorMessage: 'Résultat LinkedIn incertain. Vérifiez le compte avant toute nouvelle tentative.',
            },
          })
          if (result.count !== 1) return false
          if (proposal.userId) {
            await tx.notification.create({
              data: {
                userId: proposal.userId,
                type: 'linkedin',
                title: 'Publication LinkedIn à vérifier',
                message: 'Vérifiez sur LinkedIn si le post « ' + proposal.title.slice(0, 50) +
                  ' » a été publié avant toute nouvelle tentative.',
                link: '/?tab=proposals',
              },
            })
          }
          return true
        })
        if (quarantined) failed++
        else skipped++
      } catch {
        errors++
        logger.error({ proposalId: proposal.id }, 'Could not quarantine uncertain LinkedIn delivery')
      }
    }

    const durationMs = Date.now() - startTime
    logger.info({
      route: 'cron/recover-stuck-publishing',
      recovered,
      failed,
      skipped,
      errors,
      durationMs,
    }, 'Recovery cron done')

    return NextResponse.json({
      success: errors === 0,
      data: {
        recovered,
        failed,
        skipped,
        errors,
        durationMs,
      },
    }, { status: errors ? 500 : 200 })
  } catch {
    logger.error({ route: 'cron/recover-stuck-publishing' }, 'Recovery cron failed')
    return NextResponse.json({ success: false, error: 'Échec de la récupération.' }, { status: 500 })
  }
}
