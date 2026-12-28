import { UserProfile } from '@prisma/client'
import supertokensNode from 'supertokens-node'
import { MAX_TRIGGER_CREDITS, NEW_ACCOUNT_TRIGGER_DELAY_MS, RESPONSE_MESSAGES } from 'constants/index'
import prisma from 'prisma-local/clientInstance'
import crypto from 'crypto'
import config from 'config/index'
import { TriggerLogActionType } from 'services/triggerService'

export async function fetchUserProfileFromId (id: string): Promise<UserProfile> {
  const userProfile = await prisma.userProfile.findUnique({ where: { id } })
  if (userProfile === null) throw new Error(RESPONSE_MESSAGES.NO_USER_FOUND_404.message)
  return userProfile
}

export interface SupertokensUser {
  id: string
  timeJoined: number
  email: string
}

export interface UserWithSupertokens {
  userProfile: UserProfile
  stUser?: SupertokensUser
}

// Runs in the getServerSideProps of most pages, so on every navigation: the
// profile (database) and the supertokens user (a request to the supertokens
// core) are fetched at the same time rather than one after the other.
export async function fetchUserWithSupertokens (userId: string): Promise<UserWithSupertokens> {
  const [userProfile, stUser] = await Promise.all([
    fetchUserProfileFromId(userId),
    supertokensNode.getUser(userId)
  ])
  return {
    userProfile,
    stUser: stUser === undefined
      ? undefined
      : {
          id: stUser.id,
          timeJoined: stUser.timeJoined,
          email: stUser?.emails[0]
        }
  }
}

export async function fetchAllUsersWithSupertokens (): Promise<UserWithSupertokens[]> {
  const ret: UserWithSupertokens[] = []
  const userProfiles = await fetchAllUsers()
  await Promise.all(userProfiles.map(async (userProfile) => {
    const stUser = await supertokensNode.getUser(userProfile.id)
    ret.push({
      userProfile,
      stUser: stUser === undefined
        ? undefined
        : {
            id: stUser.id,
            timeJoined: stUser.timeJoined,
            email: stUser?.emails[0]
          }
    })
  }))
  return ret
}

export async function updateLastSentVerificationEmailAt (id: string): Promise<void> {
  await prisma.userProfile.update({
    where: { id },
    data: {
      lastSentVerificationEmailAt: new Date()
    }
  })
}

function getUserSeedHash (userId: string): Buffer {
  const secretKey = process.env.MASTER_SECRET_KEY as string
  return crypto.createHash('sha256').update(secretKey + userId).digest()
}

export function getUserPrivateKey (userId: string): crypto.KeyObject {
  const seed = getUserSeedHash(userId)
  const prefixPrivateEd25519 = Buffer.from('302e020100300506032b657004220420', 'hex')

  const der = new Uint8Array(prefixPrivateEd25519.length + seed.length)
  der.set(prefixPrivateEd25519 instanceof Uint8Array ? prefixPrivateEd25519 : new Uint8Array(prefixPrivateEd25519))
  der.set(seed instanceof Uint8Array ? seed : new Uint8Array(seed), prefixPrivateEd25519.length)
  const derBuf = Buffer.from(der)
  return crypto.createPrivateKey({ key: derBuf, format: 'der', type: 'pkcs8' })
}

export async function getUserPublicKeyHex (id: string): Promise<string> {
  let userPublicKey = (
    await prisma.userProfile.findUniqueOrThrow({ where: { id }, select: { publicKey: true } })
  ).publicKey
  if (userPublicKey === '') {
    const privateKey = getUserPrivateKey(id)
    const publicKey = crypto.createPublicKey(privateKey).export({
      type: 'spki',
      format: 'der'
    }).toString('hex')

    await prisma.userProfile.update({
      where: {
        id
      },
      data: {
        publicKey
      }
    })
    userPublicKey = publicKey
  }
  return userPublicKey
}

export async function fetchAllUsers (): Promise<UserProfile[]> {
  return await prisma.userProfile.findMany()
}

export async function fetchUsersForAddress (addressString: string): Promise<UserProfile[]> {
  return await prisma.userProfile.findMany({
    where: {
      addresses: {
        some: {
          address: {
            address: addressString
          }
        }
      }
    }
  })
}

export async function fetchUsersForAddresses (addressStrings: string[]): Promise<UserProfile[]> {
  if (addressStrings.length === 0) return []
  return await prisma.userProfile.findMany({
    where: {
      addresses: {
        some: {
          address: {
            address: { in: addressStrings }
          }
        }
      }
    }
  })
}

export async function isUserAdmin (id: string): Promise<boolean> {
  const user = await prisma.userProfile.findFirst({
    where: {
      id
    }
  })

  return user?.isAdmin === true
}

export const exportedForTesting = {
  getUserSeedHash
}

export async function updatePreferredCurrency (id: string, preferredCurrencyId: number): Promise<void> {
  await prisma.userProfile.update({
    where: { id },
    data: {
      preferredCurrencyId
    }
  })
}

