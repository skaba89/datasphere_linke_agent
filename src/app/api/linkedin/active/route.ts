import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUserId } from '@/lib/auth'

// ============================================================
// PUT /api/linkedin/active
// Body: { accountId: string }
// ============================================================
export async function PUT(request: Request) {
  try {
    const userId = await getCurrentUserId()
    if (!userId) {
      return NextResponse.json(
        { success: false, error: 'Non authentifié' },
        { status: 401 }
      )
    }

    const { accountId } = await request.json()
    if (typeof accountId !== 'string' || !accountId.trim()) {
      return NextResponse.json(
        { success: false, error: 'accountId requis' },
        { status: 400 }
      )
    }

    const selected = await db.$transaction(async tx => {
      const changed = await tx.linkedInAccount.updateMany({
        where: {
          id: accountId, userId, status: { in: ['active', 'disabled'] },
          accessToken: { startsWith: 'enc1.' }, tokenExpiresAt: { gt: new Date() },
        },
        data: { status: 'active' },
      })
      if (changed.count !== 1) return false
      await tx.linkedInAccount.updateMany({
        where: { userId, status: 'active', NOT: { id: accountId } },
        data: { status: 'disabled' },
      })
      return true
    }, { isolationLevel: 'Serializable' })
    if (!selected) {
      return NextResponse.json({ success: false, error: 'Compte indisponible. Reconnectez-vous.' }, { status: 404 })
    }

    return NextResponse.json({
      success: true,
      data: { activeAccountId: accountId },
    })
  } catch {
    return NextResponse.json(
      { success: false, error: 'Erreur serveur' },
      { status: 500 }
    )
  }
}
