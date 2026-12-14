import * as userService from 'services/userService'
import prisma from 'prisma-local/clientInstance'
import { prismaMock } from 'prisma-local/mockedClient'
import { mockedUserProfile, mockedUserProfileWithPublicKey } from 'tests/mockedObjects'

describe('seedHash is deterministic', () => {
  it('Gets seedHash deterministically for user 1', () => {
    const result = userService.exportedForTesting.getUserSeedHash('test-uid').toString('hex')
    expect(result).toEqual('cfa0ade843b078df83114ab9e0b3d56895c7c0ab2c634360550766a2eb34e3ac')
  })
  it('Gets seedHash deterministically for user 2', () => {
    const result = userService.exportedForTesting.getUserSeedHash('other-test-uid').toString('hex')
    expect(result).toEqual('95e5b48ea3779978659fd420843502ed2f13da6230fb4534dae163852d4f9802')
  })
})

describe('private key is deterministic', () => {
  it('Gets private key deterministically for user 1', () => {
    const result = userService.getUserPrivateKey('test-uid')
    const resultHex = result.export({
      type: 'pkcs8',
      format: 'der'
    }).toString('hex')
    expect(resultHex).toEqual('302e020100300506032b657004220420cfa0ade843b078df83114ab9e0b3d56895c7c0ab2c634360550766a2eb34e3ac')
  })
  it('Gets private key deterministically for user 2', () => {
    const result = userService.getUserPrivateKey('yet-another-test-uid')
    const resultHex = result.export({
      type: 'pkcs8',
      format: 'der'
    }).toString('hex')
    expect(resultHex).toEqual('302e020100300506032b65700422042023b26964155884dd64e63dcc43fad341b16e3d326bb17445813ccdfce71aa5b4')
  })
})

describe('public key is deterministic', () => {
  it('Gets unset public key deterministically for user 1', async () => {
    prismaMock.userProfile.findUniqueOrThrow.mockResolvedValue(mockedUserProfile)
    prisma.userProfile.findUniqueOrThrow = prismaMock.userProfile.findUniqueOrThrow

    prismaMock.userProfile.update.mockResolvedValue(mockedUserProfile)
    prisma.userProfile.update = prismaMock.userProfile.update

    const resultHex = await userService.getUserPublicKeyHex('user-id')
    expect(resultHex).toEqual('302a300506032b6570032100dccb484d5733c73156c77dbed1082928a2cad6048a32e979f577091ac86e76b9')
  })
  it('Gets already set public key deterministically for user 1', async () => {
    prismaMock.userProfile.findUniqueOrThrow.mockResolvedValue(mockedUserProfileWithPublicKey)
    prisma.userProfile.findUniqueOrThrow = prismaMock.userProfile.findUniqueOrThrow

    const resultHex = await userService.getUserPublicKeyHex('user-id')
    expect(resultHex).toEqual('mocked-already-set-public-key-1b3a0d9f')
  })
  it('Gets unset public key deterministically for user 2', async () => {
    prismaMock.userProfile.findUniqueOrThrow.mockResolvedValue(mockedUserProfile)
    prisma.userProfile.findUniqueOrThrow = prismaMock.userProfile.findUniqueOrThrow

    prismaMock.userProfile.update.mockResolvedValue(mockedUserProfile)
    prisma.userProfile.update = prismaMock.userProfile.update

    const resultHex = await userService.getUserPublicKeyHex('yet-another-test-uid')
    expect(resultHex).toEqual('302a300506032b65700321009da1949bc45732da6010583bdcb3781061c28661dc5e5f29b3c0a2d8e3decf8b')
  })
  it('Gets already set public key deterministically for user 2', async () => {
    prismaMock.userProfile.findUniqueOrThrow.mockResolvedValue(mockedUserProfileWithPublicKey)
    prisma.userProfile.findUniqueOrThrow = prismaMock.userProfile.findUniqueOrThrow

    const resultHex = await userService.getUserPublicKeyHex('yet-another-test-uid')
    expect(resultHex).toEqual('mocked-already-set-public-key-1b3a0d9f')
  })
})

describe('user trigger limits and pro logic', () => {
  const now = Date.now()

  it('isUserPro returns true when proUntil is in the future', () => {
    const proUntil = new Date(now + 10000)
    expect(userService.isUserPro(proUntil)).toBe(true)
  })

  it('isUserPro returns false when proUntil is null or past', () => {
    expect(userService.isUserPro(null)).toBe(false)
    const past = new Date(now - 10000)
    expect(userService.isUserPro(past)).toBe(false)
  })

  it('getUserTriggerCreditsLimit returns correct standard and pro limits for emails', async () => {
    jest.resetModules()
    const baseUser: any = { proUntil: null }
    const config = {
      proSettings: {
        proDailyEmailLimit: 999,
        standardDailyEmailLimit: 5,
        proDailyPostLimit: 888,
        standardDailyPostLimit: 3
      }
    }
    jest.doMock('config', () => ({ __esModule: true, default: config }))
    const { getUserTriggerCreditsLimit } = await import('services/userService')
    expect(getUserTriggerCreditsLimit(baseUser, 'SendEmail')).toBe(5)
    baseUser.proUntil = new Date(now + 10000)
    expect(getUserTriggerCreditsLimit(baseUser, 'SendEmail')).toBe(999)
  })

  it('getUserTriggerCreditsLimit returns correct limits for posts', async () => {
    jest.resetModules()
    const baseUser: any = { proUntil: new Date(now + 10000) }
    const config = {
      proSettings: {
        proDailyEmailLimit: 111,
        standardDailyEmailLimit: 5,
        proDailyPostLimit: 222,
        standardDailyPostLimit: 7
      }
    }
    jest.doMock('config', () => ({ __esModule: true, default: config }))
    const { getUserTriggerCreditsLimit } = await import('services/userService')
    expect(getUserTriggerCreditsLimit(baseUser, 'PostData')).toBe(222)
    baseUser.proUntil = null
    expect(getUserTriggerCreditsLimit(baseUser, 'PostData')).toBe(7)
  })

  it('getUserRemainingTriggerCreditsLimit returns proper remaining values', () => {
    const user: any = { emailCredits: 4, postCredits: 8 }
    expect(userService.getUserRemainingTriggerCreditsLimit(user, 'SendEmail')).toBe(4)
    expect(userService.getUserRemainingTriggerCreditsLimit(user, 'PostData')).toBe(8)
  })
})

