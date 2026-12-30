import { Prisma } from '@prisma/client'
import supertokensNode from 'supertokens-node'
import EmailPassword from 'supertokens-node/recipe/emailpassword'
import EmailVerification from 'supertokens-node/recipe/emailverification'
import Session from 'supertokens-node/recipe/session'
import prisma from 'prisma-local/clientInstance'
import { RESPONSE_MESSAGES } from 'constants/index'
import { clearDashboardCache } from 'redis/dashboardCache'
import { escapeLike, fetchUserEmails, fetchUserIdsByEmail } from 'services/adminTriggerService'
import {
  fetchUserProfileFromId,
  getUserTriggerCreditsUsage,
  isUserPro,
  refreshUsersTriggerCredits,
  TriggerCreditsUsage
} from 'services/userService'
import { AdminUserFilters, AdminUserSort, AdminUserUpdateInput } from 'utils/validators'
import { log } from 'utils/logger'

const MAX_BUTTONS_SHOWN = 100
const MAX_HISTORY_SHOWN = 50

export interface AdminUserListItem {
  id: string
  email?: string
  createdAt: Date
  isAdmin: boolean
  proUntil: Date | null
  suspendedAt: Date | null
  triggersDisabledAt: Date | null
  organizationName?: string
  buttonCount: number
  activeTriggerCount: number
  paymentCount: number
}

export interface AdminUserDetails extends AdminUserListItem {
  // undefined when the account has no sign-in record
  emailVerified?: boolean
  preferredTimezone: string
  organization: { name: string, memberCount: number, isCreator: boolean } | null
  credits: { email: TriggerCreditsUsage, post: TriggerCreditsUsage }
  walletCount: number
  addressCount: number
  lastTriggerRun: { createdAt: Date, isError: boolean, actionType: string } | null
  buttons: Array<{ id: string, name: string, createdAt: Date, addressCount: number, triggers: string[] }>
  history: Array<{ id: number, createdAt: Date, admin: string, description: string }>
}

async function buildWhere (filters: AdminUserFilters): Promise<Prisma.UserProfileWhereInput> {
  const conditions: Prisma.UserProfileWhereInput[] = []
  const now = new Date()

  if (filters.plan === 'pro') conditions.push({ proUntil: { gt: now } })
  else if (filters.plan === 'free') conditions.push({ OR: [{ proUntil: null }, { proUntil: { lte: now } }] })
  else if (filters.plan === 'expired') conditions.push({ proUntil: { lte: now } })

  if (filters.status === 'triggersBlocked') conditions.push({ triggersDisabledAt: { not: null } })
  else if (filters.status === 'suspended') conditions.push({ suspendedAt: { not: null } })
  else if (filters.status === 'admin') conditions.push({ isAdmin: true })

  if (filters.search !== '') {
    const contains = escapeLike(filters.search)
    conditions.push({
      OR: [
        { id: { in: [filters.search, ...await fetchUserIdsByEmail(filters.search)] } },
        { organization: { name: { contains } } },
        { addresses: { some: { address: { address: { contains } } } } }
      ]
    })
  }
  return { AND: conditions }
}

function buildOrderBy (sortBy: AdminUserSort['sortBy'], dir: Prisma.SortOrder): Prisma.UserProfileOrderByWithRelationInput {
  switch (sortBy) {
    case 'plan':
      return { proUntil: dir }
    case 'buttons':
      return { paybuttons: { _count: dir } }
    default:
      return { createdAt: dir }
  }
}

const sumBy = <T>(rows: T[], key: (row: T) => string, value: (row: T) => number): Map<string, number> => {
  const sums = new Map<string, number>()
  for (const row of rows) sums.set(key(row), (sums.get(key(row)) ?? 0) + value(row))
  return sums
}

/**
 * Payments received by each of these users. Read from the payment summaries,
 * as counting the transactions of every address would be too slow for a list:
 * the count of an address is behind while its summary is being rebuilt.
 */
