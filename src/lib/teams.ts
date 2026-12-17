import { db } from '@/lib/db'
import { randomBytes } from 'crypto'

// ============================================================
// Teams Service - Multi-utilisateurs (Plan Business)
//
// - createTeamForBusinessUser : auto-créée quand user upgrad à Business
// - inviteMember : envoie une invitation par email (token signé)
// - acceptInvitation : lie l'utilisateur à la team
// - getTeamWithMembers : liste l'équipe + membres + invitations pending
// - removeMember : retire un membre
// - transferOwnership : transfère la propriété
// ============================================================

export const INVITATION_EXPIRY_DAYS = 7
export const MAX_TEAM_MEMBERS = 5 // Plan Business : 5 sièges

export interface TeamWithMembers {
  id: string
  name: string
  ownerId: string
  plan: string
  createdAt: Date
  members: Array<{
    id: string
    userId: string
    role: string
    joinedAt: Date
    user: { id: string; email: string; name: string | null }
  }>
  pendingInvitations: Array<{
    id: string
    email: string
    role: string
    status: string
    expiresAt: Date
    createdAt: Date
  }>
}

// ============================================================
// Créer une team auto quand un user passe en Business
// ============================================================
export async function createTeamForBusinessUser(userId: string, userName?: string): Promise<string> {
  // Vérifier qu'une team n'existe pas déjà pour cet user
  const existing = await db.team.findFirst({ where: { ownerId: userId } })
  if (existing) return existing.id

  const team = await db.team.create({
    data: {
      name: userName ? `Équipe de ${userName}` : 'Mon équipe',
      ownerId: userId,
      plan: 'business',
    },
  })

  // Owner est automatiquement member avec role=owner
  await db.teamMember.create({
    data: {
      teamId: team.id,
      userId,
      role: 'owner',
    },
  })

  return team.id
}

// ============================================================
// Inviter un membre par email
// ============================================================
export async function inviteMember(
  teamId: string,
  invitedById: string,
  email: string,
  role: 'admin' | 'member' = 'member'
): Promise<{ invitationId: string; token: string; isNewUser: boolean }> {
  // Validate at the service boundary as well as the HTTP route: TypeScript
  // unions do not protect values originating in JSON requests at runtime.
  if (role !== 'admin' && role !== 'member') {
    throw new Error('Rôle d’invitation invalide')
  }

  // Vérifier la limite de sièges
  const team = await db.team.findUnique({
    where: { id: teamId },
    include: {
      members: true,
      invitations: { where: { status: 'pending', expiresAt: { gt: new Date() } } },
    },
  })

  if (!team) throw new Error('Équipe introuvable')
  const requester = team.members.find(member => member.userId === invitedById)
  if (!requester || !(requester.role === 'admin' ||
    (requester.role === 'owner' && team.ownerId === invitedById))) {
    throw new Error('Permission refusée.')
  }
  const totalSeats = team.members.length + team.invitations.length
  if (totalSeats >= MAX_TEAM_MEMBERS) {
    throw new Error(`Limite de ${MAX_TEAM_MEMBERS} sièges atteinte. Retirez un membre avant d'inviter.`)
  }

  // Vérifier qu'il n'y a pas déjà une invitation pending
  const normalizedEmail = email.toLowerCase().trim()
  const existingPending = await db.teamInvitation.findFirst({
    where: { teamId, email: normalizedEmail, status: 'pending', expiresAt: { gt: new Date() } },
  })
  if (existingPending) {
    throw new Error('Une invitation est déjà en attente pour cet email.')
  }

  // Si user existe déjà et est déjà member → erreur
  const existingUser = await db.user.findUnique({ where: { email: normalizedEmail } })
  if (existingUser) {
    const alreadyMember = await db.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId: existingUser.id } },
    })
    if (alreadyMember) {
      throw new Error('Cet utilisateur est déjà membre de l\'équipe.')
    }
  }

  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date()
  expiresAt.setDate(expiresAt.getDate() + INVITATION_EXPIRY_DAYS)

  const invitation = await db.teamInvitation.create({
    data: {
      teamId,
      email: normalizedEmail,
      token,
      role,
      invitedById,
      invitedUserId: existingUser?.id || null,
      expiresAt,
    },
  })

  return {
    invitationId: invitation.id,
    token,
    isNewUser: !existingUser,
  }
}

// ============================================================
// Accepter une invitation
// ============================================================
export class InvitationUnavailable extends Error {
  constructor() {
    super('Invitation indisponible pour ce compte.')
  }
}

