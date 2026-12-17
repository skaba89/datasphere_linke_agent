import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUserId } from '@/lib/auth'

// ============================================================
// PUT /api/linkedin/[id]
// Seuls les champs de présentation sont modifiables depuis le navigateur.
// ============================================================
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getCurrentUserId()
    if (!userId) {
      return NextResponse.json(
        { success: false, error: 'Non authentifié' },
        { status: 401 }
      )
    }

    const { id } = await params
    const body = await request.json()

    // Vérifier l'appartenance
    const existing = await db.linkedInAccount.findFirst({
      where: { id, userId },
    })
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Compte introuvable' },
        { status: 404 }
      )
    }

    const fields = ['displayName', 'email', 'pictureUrl', 'headline']
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        !Object.keys(body).length || Object.keys(body).some(k =>
          !fields.includes(k) || (typeof body[k] !== 'string' && !(body[k] === null && k !== 'displayName'))
        )) {
      return NextResponse.json({ success: false, error: 'Champs de profil invalides' }, { status: 400 })
    }
    const account = await db.linkedInAccount.update({
      where: { id, userId },
      data: body,
    })

    const { accessToken: _a, refreshToken: _r, ...safe } = account as any
    return NextResponse.json({ success: true, data: safe })
  } catch {
    return NextResponse.json(
      { success: false, error: 'Erreur serveur' },
      { status: 500 }
    )
  }
}

// ============================================================
// DELETE /api/linkedin/[id]
// Désactive (soft delete) le compte - garde l'enregistrement
// pour pouvoir le réactiver via POST (upsert) ultérieurement
// ============================================================
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getCurrentUserId()
    if (!userId) {
      return NextResponse.json(
        { success: false, error: 'Non authentifié' },
        { status: 401 }
      )
    }

    const { id } = await params

    const existing = await db.linkedInAccount.findFirst({
      where: { id, userId },
    })
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Compte introuvable' },
        { status: 404 }
      )
    }

    // Soft delete : status=disabled + on garde l'enregistrement
    // pour permettre la réactivation via POST upsert
    await db.linkedInAccount.update({
      where: { id, userId },
      data: {
        status: 'disabled',
        accessToken: '', // Invalide le token côté DB
        refreshToken: null,
        lastSyncAt: new Date(),
      },
    })

    return NextResponse.json({ success: true })
  } catch {
    return NextResponse.json(
      { success: false, error: 'Erreur serveur' },
      { status: 500 }
    )
  }
}
