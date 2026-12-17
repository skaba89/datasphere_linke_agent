import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { decryptLinkedInToken } from '@/lib/linkedin-token-crypto'
import { createHash } from 'node:crypto'

// A confirmed 429 may be retried. Never replay an ambiguous POST automatically.
interface PublishParams {
  encryptedAccessToken: string
  explicitAccountId?: string
  organizationId: string
  proposalId?: string
  content: string
  userId: string
}

interface PublishResult {
  success: boolean
  linkedinPostId?: string
  error?: string
  code?: string
  attempts?: number
}

const MAX_RETRIES = 3
const BASE_DELAY_MS = 2000
const TIMEOUT_MS = 30000
const DB_WRITE_RETRIES = 3
const DB_WRITE_DELAY_MS = 500

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function jitter(baseMs: number): number {
  return baseMs + Math.floor(Math.random() * 1000)
}

// Generate an idempotency key for LinkedIn API deduplication
// Uses the proposalId if available, otherwise a hash of content+userId+timestamp
function getIdempotencyKey(proposalId: string | undefined, content: string, userId: string): string {
  if (proposalId) return `ds-${proposalId}`
  // For content-only publishes, derive a stable key
  // (not perfectly idempotent across retries, but better than nothing)
  const hash = createHash('sha256')
    .update(`${userId}:${content.slice(0, 200)}:${Date.now()}`)
    .digest('hex')
    .slice(0, 36)
  return `ds-${hash}`
}

// ============================================================
// Retry a DB write with backoff (anti-duplicate after LinkedIn success)
// ============================================================
async function retryDbWrite(
  proposalId: string,
  data: any,
  operation: string
): Promise<boolean> {
  for (let i = 0; i < DB_WRITE_RETRIES; i++) {
    try {
      await db.postProposal.update({
        where: { id: proposalId },
        data,
      })
      return true
    } catch {
      logger.error({
        proposalId, operation, attempt: i + 1,
      }, 'DB write failed after LinkedIn success, retrying...')
      if (i < DB_WRITE_RETRIES - 1) {
        await sleep(DB_WRITE_DELAY_MS * (i + 1))
      }
    }
  }
  logger.error({
    proposalId, operation,
  }, 'DB write failed after all retries — proposal may be stuck in publishing')
  return false
}

// ============================================================
// Create a notification for the user (publish failure)
// ============================================================
async function notifyPublishFailure(
  userId: string,
  proposalId: string | undefined,
  error: string,
  code: string
): Promise<void> {
  try {
    await db.notification.create({
      data: {
        userId,
        type: 'linkedin',
        title: 'Échec de publication LinkedIn',
        message: code === 'TOKEN_INVALID'
          ? 'Votre token LinkedIn est invalide. Reconnectez votre compte.'
          : `Publication échouée: ${error.slice(0, 150)}`,
        link: proposalId ? `/?tab=proposals` : '/?tab=proposals',
      },
    })
  } catch (err) {
    // Notification failure should not break the publish flow
    logger.error({ err: (err as Error).message }, 'Failed to create publish failure notification')
  }
}

