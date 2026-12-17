import { NextResponse } from 'next/server'
import { createLinkedInState, verifyLinkedInState } from '@/lib/linkedin-oauth-state'
import { encryptLinkedInToken } from '@/lib/linkedin-token-crypto'
import { db } from '@/lib/db'
import { getCurrentUserId } from '@/lib/auth'
import { checkPlanLimit } from '@/lib/plans'
import { getAppUrl } from '@/lib/app-url'

// ============================================================
// GET /api/linkedin/auth
// Retourne l'URL d'autorisation LinkedIn OAuth 2.0
// ============================================================

const LINKEDIN_AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization'
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken'

// ✅ Scopes actuels LinkedIn (OpenID Connect + partage)
// r_liteprofile et r_emailaddress sont DEPRÉCIÉS depuis 2024
const SCOPES = ['openid', 'profile', 'email', 'w_member_social'].join(' ')

function getLinkedInRedirectUri(): string | null {
  // 1. LINKEDIN_REDIRECT_URI explicite (priorité)
  if (process.env.LINKEDIN_REDIRECT_URI && process.env.LINKEDIN_REDIRECT_URI.startsWith('http')) {
    return process.env.LINKEDIN_REDIRECT_URI
  }
  // 2. RENDER_EXTERNAL_URL (auto par Render, TOUJOURS fiable)
  if (process.env.RENDER_EXTERNAL_URL && process.env.RENDER_EXTERNAL_URL.startsWith('http')) {
    return `${process.env.RENDER_EXTERNAL_URL}/api/linkedin/callback`
  }
  // 3. NEXT_PUBLIC_APP_URL (si valide HTTP)
  if (process.env.NEXT_PUBLIC_APP_URL && (process.env.NEXT_PUBLIC_APP_URL.startsWith('http://') || process.env.NEXT_PUBLIC_APP_URL.startsWith('https://'))) {
    return `${process.env.NEXT_PUBLIC_APP_URL}/api/linkedin/callback`
  }
  return null
}

export async function GET() {
  try {
    const userId = await getCurrentUserId()
    if (!userId) return NextResponse.json({ success: false, error: 'Non authentifié' }, { status: 401 })

    const clientId = process.env.LINKEDIN_CLIENT_ID
    const clientSecret = process.env.LINKEDIN_CLIENT_SECRET
    const redirectUri = getLinkedInRedirectUri()

    if (!clientId || !clientSecret) {
      return NextResponse.json({
        success: false,
        error: 'LinkedIn non configuré. Ajoutez LINKEDIN_CLIENT_ID et LINKEDIN_CLIENT_SECRET dans Render.',
      }, { status: 500 })
    }

    if (!redirectUri) {
      return NextResponse.json({
        success: false,
        error: 'URL de l\'application non détectée. Définissez NEXT_PUBLIC_APP_URL ou LINKEDIN_REDIRECT_URI.',
      }, { status: 500 })
    }

    const limitCheck = await checkPlanLimit(userId, 'linkedinAccounts')
    if (!limitCheck.allowed) {
      return NextResponse.json({
        success: false,
        error: `Limite de comptes LinkedIn atteinte (${limitCheck.limit}).`,
        upgrade: true,
      }, { status: 402 })
    }

    const state = createLinkedInState(userId)

    const authUrl = new URL(LINKEDIN_AUTH_URL)
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', clientId)
    authUrl.searchParams.set('redirect_uri', redirectUri)
    authUrl.searchParams.set('state', state)
    authUrl.searchParams.set('scope', SCOPES)

    return NextResponse.json({ success: true, data: { authUrl: authUrl.toString() } })
  } catch {
    return NextResponse.json({ success: false, error: 'Erreur serveur' }, { status: 500 })
  }
}

