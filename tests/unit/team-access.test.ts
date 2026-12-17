import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  invitation: vi.fn(), user: vi.fn(), claim: vi.fn(), create: vi.fn(),
  memberships: vi.fn(), clients: vi.fn(), client: vi.fn(), assignments: vi.fn(),
}))
vi.mock('@/lib/db', () => {
  const tx = {
    user: { findUnique: mocks.user },
    teamInvitation: { updateMany: mocks.claim },
    teamMember: { create: mocks.create },
  }
  return { db: {
    $transaction: (fn: (value: typeof tx) => Promise<void>) => fn(tx),
    teamInvitation: { findUnique: mocks.invitation },
    client: { findMany: mocks.clients, findUnique: mocks.client },
    teamMember: { findMany: mocks.memberships },
    clientAssignment: { findMany: mocks.assignments },
  } }
})

import { acceptInvitation, getUserClientPermission, InvitationUnavailable,
  listAccessibleClients, listClientAssignments } from '@/lib/teams'

const invitation = {
  id: 'invite', teamId: 'a', team: { name: 'A' }, invitedUserId: 'alice',
  role: 'member', status: 'pending', email: 'alice@example.test',
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.invitation.mockResolvedValue(invitation)
  mocks.user.mockResolvedValue({ email: invitation.email })
  mocks.claim.mockResolvedValue({ count: 1 })
})

describe('redeeming team invitations', () => {
  it.each([{ status: 'revoked' }, { role: 'owner' }, { invitedUserId: 'bob' }])(
    'rejects invalid claim %o without writing', async invalid => {
      mocks.invitation.mockResolvedValue({ ...invitation, ...invalid })
      await expect(acceptInvitation('token', 'alice')).rejects.toThrow(InvitationUnavailable)
      expect(mocks.claim).not.toHaveBeenCalled()
      expect(mocks.create).not.toHaveBeenCalled()
    },
  )

  it('does not grant access after a lost race with expiry, revocation or replay', async () => {
    mocks.claim.mockResolvedValue({ count: 0 })
    await expect(acceptInvitation('token', 'alice')).rejects.toThrow(InvitationUnavailable)
    expect(mocks.claim).toHaveBeenCalledWith({
      where: {
        id: 'invite', token: 'token', teamId: 'a', status: 'pending', role: 'member',
        email: invitation.email, invitedUserId: 'alice', expiresAt: { gt: expect.any(Date) },
      },
      data: { status: 'accepted', acceptedAt: expect.any(Date), invitedUserId: 'alice' },
    })
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('grants the invited role after a successful claim for a new account', async () => {
    mocks.invitation.mockResolvedValue({ ...invitation, invitedUserId: null })
    await expect(acceptInvitation('token', 'alice')).resolves.toEqual({ teamId: 'a', teamName: 'A' })
    expect(mocks.create).toHaveBeenCalledWith({ data: { teamId: 'a', userId: 'alice', role: 'member' } })
  })
})

describe('client permission filters', () => {
  it('scopes permissions to the client owner and ignores unknown grants', async () => {
    mocks.client.mockResolvedValue({ userId: 'owner-a' })
    mocks.memberships.mockResolvedValue([{ role: 'member', clientAssignments: [{ permission: 'root' }] }])
    await expect(getUserClientPermission('alice', 'client-a')).resolves.toBeNull()
    expect(mocks.memberships.mock.calls[0][0].where).toEqual({ userId: 'alice', team: { ownerId: 'owner-a' } })
  })

  it('pairs each membership with the correct owner and rejects unknown privileges', async () => {
    mocks.memberships.mockResolvedValue([
      { id: 'a', role: 'member', team: { ownerId: 'owner-a' } },
      { id: 'b', role: 'member', team: { ownerId: 'owner-b' } },
      { id: 'c', role: 'admin', team: { ownerId: 'owner-c' } },
      { id: 'd', role: 'owner', team: { ownerId: 'owner-d' } },
    ])
    mocks.clients.mockResolvedValue([{ id: 'managed' }])
    mocks.assignments.mockResolvedValue([
      { teamMemberId: 'a', permission: 'edit', client: { id: 'client-a' } },
      { teamMemberId: 'b', permission: 'root', client: { id: 'client-b' } },
    ])
    await expect(listAccessibleClients('alice')).resolves.toEqual([
      { id: 'managed', permission: 'manage' },
      { id: 'client-a', permission: 'edit', assignedViaTeamMemberId: 'a' },
    ])
    expect(mocks.clients.mock.calls[0][0].where).toEqual({ userId: { in: ['alice', 'owner-c'] } })
    expect(mocks.assignments.mock.calls[0][0].where).toEqual({ OR: [
      { teamMemberId: 'a', client: { userId: 'owner-a' } },
      { teamMemberId: 'b', client: { userId: 'owner-b' } },
    ] })
  })

  it('scopes both sides of the assignment before returning a member email', async () => {
    mocks.assignments.mockResolvedValue([])
    await listClientAssignments('owner-a')
    expect(mocks.assignments.mock.calls[0][0].where).toEqual({
      client: { userId: 'owner-a' }, teamMember: { team: { ownerId: 'owner-a' } },
    })
  })
})
