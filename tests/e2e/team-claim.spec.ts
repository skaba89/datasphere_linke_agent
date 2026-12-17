import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { db } from '../../src/lib/db'
import { acceptInvitation, InvitationUnavailable } from '../../src/lib/teams'

test('only the intended user can redeem an invitation, exactly once under contention', async () => {
  // Never run this write test against a remote or production database.
  expect(process.env.DATABASE_URL).toMatch(/^postgresql:\/\/[^/]+@(localhost|127\.0\.0\.1):5432\/datasphere_test(\?schema=public)?$/)
  const createUser = () => db.user.create({ data: { email: randomUUID() + '@example.test' } })
  const [owner, target, stranger] = await Promise.all([createUser(), createUser(), createUser()])
  const team = await db.team.create({ data: { name: randomUUID(), ownerId: owner.id } })
  const invite = await db.teamInvitation.create({ data: {
    teamId: team.id, email: target.email, invitedUserId: target.id, invitedById: owner.id,
    token: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
  } })
  await expect(acceptInvitation(invite.token, stranger.id)).rejects.toBeInstanceOf(InvitationUnavailable)
  const attempts = await Promise.allSettled([
    acceptInvitation(invite.token, target.id), acceptInvitation(invite.token, target.id),
  ])
  expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1)
  const rejected = attempts.find(a => a.status === 'rejected')
  expect(rejected?.status === 'rejected' && rejected.reason).toBeInstanceOf(InvitationUnavailable)
  expect(await db.teamMember.findMany({
    where: { teamId: team.id }, select: { userId: true, role: true },
  })).toEqual([{ userId: target.id, role: 'member' }])
  expect((await db.teamInvitation.findUniqueOrThrow({ where: { id: invite.id } })).status).toBe('accepted')
})