async function fetchPaymentCounts (userIds: string[]): Promise<Map<string, number>> {
  const connections = await prisma.addressesOnUserProfiles.findMany({
    where: { userId: { in: userIds } },
    select: { userId: true, addressId: true }
  })
  if (connections.length === 0) return new Map()
  const summaries = await prisma.addressPaymentSummary.groupBy({
    by: ['addressId'],
    where: { addressId: { in: [...new Set(connections.map(c => c.addressId))] } },
    _sum: { paymentCount: true }
  })
  const byAddress = new Map(summaries.map(s => [s.addressId, s._sum.paymentCount ?? 0]))
  return sumBy(connections, c => c.userId, c => byAddress.get(c.addressId) ?? 0)
}

async function fetchActiveTriggerCounts (userIds: string[]): Promise<Map<string, number>> {
  const buttons = await prisma.paybutton.findMany({
    where: { providerUserId: { in: userIds } },
    select: {
      providerUserId: true,
      _count: { select: { triggers: { where: { deletedAt: null, disabledAt: null } } } }
    }
  })
  return sumBy(buttons, b => b.providerUserId, b => b._count.triggers)
}

const LIST_INCLUDE = Prisma.validator<Prisma.UserProfileInclude>()({
  organization: { select: { name: true } },
  _count: { select: { paybuttons: true } }
})

type ListedProfile = Prisma.UserProfileGetPayload<{ include: typeof LIST_INCLUDE }>

async function toListItems (profiles: ListedProfile[]): Promise<AdminUserListItem[]> {
  const ids = profiles.map(p => p.id)
  const [emails, payments, triggers] = await Promise.all([
    fetchUserEmails(ids),
    fetchPaymentCounts(ids),
    fetchActiveTriggerCounts(ids)
  ])
  return profiles.map(p => ({
    id: p.id,
    email: emails.get(p.id),
    createdAt: p.createdAt,
    isAdmin: p.isAdmin === true,
    proUntil: p.proUntil,
    suspendedAt: p.suspendedAt,
    triggersDisabledAt: p.triggersDisabledAt,
    organizationName: p.organization?.name,
    buttonCount: p._count.paybuttons,
    // The triggers of a blocked account don't run, whatever their own state
    activeTriggerCount: p.triggersDisabledAt === null ? triggers.get(p.id) ?? 0 : 0,
    paymentCount: payments.get(p.id) ?? 0
  }))
}

export async function fetchAdminUsers (
  filters: AdminUserFilters,
  page: number,
  pageSize: number,
  sort: AdminUserSort = { sortBy: 'registered', sortDesc: true }
): Promise<{ users: AdminUserListItem[], totalCount: number }> {
  const where = await buildWhere(filters)
  const dir = sort.sortDesc ? 'desc' : 'asc'
  const [profiles, totalCount] = await Promise.all([
    prisma.userProfile.findMany({
      where,
      include: LIST_INCLUDE,
      // The id keeps users with the same value from moving between pages
      orderBy: [buildOrderBy(sort.sortBy, dir), { id: dir }],
      skip: page * pageSize,
      take: pageSize
    }),
    prisma.userProfile.count({ where })
  ])
  return { users: await toListItems(profiles), totalCount }
}

async function fetchLastTriggerRun (userId: string): Promise<AdminUserDetails['lastTriggerRun']> {
  const triggers = await prisma.paybuttonTrigger.findMany({
    where: { paybutton: { providerUserId: userId } },
    select: { id: true }
  })
  if (triggers.length === 0) return null
  return await prisma.triggerLog.findFirst({
    where: { triggerId: { in: triggers.map(t => t.id) } },
    orderBy: { id: 'desc' },
    select: { createdAt: true, isError: true, actionType: true }
  })
}

async function fetchHistory (userId: string): Promise<AdminUserDetails['history']> {
  const entries = await prisma.adminActionLog.findMany({
    where: { targetUserId: userId },
    orderBy: { id: 'desc' },
    take: MAX_HISTORY_SHOWN
  })
  const emails = await fetchUserEmails(entries.map(e => e.adminId))
  return entries.map(e => ({
    id: e.id,
    createdAt: e.createdAt,
    admin: emails.get(e.adminId) ?? e.adminId,
    description: e.description
  }))
}