export async function acceptInvitation(
  token: string,
  userId: string
): Promise<{ teamId: string; teamName: string }> {
  const invitation = await db.teamInvitation.findUnique({
    where: { token },
    include: { team: true },
  })

  if (!invitation || invitation.status !== 'pending' ||
    (invitation.role !== 'member' && invitation.role !== 'admin') ||
    (invitation.invitedUserId !== null && invitation.invitedUserId !== userId)) {
    throw new InvitationUnavailable()
  }

  await db.$transaction(async tx => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } })
    if (!user || user.email !== invitation.email) throw new InvitationUnavailable()

    // A concurrent revocation or redemption must win before any membership is granted.
    // A failed membership insert rolls the claim back in the same transaction.
    const now = new Date()
    const claim = await tx.teamInvitation.updateMany({
      where: {
        id: invitation.id, token, teamId: invitation.teamId, status: 'pending',
        role: invitation.role, email: user.email, invitedUserId: invitation.invitedUserId,
        expiresAt: { gt: now },
      },
      data: { status: 'accepted', acceptedAt: now, invitedUserId: userId },
    })
    if (claim.count !== 1) throw new InvitationUnavailable()
    await tx.teamMember.create({
      data: {
        teamId: invitation.teamId,
        userId,
        role: invitation.role,
      },
    })
  })

  return { teamId: invitation.teamId, teamName: invitation.team.name }
}

// ============================================================
// Récupérer la team d'un user (avec members + invitations pending)
// ============================================================
export async function getTeamWithMembers(userId: string): Promise<TeamWithMembers | null> {
  // Trouver la team où l'user est member
  const membership = await db.teamMember.findFirst({
    where: { userId },
    include: { team: { include: { members: { include: { user: true } }, invitations: true } } },
  })

  if (!membership) return null

  const team = membership.team
  return {
    id: team.id,
    name: team.name,
    ownerId: team.ownerId,
    plan: team.plan,
    createdAt: team.createdAt,
    members: team.members.map((m) => ({
      id: m.id,
      userId: m.userId,
      role: m.role,
      joinedAt: m.joinedAt,
      user: {
        id: m.user.id,
        email: m.user.email,
        name: m.user.name,
      },
    })),
    pendingInvitations: team.invitations
      .filter((i) => i.status === 'pending')
      .map((i) => ({
        id: i.id,
        email: i.email,
        role: i.role,
        status: i.status,
        expiresAt: i.expiresAt,
        createdAt: i.createdAt,
      })),
  }
}

// ============================================================
// Retirer un membre
// ============================================================
export async function removeMember(
  teamId: string,
  requesterId: string,
  memberUserId: string
): Promise<void> {
  // Vérifier que le requester est owner ou admin
  const requesterMembership = await db.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId: requesterId } },
  })
  if (!requesterMembership || !['owner', 'admin'].includes(requesterMembership.role)) {
    throw new Error('Vous n\'avez pas la permission de retirer des membres.')
  }

  // Impossible de retirer l'owner
  const team = await db.team.findUnique({ where: { id: teamId } })
  if (team?.ownerId === memberUserId) {
    throw new Error('Vous ne pouvez pas retirer le propriétaire de l\'équipe.')
  }

  await db.teamMember.delete({
    where: { teamId_userId: { teamId, userId: memberUserId } },
  })
}

// ============================================================
// Annuler une invitation (si pending)
// ============================================================
export async function revokeInvitation(
  teamId: string,
  requesterId: string,
  invitationId: string
): Promise<void> {
  const requesterMembership = await db.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId: requesterId } },
  })
  if (!requesterMembership || !['owner', 'admin'].includes(requesterMembership.role)) {
    throw new Error('Permission refusée.')
  }

  // Scope the write to the requester's team and pending invitations only.
  // updateMany is an atomic conditional update: knowing another team's ID
  // cannot revoke its invitation, even if the invitation changes meanwhile.
  const result = await db.teamInvitation.updateMany({
    where: { id: invitationId, teamId, status: 'pending' },
    data: { status: 'revoked' },
  })
  if (result.count !== 1) {
    throw new Error('Invitation introuvable ou non révocable.')
  }
}

// ============================================================
// L'user a-t-il une team ?
// ============================================================
export async function getUserTeam(userId: string) {
  const membership = await db.teamMember.findFirst({
    where: { userId },
    include: { team: true },
  })
  return membership?.team || null
}

// ============================================================
// CLIENT ASSIGNMENTS — permissions granulaires par client
// ============================================================
// Niveaux de permission :
//   view   — voir les posts/CRM du client (read-only)
//   edit   — créer/modifier posts + CRM, mais pas publier
//   manage — tout, y compris publication et suppression
// Les owners/admins de la team ont automatiquement "manage" sur tous les clients.

export type ClientPermission = 'view' | 'edit' | 'manage'

export interface ClientAssignmentWithDetails {
  id: string
  clientId: string
  clientName: string
  teamMemberId: string
  memberEmail: string
  memberName: string | null
  permission: ClientPermission
  assignedAt: Date
}

// Récupérer toutes les assignments d'une team (via les clients du owner)
export async function listClientAssignments(ownerUserId: string): Promise<ClientAssignmentWithDetails[]> {
  const assignments = await db.clientAssignment.findMany({
    where: {
      client: { userId: ownerUserId },
      teamMember: { team: { ownerId: ownerUserId } },
    },
    include: {
      client: { select: { id: true, name: true } },
      teamMember: { include: { user: { select: { id: true, email: true, name: true } } } },
    },
    orderBy: { createdAt: 'desc' },
  })
  return assignments.map(a => ({
    id: a.id,
    clientId: a.clientId,
    clientName: a.client.name,
    teamMemberId: a.teamMemberId,
    memberEmail: a.teamMember.user.email,
    memberName: a.teamMember.user.name,
    permission: a.permission as ClientPermission,
    assignedAt: a.createdAt,
  }))
}