export async function publishPostToLinkedIn(params: PublishParams): Promise<PublishResult> {
  const { proposalId, content, userId } = params

  // Both the scheduler and the HTTP endpoint must prove the same active identity.
  const accounts = await db.linkedInAccount.findMany({
    where: { userId, status: 'active', ...(params.explicitAccountId ? { id: params.explicitAccountId } : {}) },
    take: 2,
    select: { id: true, organizationId: true, accessToken: true, tokenExpiresAt: true, scopes: true },
  })
  const account = accounts[0]
  if (accounts.length !== 1 || !account || account.organizationId !== params.organizationId ||
      !/^urn:li:person:[A-Za-z0-9_-]+$/.test(account.organizationId) ||
      !account.scopes?.split(/[\s,]+/).includes('w_member_social') ||
      !account.tokenExpiresAt || account.tokenExpiresAt.getTime() <= Date.now() ||
      !account.accessToken || account.accessToken !== params.encryptedAccessToken) {
    return { success: false, code: 'ACCOUNT_DENIED', error: 'Sélectionnez un compte personnel autorisé et actif.' }
  }

  let accessToken: string
  try {
    accessToken = decryptLinkedInToken(account.accessToken)
  } catch {
    return { success: false, code: 'TOKEN_DECRYPT_FAILED', error: 'Reconnectez votre compte LinkedIn.' }
  }

  // Validations
  if (!content || !content.trim()) {
    return { success: false, error: 'Contenu vide', code: 'EMPTY_CONTENT' }
  }
  if (content.length > 3000) {
    return { success: false, error: 'Contenu trop long (3000 caractères max)', code: 'CONTENT_TOO_LONG' }
  }

  // ⭐ IDEMPOTENCE: vérifier si déjà publié
  if (proposalId) {
    const existing = await db.postProposal.findUnique({
      where: { id: proposalId, userId },
      select: {
        status: true, linkedinPostId: true, content: true, hashtags: true, updatedAt: true,
        clientId: true, client: { select: { userId: true, active: true, linkedinAccountId: true } },
      },
    })

    if (!existing) {
      return { success: false, error: 'Proposition introuvable', code: 'NOT_FOUND' }
    }

    // Si déjà publié → idempotence (ne pas republier)
    if (existing.status === 'published' && existing.linkedinPostId) {
      logger.info({ proposalId, linkedinPostId: existing.linkedinPostId }, 'Post already published (idempotent)')
      return {
        success: true,
        linkedinPostId: existing.linkedinPostId,
        code: 'ALREADY_PUBLISHED',
      }
    }

    if (existing.clientId && (!existing.client?.active || existing.client.userId !== userId ||
        existing.client.linkedinAccountId !== account.id)) {
      return { success: false, code: 'ACCOUNT_DENIED', error: 'Compte non autorisé pour ce client.' }
    }
    const expected = existing.content + (existing.hashtags ? '\n\n' + existing.hashtags : '')
    const conflict = { success: false, code: 'PUBLICATION_CONFLICT', error: 'Proposition modifiée ou indisponible.' }
    if (expected !== content) return conflict
    // Compare-and-set: concurrent approvals or edits cannot both claim this revision.
    const claimed = await db.postProposal.updateMany({
      where: {
        id: proposalId, userId, status: 'approved', updatedAt: existing.updatedAt,
        publishedAt: null, linkedinPostId: null,
        ...(existing.clientId ? { client: { is: { userId, active: true, linkedinAccountId: account.id } } } : {}),
      },
      data: { status: 'publishing', lastPublishAttemptAt: new Date(), errorMessage: null },
    })
    if (claimed.count !== 1) return conflict
  }

  // Correlation key only. No provider-side deduplication guarantee.
  // ⭐ Idempotency key for LinkedIn API (server-side deduplication)
  const idempotencyKey = getIdempotencyKey(proposalId, content, userId)

  // ⭐ RETRY avec backoff + jitter
  let lastError = ''
  let lastCode = ''
  let attempt = 0

  for (attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const linkedinRes = await fetch('https://api.linkedin.com/v2/ugcPosts', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Restli-Protocol-Version': '2.0.0',
          'X-Restli-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          author: params.organizationId,
          lifecycleState: 'PUBLISHED',
          specificContent: {
            'com.linkedin.ugc.ShareContent': {
              shareCommentary: { text: content },
              shareMediaCategory: 'NONE',
            },
          },
          visibility: {
            'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })


      // ✅ Succès
      if (linkedinRes.ok) {
        const linkedinData = await linkedinRes.json().catch(() => null)
        const linkedinPostId = linkedinData?.id || linkedinRes.headers.get('x-restli-id') || null

        // ⭐ Retry the DB write to prevent duplicate-on-DB-failure race
        if (proposalId) {
          const dbSuccess = await retryDbWrite(proposalId, {
            status: 'published',
            linkedinPostId,
            publishedAt: new Date(),
            errorMessage: null,
          }, 'publish-success')

          if (!dbSuccess) {
            // DB write failed, but LinkedIn accepted the post.
            // Log a critical warning — the post IS published on LinkedIn,
            // but the proposal is stuck in 'publishing' status.
            // The stuck-publishing recovery cron will handle it.
            logger.error({
              userId, proposalId, linkedinPostId,
            }, 'CRITICAL: LinkedIn publish succeeded but DB write failed. Post is live on LinkedIn but proposal status is stuck.')
          }
        }

        logger.info({
          userId, proposalId, linkedinPostId, attempt,
        }, 'LinkedIn publish success')

        return {
          success: true,
          linkedinPostId: linkedinPostId || undefined,
          attempts: attempt,
        }
      }


      if (linkedinRes.status === 403) {
        lastError = 'Autorisation LinkedIn insuffisante.'
        lastCode = 'ACCOUNT_DENIED'
        break
      }

      if (linkedinRes.status === 401) {
        // Token invalide → marquer le compte
        lastError = 'Token LinkedIn invalide. Reconnectez votre compte.'
        lastCode = 'TOKEN_INVALID'

        break
      }

      if (linkedinRes.status === 422) {
        // Contenu invalide → ne pas retry
        lastError = 'Contenu refusé par LinkedIn'
        lastCode = 'CONTENT_REJECTED'

        break
      }

      if (linkedinRes.status === 429) {
        // Rate limit → retry avec délai plus long
        lastError = 'Rate limit LinkedIn atteint'
        lastCode = 'RATE_LIMITED'

        if (attempt < MAX_RETRIES) {
          const delay = BASE_DELAY_MS * attempt * 3 + jitter(2000)
          logger.warn({ attempt, delayMs: delay }, 'Rate limited, retrying...')
          await sleep(delay)
          continue
        }
        break
      }

      lastError = 'Erreur LinkedIn API (' + linkedinRes.status + ')'
      lastCode = 'LINKEDIN_API_ERROR'
      break
    } catch {
      lastError = 'Résultat LinkedIn incertain. Vérifiez le compte avant toute nouvelle tentative.'
      lastCode = 'PUBLISH_UNCERTAIN'
      break
    }
  }

  // ⭐ DEAD-LETTER: tous les retries ont échoué
  logger.error({
    userId, proposalId, attempt, lastError, lastCode,
  }, 'LinkedIn publish failed after all retries')

  if (proposalId) {
    await retryDbWrite(proposalId, {
      status: 'failed',
      errorMessage: lastError,
    }, 'publish-dead-letter')

    // ⭐ Notify the user about the failure
    await notifyPublishFailure(userId, proposalId, lastError, lastCode)
  }

  return {
    success: false,
    error: lastError,
    code: lastCode,
    attempts: attempt,
  }
}