async function fetchEmailVerified (userId: string): Promise<boolean | undefined> {
  try {
    const stUser = await supertokensNode.getUser(userId)
    if (stUser === undefined) return undefined
    return await EmailVerification.isEmailVerified(stUser.loginMethods[0].recipeUserId, stUser.emails[0])
  } catch (err: any) {
    // The account must remain manageable while the auth service is down
    console.error(`[ADMIN USERS]: could not fetch the sign-in record of user ${userId}: ${err.message as string}`)
    return undefined
  }
}

export async function fetchAdminUser (userId: string): Promise<AdminUserDetails> {
  // Shows what the user has available now, rather than what was left of yesterday's credits
  await refreshUsersTriggerCredits([userId])
  const profile = await prisma.userProfile.findUnique({
    where: { id: userId },
    include: {
      ...LIST_INCLUDE,
      organization: { select: { name: true, creatorId: true, _count: { select: { users: true } } } },
      _count: { select: { paybuttons: true, wallets: true, addresses: true } }
    }
  })
  if (profile === null) throw new Error(RESPONSE_MESSAGES.NO_USER_FOUND_404.message)

  const [[listItem], emailVerified, lastTriggerRun, buttons, history] = await Promise.all([
    toListItems([profile]),
    fetchEmailVerified(userId),
    fetchLastTriggerRun(userId),
    prisma.paybutton.findMany({
      where: { providerUserId: userId },
      orderBy: { createdAt: 'desc' },
      take: MAX_BUTTONS_SHOWN,
      select: {
        id: true,
        name: true,
        createdAt: true,
        _count: { select: { addresses: true } },
        triggers: { where: { deletedAt: null }, select: { isEmailTrigger: true, disabledAt: true } }
      }
    }),
    fetchHistory(userId)
  ])

  return {
    ...listItem,
    emailVerified,
    preferredTimezone: profile.preferredTimezone,
    organization: profile.organization === null
      ? null
      : {
          name: profile.organization.name,
          memberCount: profile.organization._count.users,
          isCreator: profile.organization.creatorId === userId
        },
    credits: {
      email: getUserTriggerCreditsUsage(profile, 'SendEmail'),
      post: getUserTriggerCreditsUsage(profile, 'PostData')
    },
    walletCount: profile._count.wallets,
    addressCount: profile._count.addresses,
    lastTriggerRun,
    buttons: buttons.map(b => ({
      id: b.id,
      name: b.name,
      createdAt: b.createdAt,
      addressCount: b._count.addresses,
      triggers: b.triggers.map(t => `${t.isEmailTrigger ? 'Email' : 'Webhook'}${t.disabledAt === null ? '' : ' (disabled)'}`)
    })),
    history
  }
}

async function fetchSignIn (userId: string): Promise<NonNullable<Awaited<ReturnType<typeof supertokensNode.getUser>>>> {
  const stUser = await supertokensNode.getUser(userId)
  if (stUser === undefined) throw new Error(RESPONSE_MESSAGES.USER_HAS_NO_SIGN_IN_400.message)
  return stUser
}

/**
 * Removes the account with everything that belongs only to it. Its addresses
 * and their transactions are left without an owner, as when a button is
 * deleted: other accounts can have the same addresses, and the processes that
 * follow the chain expect the ones they are subscribed to to exist.
 */
async function deleteAccount (userId: string): Promise<void> {
  // Before the profile: a failure in between leaves a profile without sign-in,
  // which can be deleted again, rather than a sign-in whose every page fails.
  await Session.revokeAllSessionsForUser(userId)
  await supertokensNode.deleteUser(userId)

  await prisma.$transaction(async (tx) => {
    const triggers = await tx.paybuttonTrigger.findMany({
      where: { paybutton: { providerUserId: userId } },
      select: { id: true }
    })
    await tx.triggerLog.deleteMany({ where: { triggerId: { in: triggers.map(t => t.id) } } })
    await tx.invoice.deleteMany({ where: { userId } })
    await tx.paybutton.deleteMany({ where: { providerUserId: userId } })
    await tx.wallet.deleteMany({ where: { providerUserId: userId } })
    // Its members are left without organization, as nobody else can manage it
    await tx.organization.deleteMany({ where: { creatorId: userId } })
    await tx.userProfile.delete({ where: { id: userId } })
  })
  await clearDashboardCache(userId)
}

const formatDate = (date: Date): string => date.toISOString().slice(0, 10)