// Assigner un client à un membre de la team
export async function assignClientToMember(params: {
  ownerUserId: string
  clientId: string
  teamMemberId: string
  permission: ClientPermission
}): Promise<{ id: string; isNew: boolean }> {
  const { ownerUserId, clientId, teamMemberId, permission } = params

  // Verify the client belongs to the owner
  const client = await db.client.findFirst({ where: { id: clientId, userId: ownerUserId } })
  if (!client) throw new Error('Client introuvable ou non autorisé')

  // Verify the team member belongs to a team owned by the owner
  const member = await db.teamMember.findFirst({
    where: { id: teamMemberId },
    include: { team: true },
  })
  if (!member || member.team.ownerId !== ownerUserId) {
    throw new Error('Membre introuvable ou non autorisé')
  }

  // Upsert assignment
  const existing = await db.clientAssignment.findUnique({
    where: { clientId_teamMemberId: { clientId, teamMemberId } },
  })
  if (existing) {
    const updated = await db.clientAssignment.update({
      where: { id: existing.id },
      data: { permission, assignedById: ownerUserId },
    })
    return { id: updated.id, isNew: false }
  }
  const created = await db.clientAssignment.create({
    data: { clientId, teamMemberId, permission, assignedById: ownerUserId },
  })
  return { id: created.id, isNew: true }
}

// Retirer une assignation
export async function removeClientAssignment(ownerUserId: string, assignmentId: string): Promise<void> {
  const assignment = await db.clientAssignment.findUnique({
    where: { id: assignmentId },
    include: { client: { select: { userId: true } } },
  })
  if (!assignment) throw new Error('Assignation introuvable')
  if (assignment.client.userId !== ownerUserId) throw new Error('Non autorisé')
  await db.clientAssignment.delete({ where: { id: assignmentId } })
}

// Vérifier la permission d'un user sur un client donné
// Retourne la permission effectivement applicable (ou null si aucun accès)
export async function getUserClientPermission(
  userId: string,
  clientId: string
): Promise<ClientPermission | null> {
  const client = await db.client.findUnique({
    where: { id: clientId },
    select: { userId: true },
  })
  if (!client) return null

  // Owner du client → manage
  if (client.userId === userId) return 'manage'

  const memberships = await db.teamMember.findMany({
    where: { userId, team: { ownerId: client.userId } },
    select: {
      role: true,
      clientAssignments: { where: { clientId }, select: { permission: true } },
    },
  })
  if (memberships.some(m => m.role === 'admin')) return 'manage'
  const grants = memberships.filter(m => m.role === 'member')
    .flatMap(m => m.clientAssignments.map(a => a.permission))
  return permissions.find(permission => grants.includes(permission)) ?? null
}

const permissions: ClientPermission[] = ['manage', 'edit', 'view']
const clientFields = { id: true, name: true, color: true, active: true } as const

interface AccessibleClient {
  id: string
  name: string
  color: string
  active: boolean
  permission: ClientPermission
  assignedViaTeamMemberId?: string
}

export async function listAccessibleClients(userId: string): Promise<AccessibleClient[]> {
  const memberships = await db.teamMember.findMany({
    where: { userId },
    select: { id: true, role: true, team: { select: { ownerId: true } } },
  })
  // Owner privileges derive from Client.userId, never from a stale team role.
  const admins = memberships.filter(m => m.role === 'admin')
  const managed = await db.client.findMany({
    where: { userId: { in: [userId, ...admins.map(m => m.team.ownerId)] } },
    select: clientFields,
  })
  const result = new Map<string, AccessibleClient>()
  for (const client of managed) result.set(client.id, { ...client, permission: 'manage' })

  // Match each membership with its own team's owner. Independent IN filters
  // would also accept corrupted links between two different teams.
  const scopes = memberships.filter(m => m.role === 'member').map(m => ({
    teamMemberId: m.id, client: { userId: m.team.ownerId },
  }))
  if (scopes.length) {
    const assignments = await db.clientAssignment.findMany({
      where: { OR: scopes },
      select: { teamMemberId: true, permission: true, client: { select: clientFields } },
      orderBy: { id: 'asc' },
    })
    for (const assignment of assignments) {
      const permission = permissions.find(value => value === assignment.permission)
      if (!permission) continue
      const previous = result.get(assignment.client.id)
      if (!previous || permissions.indexOf(permission) < permissions.indexOf(previous.permission)) {
        result.set(assignment.client.id, {
          ...assignment.client, permission, assignedViaTeamMemberId: assignment.teamMemberId,
        })
      }
    }
  }
  return [...result.values()]
}