// ============================================================
// POST /api/linkedin/auth
// Échange le code contre un access token + récupère le profil
// ============================================================
export async function POST(request: Request) {
  try {
    const userId = await getCurrentUserId()
    if (!userId) return NextResponse.json({ success: false, error: 'Non authentifié' }, { status: 401 })

    const { code, state } = await request.json()
    if (!code || !state) return NextResponse.json({ success: false, error: 'Code et state requis' }, { status: 400 })
    if (!(await verifyLinkedInState(state, userId))) return NextResponse.json({ success: false, error: 'State OAuth invalide ou expiré' }, { status: 400 })

    const clientId = process.env.LINKEDIN_CLIENT_ID!
    const clientSecret = process.env.LINKEDIN_CLIENT_SECRET!
    const redirectUri = getLinkedInRedirectUri()
    if (!redirectUri) return NextResponse.json({ success: false, error: 'Redirect URI non configuré' }, { status: 500 })

    // 1. Échange code → access token
    const tokenRes = await fetch(LINKEDIN_TOKEN_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
      }),
    })

    if (!tokenRes.ok) {
      console.error('[LinkedIn token exchange failed]', tokenRes.status)
      return NextResponse.json({ success: false, error: `Échange du code échoué (${tokenRes.status})` }, { status: 502 })
    }

    const tokenData = await tokenRes.json()
    const accessToken = tokenData.access_token
    const expiresIn = tokenData.expires_in
    if (typeof accessToken !== 'string' || !accessToken.trim() || !Number.isSafeInteger(expiresIn) || expiresIn <= 0) {
      throw new Error('INVALID_TOKEN_RESPONSE')
    }
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000)
    if (!Number.isFinite(tokenExpiresAt.getTime())) throw new Error('INVALID_TOKEN_EXPIRY')
    const scopes = tokenData.scope === undefined ? SCOPES : tokenData.scope
    if (typeof scopes !== 'string' || !scopes.split(/[\s,]+/).includes('w_member_social')) {
      throw new Error('MISSING_MEMBER_SCOPE')
    }

    // 2. Récupérer le profil via OpenID Connect /v2/userinfo
    // (remplace /v2/me qui est déprécié avec les nouveaux scopes)
    const profileRes = await fetch('https://api.linkedin.com/v2/userinfo', {
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
      headers: { Authorization: `Bearer ${accessToken}` },
    })

    if (!profileRes.ok) {
      console.error('[LinkedIn profile fetch failed]', profileRes.status)
      return NextResponse.json({ success: false, error: `Profil LinkedIn inaccessible (${profileRes.status})` }, { status: 502 })
    }

    const profile = await profileRes.json()
    // OpenID Connect returns: sub, name, given_name, family_name, email, picture, locale
    if (typeof profile.sub !== 'string' || !/^[A-Za-z0-9_-]+$/.test(profile.sub)) throw new Error('INVALID_SUBJECT')
    const organizationId = `urn:li:person:${profile.sub}`
    const displayName = profile.name || [profile.given_name, profile.family_name].filter(Boolean).join(' ') || 'Utilisateur LinkedIn'
    const email = profile.email || null
    const pictureUrl = profile.picture || null

    // 3. Upsert (anti-bug P2002)
    const account = await db.linkedInAccount.upsert({
      where: { userId_organizationId: { userId, organizationId } },
      update: {
        displayName, email, pictureUrl,
        accessToken: encryptLinkedInToken(accessToken),
        tokenExpiresAt, scopes, refreshToken: null,
        status: 'active', lastSyncAt: new Date(),
      },
      create: {
        userId, organizationId, displayName, email, pictureUrl,
        accessToken: encryptLinkedInToken(accessToken),
        tokenExpiresAt, scopes, refreshToken: null,
        status: 'active', lastSyncAt: new Date(),
      },
    })

    const { accessToken: _a, refreshToken: _r, ...safe } = account as any
    return NextResponse.json({ success: true, data: safe }, { status: 201 })
  } catch {
    return NextResponse.json({ success: false, error: 'Erreur serveur' }, { status: 500 })
  }
}