/**
 * Applies the change and returns its description, as recorded in the history
 * of the account.
 */
async function applyUpdate (adminId: string, userId: string, input: AdminUserUpdateInput): Promise<string> {
  const target = await fetchUserProfileFromId(userId)
  const isSelf = adminId === userId

  switch (input.action) {
    case 'setProUntil': {
      await prisma.userProfile.update({
        where: { id: userId },
        // The daily credits depend on the plan: without this, the ones of the previous plan would last until tomorrow
        data: { proUntil: input.proUntil, triggerCreditsResetAt: null }
      })
      if (input.proUntil === null) return isUserPro(target.proUntil) ? 'Ended Pro' : 'Cleared the Pro expiry date'
      return `Set Pro until ${formatDate(input.proUntil)}${target.proUntil === null ? '' : ` (was ${formatDate(target.proUntil)})`}`
    }
    case 'setAdmin':
      // Keeps an admin from locking themselves out of the admin pages
      if (isSelf) throw new Error(RESPONSE_MESSAGES.ADMIN_CANT_CHANGE_OWN_ACCOUNT_400.message)
      await prisma.userProfile.update({ where: { id: userId }, data: { isAdmin: input.value } })
      return input.value ? 'Made admin' : 'Removed the admin role'
    case 'setTriggersBlocked':
      await prisma.userProfile.update({
        where: { id: userId },
        // Keeps the date of an account that is already blocked
        data: { triggersDisabledAt: input.value ? target.triggersDisabledAt ?? new Date() : null }
      })
      return input.value ? 'Blocked payment triggers' : 'Unblocked payment triggers'
    case 'refillTriggerCredits':
      await prisma.userProfile.update({ where: { id: userId }, data: { triggerCreditsResetAt: null } })
      await refreshUsersTriggerCredits([userId])
      return 'Refilled trigger credits'
    case 'setSuspended':
      if (isSelf) throw new Error(RESPONSE_MESSAGES.ADMIN_CANT_CHANGE_OWN_ACCOUNT_400.message)
      if (input.value && target.isAdmin === true) throw new Error(RESPONSE_MESSAGES.ADMIN_ACCOUNT_PROTECTED_400.message)
      await prisma.userProfile.update({
        where: { id: userId },
        data: { suspendedAt: input.value ? target.suspendedAt ?? new Date() : null }
      })
      if (input.value) await Session.revokeAllSessionsForUser(userId)
      return input.value ? 'Suspended the account' : 'Lifted the suspension'
    case 'sendPasswordReset': {
      const stUser = await fetchSignIn(userId)
      const { status } = await EmailPassword.sendResetPasswordEmail('public', userId, stUser.emails[0])
      if (status !== 'OK') throw new Error(RESPONSE_MESSAGES.USER_HAS_NO_SIGN_IN_400.message)
      return 'Sent a password reset email'
    }
    case 'sendVerificationEmail': {
      const stUser = await fetchSignIn(userId)
      const { status } = await EmailVerification.sendEmailVerificationEmail(
        'public', userId, stUser.loginMethods[0].recipeUserId, stUser.emails[0]
      )
      if (status !== 'OK') throw new Error(RESPONSE_MESSAGES.EMAIL_ALREADY_VERIFIED_400.message)
      return 'Sent a verification email'
    }
    case 'revokeSessions':
      await Session.revokeAllSessionsForUser(userId)
      return 'Signed out of every session'
    case 'delete':
      if (isSelf) throw new Error(RESPONSE_MESSAGES.ADMIN_CANT_CHANGE_OWN_ACCOUNT_400.message)
      if (target.isAdmin === true) throw new Error(RESPONSE_MESSAGES.ADMIN_ACCOUNT_PROTECTED_400.message)
      await deleteAccount(userId)
      return 'Deleted the account'
  }
}

export async function updateAdminUser (adminId: string, userId: string, input: AdminUserUpdateInput): Promise<string> {
  const description = await applyUpdate(adminId, userId, input)
  await prisma.adminActionLog.create({
    data: { adminId, targetUserId: userId, action: input.action, description }
  })
  log.security('admin.user.update', description, {
    userId: adminId,
    targetUserId: userId,
    action: input.action
  }, 'info')
  return description
}