export async function updatePreferredTimezone (id: string, preferredTimezone: string): Promise<void> {
  await prisma.userProfile.update({
    where: { id },
    data: {
      preferredTimezone
    }
  })
}

export async function updateCsvRowCollapsing (id: string, csvRowCollapsing: boolean): Promise<void> {
  await prisma.userProfile.update({
    where: { id },
    data: {
      csvRowCollapsing
    }
  })
}

export async function userRemainingProTime (id: string): Promise<number | null> {
  const today = new Date()
  const proUntil = (await prisma.userProfile.findUniqueOrThrow({
    where: { id },
    select: {
      proUntil: true
    }
  })).proUntil
  if (proUntil === null) {
    return null
  }
  return proUntil.getTime() - today.getTime()
}

export function isUserPro (proUntil?: Date | null): boolean {
  if (proUntil == null) return false
  return new Date(proUntil).getTime() > Date.now()
}

export function canUserCreateTriggers (user: Pick<UserProfile, 'createdAt' | 'proUntil'>): boolean {
  // createdAt is a string when the user comes from the page props
  const accountAge = Date.now() - new Date(user.createdAt).getTime()
  return isUserPro(user.proUntil) || accountAge >= NEW_ACCOUNT_TRIGGER_DELAY_MS
}

export function getUserTriggerCreditsLimit (
  user: UserProfile,
  actionType: TriggerLogActionType
): number {
  const { proSettings } = config
  const isPro = isUserPro(user.proUntil)

  if (actionType === 'SendEmail') {
    return isPro ? proSettings.proDailyEmailLimit : proSettings.standardDailyEmailLimit
  }
  return isPro ? proSettings.proDailyPostLimit : proSettings.standardDailyPostLimit
}

export function getUserTriggersLimit (user: Pick<UserProfile, 'proUntil'>): number {
  const { proSettings } = config
  return isUserPro(user.proUntil) ? proSettings.proTriggersLimit : proSettings.standardTriggersLimit
}

export function getUserRemainingTriggerCreditsLimit (
  user: UserProfile,
  actionType: TriggerLogActionType
): number {
  return actionType === 'SendEmail' ? user.emailCredits : user.postCredits
}

// Credits for a day, as stored: an unlimited ("Inf") limit can't be stored as is.
function toStoredCredits (limit: number): number {
  return Math.min(limit, MAX_TRIGGER_CREDITS)
}

// Start (00:00 UTC) of the day trigger credits are currently being counted for.
export function getTriggerCreditsDayStart (now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

export interface UserTriggerCredits {
  id: string
  emailCredits: number
  postCredits: number
  triggerCreditsResetAt: Date | null
}

/**
 * Email and post trigger credits are a daily allowance: refill the credits of
 * the given users that haven't been refilled yet today (UTC) to their daily
 * limit, then return the current credits of all of them.
 * Refilling is conditional on the last refill date, so concurrent callers
 * can't refill twice in the same day.
 */
export async function refreshUsersTriggerCredits (userIds: string[], now: Date = new Date()): Promise<UserTriggerCredits[]> {
  const ids = [...new Set(userIds)]
  if (ids.length === 0) return []
  const { proSettings } = config
  const notRefilledToday = {
    id: { in: ids },
    OR: [
      { triggerCreditsResetAt: null },
      { triggerCreditsResetAt: { lt: getTriggerCreditsDayStart(now) } }
    ]
  }
  await prisma.userProfile.updateMany({
    where: { AND: [notRefilledToday, { proUntil: { gt: now } }] },
    data: {
      emailCredits: toStoredCredits(proSettings.proDailyEmailLimit),
      postCredits: toStoredCredits(proSettings.proDailyPostLimit),
      triggerCreditsResetAt: now
    }
  })
  await prisma.userProfile.updateMany({
    where: { AND: [notRefilledToday, { OR: [{ proUntil: null }, { proUntil: { lte: now } }] }] },
    data: {
      emailCredits: toStoredCredits(proSettings.standardDailyEmailLimit),
      postCredits: toStoredCredits(proSettings.standardDailyPostLimit),
      triggerCreditsResetAt: now
    }
  })
  return await prisma.userProfile.findMany({
    where: { id: { in: ids } },
    select: { id: true, emailCredits: true, postCredits: true, triggerCreditsResetAt: true }
  })
}

export async function fetchUserProfileWithRefreshedTriggerCredits (id: string): Promise<UserProfile> {
  await refreshUsersTriggerCredits([id])
  return await fetchUserProfileFromId(id)
}

export interface TriggerCreditsUsage {
  // undefined when the daily limit is unlimited
  limit?: number
  remaining: number
  sentToday: number
}

export function getUserTriggerCreditsUsage (
  user: UserProfile,
  actionType: TriggerLogActionType
): TriggerCreditsUsage {
  const limit = getUserTriggerCreditsLimit(user, actionType)
  const remaining = getUserRemainingTriggerCreditsLimit(user, actionType)
  const dailyCredits = toStoredCredits(limit)
  return {
    limit: Number.isFinite(limit) ? limit : undefined,
    remaining,
    sentToday: Math.max(0, dailyCredits - remaining)
  }
}