describe('fetchUsersForAddresses', () => {
  it('fetches the owners of any of the given addresses in one query', async () => {
    prisma.userProfile.findMany = prismaMock.userProfile.findMany
    prismaMock.userProfile.findMany.mockResolvedValue([mockedUserProfile])

    const users = await userService.fetchUsersForAddresses(['ecash:a', 'ecash:b'])

    expect(users).toEqual([mockedUserProfile])
    expect(prismaMock.userProfile.findMany).toHaveBeenCalledWith({
      where: { addresses: { some: { address: { address: { in: ['ecash:a', 'ecash:b'] } } } } }
    })
  })

  it('does not query when no address is given', async () => {
    prisma.userProfile.findMany = prismaMock.userProfile.findMany

    await expect(userService.fetchUsersForAddresses([])).resolves.toEqual([])
    expect(prismaMock.userProfile.findMany).not.toHaveBeenCalled()
  })
})

describe('daily trigger credits', () => {
  const now = new Date('2026-03-05T15:30:00Z')
  const proSettings = {
    proDailyEmailLimit: 100,
    standardDailyEmailLimit: 5,
    proDailyPostLimit: Infinity,
    standardDailyPostLimit: 3
  }

  beforeEach(() => {
    jest.resetModules()
    jest.doMock('config', () => ({ __esModule: true, default: { proSettings } }))
  })

  it('getTriggerCreditsDayStart returns 00:00 UTC of the day', () => {
    expect(userService.getTriggerCreditsDayStart(now).toISOString()).toBe('2026-03-05T00:00:00.000Z')
  })

  it('refills credits not refilled today to the pro and standard daily limits', async () => {
    const { refreshUsersTriggerCredits } = await import('services/userService')
    const { default: prismaClient } = await import('prisma-local/clientInstance')
    const updateMany = jest.fn(async () => ({ count: 1 }))
    const findMany = jest.fn(async () => [{ id: 'u1', emailCredits: 5, postCredits: 3, triggerCreditsResetAt: now }])
    prismaClient.userProfile.updateMany = updateMany as any
    prismaClient.userProfile.findMany = findMany as any

    const result = await refreshUsersTriggerCredits(['u1', 'u1'], now)

    expect(result).toEqual([{ id: 'u1', emailCredits: 5, postCredits: 3, triggerCreditsResetAt: now }])
    expect(updateMany).toHaveBeenCalledTimes(2)
    const notRefilledToday = {
      id: { in: ['u1'] },
      OR: [
        { triggerCreditsResetAt: null },
        { triggerCreditsResetAt: { lt: new Date('2026-03-05T00:00:00Z') } }
      ]
    }
    expect(updateMany).toHaveBeenCalledWith({
      where: { AND: [notRefilledToday, { proUntil: { gt: now } }] },
      // unlimited is stored as the max credits
      data: { emailCredits: 100, postCredits: 2147483647, triggerCreditsResetAt: now }
    })
    expect(updateMany).toHaveBeenCalledWith({
      where: { AND: [notRefilledToday, { OR: [{ proUntil: null }, { proUntil: { lte: now } }] }] },
      data: { emailCredits: 5, postCredits: 3, triggerCreditsResetAt: now }
    })
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1'] } },
      select: { id: true, emailCredits: true, postCredits: true, triggerCreditsResetAt: true }
    })
  })

  it('does nothing for no users', async () => {
    const { refreshUsersTriggerCredits } = await import('services/userService')
    const { default: prismaClient } = await import('prisma-local/clientInstance')
    const updateMany = jest.fn()
    prismaClient.userProfile.updateMany = updateMany as any
    expect(await refreshUsersTriggerCredits([], now)).toEqual([])
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('getUserTriggerCreditsUsage reports what was sent today', async () => {
    const { getUserTriggerCreditsUsage } = await import('services/userService')
    const standard: any = { proUntil: null, emailCredits: 2, postCredits: 3 }
    expect(getUserTriggerCreditsUsage(standard, 'SendEmail')).toEqual({ limit: 5, remaining: 2, sentToday: 3 })
    expect(getUserTriggerCreditsUsage(standard, 'PostData')).toEqual({ limit: 3, remaining: 3, sentToday: 0 })
    // more credits than the limit (e.g. PRO just expired) is not negative usage
    expect(getUserTriggerCreditsUsage({ ...standard, emailCredits: 50 }, 'SendEmail').sentToday).toBe(0)

    const pro: any = { proUntil: new Date(Date.now() + 100000), emailCredits: 100, postCredits: 2147483640 }
    expect(getUserTriggerCreditsUsage(pro, 'SendEmail')).toEqual({ limit: 100, remaining: 100, sentToday: 0 })
    expect(getUserTriggerCreditsUsage(pro, 'PostData')).toEqual({ limit: undefined, remaining: 2147483640, sentToday: 7 })
  })
})
