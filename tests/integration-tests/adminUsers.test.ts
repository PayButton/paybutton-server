import supertokensNode from 'supertokens-node'
import EmailPassword from 'supertokens-node/recipe/emailpassword'
import EmailVerification from 'supertokens-node/recipe/emailverification'
import Session from 'supertokens-node/recipe/session'
import prisma from 'prisma-local/clientInstance'
import config from 'config/index'
import adminUsersEndpoint from 'pages/api/admin/users'
import adminUserEndpoint from 'pages/api/admin/users/[id]'
import { RESPONSE_MESSAGES } from 'constants/index'
import { isUserSuspended } from 'services/userService'
import { clearPaybuttonsAndAddresses, createPaybuttonForUser, createUserProfile, createWalletForUser, testEndpoint } from 'tests/utils'

jest.mock('../../utils/setSession', () => ({ setSession: () => {} }))

const ADMIN = 'admin-users-admin'
const OTHER_ADMIN = 'admin-users-other-admin'
const PRO = 'admin-users-pro'
const FREE = 'admin-users-free'
const MEMBER = 'admin-users-member'
// Has a profile but no sign-in record
const ORPHAN = 'admin-users-orphan'
const USERS = [ADMIN, OTHER_ADMIN, PRO, FREE, MEMBER, ORPHAN]
const EMAILS: Record<string, string> = {
  [ADMIN]: 'admin@paybutton.example',
  [OTHER_ADMIN]: 'other@paybutton.example',
  [PRO]: 'ops@nodeshop.example',
  [FREE]: 'maria@coffeecart.example',
  [MEMBER]: 'member@nodeshop.example'
}
const DAY_MS = 24 * 60 * 60 * 1000

let revokeSessions: jest.SpyInstance
let deleteSignIn: jest.SpyInstance
let sendPasswordReset: jest.SpyInstance
let sendVerification: jest.SpyInstance

const list = async (query: any = {}, userId = ADMIN): Promise<any> =>
  await testEndpoint({ method: 'GET', query }, adminUsersEndpoint, userId)
const details = async (id: string, userId = ADMIN): Promise<any> =>
  await testEndpoint({ method: 'GET', query: { id } }, adminUserEndpoint, userId)
const update = async (id: string, body: any, userId = ADMIN): Promise<any> =>
  await testEndpoint({ method: 'POST', query: { id }, body }, adminUserEndpoint, userId)

// The accounts of this file that are listed: the database has the seeded ones too
const listedUsers = async (query: any = {}): Promise<any[]> => {
  const res = await list({ pageSize: '100', ...query })
  expect(res.statusCode).toBe(200)
  const { users, totalCount } = res._getJSONData()
  expect(totalCount).toBe(users.length)
  return users.filter((u: any) => USERS.includes(u.id))
}

const listedIds = async (query: any = {}): Promise<string[]> => (await listedUsers(query)).map(u => u.id)

const fetchDetails = async (id: string): Promise<any> => {
  const res = await details(id)
  expect(res.statusCode).toBe(200)
  return res._getJSONData()
}

const expectError = (res: any, error: { statusCode: number, message: string }): void => {
  expect(res.statusCode).toBe(error.statusCode)
  expect(res._getJSONData().message).toBe(error.message)
}

const clear = async (): Promise<void> => {
  await prisma.triggerLog.deleteMany()
  await prisma.invoice.deleteMany({ where: { userId: { in: USERS } } })
  await clearPaybuttonsAndAddresses()
  await prisma.wallet.deleteMany({ where: { providerUserId: { in: USERS } } })
  await prisma.organization.deleteMany({ where: { creatorId: { in: USERS } } })
  await prisma.userProfile.deleteMany({ where: { id: { in: USERS } } })
  await prisma.adminActionLog.deleteMany({ where: { targetUserId: { in: USERS } } })
}

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(supertokensNode, 'getUser').mockImplementation(async (id) => EMAILS[id] === undefined
    ? undefined
    : { emails: [EMAILS[id]], loginMethods: [{ recipeUserId: id }] } as any)
  jest.spyOn(supertokensNode, 'getUsersNewestFirst').mockImplementation(async ({ query }) => ({
    users: Object.keys(EMAILS)
      .filter(id => EMAILS[id].startsWith(query?.email ?? '') || EMAILS[id].split('@')[1].startsWith(query?.email ?? ''))
      .map(id => ({ id }))
  }) as any)
  jest.spyOn(EmailVerification, 'isEmailVerified').mockImplementation(async (recipeUserId) => (recipeUserId as any) !== FREE)
  revokeSessions = jest.spyOn(Session, 'revokeAllSessionsForUser').mockResolvedValue([])
  deleteSignIn = jest.spyOn(supertokensNode, 'deleteUser').mockResolvedValue({ status: 'OK' })
  sendPasswordReset = jest.spyOn(EmailPassword, 'sendResetPasswordEmail').mockResolvedValue({ status: 'OK' })
  sendVerification = jest.spyOn(EmailVerification, 'sendEmailVerificationEmail').mockImplementation(async (_tenant, userId) => (
    { status: userId === FREE ? 'OK' : 'EMAIL_ALREADY_VERIFIED_ERROR' }
  ))
})

beforeEach(async () => {
  jest.clearAllMocks()
  await clear()
  await Promise.all(USERS.map(createUserProfile))
  await prisma.userProfile.updateMany({ where: { id: { in: [ADMIN, OTHER_ADMIN] } }, data: { isAdmin: true } })
  await prisma.userProfile.update({ where: { id: PRO }, data: { proUntil: new Date(Date.now() + 30 * DAY_MS) } })
  const organization = await prisma.organization.create({ data: { name: 'Nodeshop Ltd', creatorId: PRO, address: '' } })
  await prisma.userProfile.updateMany({ where: { id: { in: [PRO, MEMBER] } }, data: { organizationId: organization.id } })
})

afterAll(async () => {
  await clear()
  jest.restoreAllMocks()
})

describe('access', () => {
  it('is denied to non-admins', async () => {
    expectError(await list({}, FREE), { statusCode: 403, message: 'unauthorised' })
    expectError(await details(PRO, FREE), { statusCode: 403, message: 'unauthorised' })
    expectError(await update(FREE, { action: 'setAdmin', value: true }, FREE), { statusCode: 403, message: 'unauthorised' })
    expect((await prisma.userProfile.findUniqueOrThrow({ where: { id: FREE } })).isAdmin).not.toBe(true)
  })
})

describe('GET /api/admin/users', () => {
  it('lists every account with its email, plan and organization', async () => {
    const users = await listedUsers()
    expect(users).toHaveLength(USERS.length)
    const pro = users.find((u: any) => u.id === PRO)
    expect(pro).toMatchObject({ email: EMAILS[PRO], organizationName: 'Nodeshop Ltd', isAdmin: false, buttonCount: 0 })
    expect(new Date(pro.proUntil).getTime()).toBeGreaterThan(Date.now())
    expect(users.find((u: any) => u.id === ORPHAN).email).toBeUndefined()
    expect(users.find((u: any) => u.id === ADMIN).isAdmin).toBe(true)
  })

  it('searches by email, email domain, user id, organization and address', async () => {
    expect(await listedIds({ search: 'maria@' })).toEqual([FREE])
    expect((await listedIds({ search: 'nodeshop.example' })).sort()).toEqual([MEMBER, PRO].sort())
    expect(await listedIds({ search: ORPHAN })).toEqual([ORPHAN])
    expect((await listedIds({ search: 'nodeshop l' })).sort()).toEqual([MEMBER, PRO].sort())
    const { paybutton } = await createPaybuttonForUser(FREE)
    expect(await listedIds({ search: paybutton.addresses[0].address.address })).toEqual([FREE])
    expect(await listedIds({ search: 'matches-nothing' })).toEqual([])
  })

  it('filters by plan and status', async () => {
    await prisma.userProfile.update({ where: { id: MEMBER }, data: { proUntil: new Date(Date.now() - DAY_MS) } })
    await prisma.userProfile.update({ where: { id: FREE }, data: { triggersDisabledAt: new Date(), suspendedAt: new Date() } })
    expect(await listedIds({ plan: 'pro' })).toEqual([PRO])
    expect(await listedIds({ plan: 'expired' })).toEqual([MEMBER])
    expect((await listedIds({ plan: 'free' })).sort()).toEqual(USERS.filter(id => id !== PRO).sort())
    expect(await listedIds({ status: 'triggersBlocked' })).toEqual([FREE])
    expect(await listedIds({ status: 'suspended' })).toEqual([FREE])
    expect((await listedIds({ status: 'admin' })).sort()).toEqual([ADMIN, OTHER_ADMIN].sort())
    expect(await listedIds({ plan: 'expired', status: 'suspended' })).toEqual([])
  })

  it('counts buttons and running triggers, and sorts by buttons', async () => {
    const { paybutton } = await createPaybuttonForUser(PRO)
    await createPaybuttonForUser(PRO)
    await createPaybuttonForUser(FREE)
    await prisma.paybuttonTrigger.createMany({
      data: [
        { paybuttonId: paybutton.id, postURL: 'https://a.example', postData: '{}' },
        { paybuttonId: paybutton.id, postURL: '', postData: '', isEmailTrigger: true, emails: 'a@b.example', disabledAt: new Date() },
        { paybuttonId: paybutton.id, postURL: 'https://b.example', postData: '{}', deletedAt: new Date() }
      ]
    })
    const users = await listedUsers({ sortBy: 'buttons', sortDesc: 'true' })
    expect(users.slice(0, 2).map((u: any) => u.id)).toEqual([PRO, FREE])
    expect(users[0]).toMatchObject({ buttonCount: 2, activeTriggerCount: 1 })
    expect(users[1]).toMatchObject({ buttonCount: 1, activeTriggerCount: 0 })
  })

  it('pages the results', async () => {
    const { totalCount } = (await list())._getJSONData()
    const ids: string[] = []
    for (let page = 0; page * 4 < totalCount; page++) {
      const res = (await list({ pageSize: '4', page: String(page) }))._getJSONData()
      expect(res.totalCount).toBe(totalCount)
      ids.push(...res.users.map((u: any) => u.id))
    }
    expect(ids).toHaveLength(totalCount)
    expect(new Set(ids).size).toBe(totalCount)
    expect(ids).toEqual(expect.arrayContaining(USERS))
  })

  it('rejects invalid filters', async () => {
    expectError(await list({ plan: 'platinum' }), RESPONSE_MESSAGES.INVALID_INPUT_400)
    expectError(await list({ pageSize: '0' }), RESPONSE_MESSAGES.PAGE_SIZE_AND_PAGE_SHOULD_BE_NUMBERS_400)
  })
})

describe('GET /api/admin/users/[id]', () => {
  it('describes the account', async () => {
    const { paybutton } = await createPaybuttonForUser(PRO)
    const trigger = await prisma.paybuttonTrigger.create({ data: { paybuttonId: paybutton.id, postURL: 'https://a.example', postData: '{}' } })
    await prisma.triggerLog.create({ data: { triggerId: trigger.id, isError: true, actionType: 'PostData', data: '{}' } })
    const user = await fetchDetails(PRO)
    expect(user).toMatchObject({
      id: PRO,
      email: EMAILS[PRO],
      emailVerified: true,
      organization: { name: 'Nodeshop Ltd', memberCount: 2, isCreator: true },
      buttonCount: 1,
      addressCount: 2,
      lastTriggerRun: { isError: true, actionType: 'PostData' },
      buttons: [{ id: paybutton.id, name: paybutton.name, addressCount: 2, triggers: ['Webhook'] }],
      history: []
    })
    expect(user.credits.email).toEqual({
      limit: config.proSettings.proDailyEmailLimit,
      remaining: config.proSettings.proDailyEmailLimit,
      sentToday: 0
    })
  })

  it('describes an account without sign-in record', async () => {
    const user = await fetchDetails(ORPHAN)
    expect(user.email).toBeUndefined()
    expect(user.emailVerified).toBeUndefined()
    expect(user.organization).toBeNull()
  })

  it('answers 404 for an unknown account', async () => {
    expectError(await details('admin-users-nobody'), RESPONSE_MESSAGES.NO_USER_FOUND_404)
  })
})

describe('POST /api/admin/users/[id]', () => {
  it('rejects invalid changes', async () => {
    for (const body of [
      {},
      { action: 'promote' },
      { action: 'setAdmin' },
      { action: 'setAdmin', value: 'true' },
      { action: 'setProUntil' },
      { action: 'setProUntil', proUntil: 'tomorrow' },
      { action: 'setProUntil', proUntil: new Date(Date.now() - DAY_MS).toISOString() }
    ]) {
      expectError(await update(FREE, body), RESPONSE_MESSAGES.INVALID_INPUT_400)
    }
    expectError(await update('admin-users-nobody', { action: 'setAdmin', value: true }), RESPONSE_MESSAGES.NO_USER_FOUND_404)
    expect(await prisma.adminActionLog.count({ where: { targetUserId: FREE } })).toBe(0)
  })

  it('gives Pro, with its daily credits available right away', async () => {
    await prisma.userProfile.update({ where: { id: FREE }, data: { emailCredits: 0, triggerCreditsResetAt: new Date() } })
    const proUntil = new Date(Date.now() + 365 * DAY_MS)
    const res = await update(FREE, { action: 'setProUntil', proUntil: proUntil.toISOString() })
    expect(res.statusCode).toBe(200)
    const user = await fetchDetails(FREE)
    expect(new Date(user.proUntil)).toEqual(proUntil)
    expect(user.credits.email.remaining).toBe(config.proSettings.proDailyEmailLimit)
  })

  it('ends Pro, with the daily credits back to the standard ones', async () => {
    await fetchDetails(PRO)
    expect((await update(PRO, { action: 'setProUntil', proUntil: null })).statusCode).toBe(200)
    const user = await fetchDetails(PRO)
    expect(user.proUntil).toBeNull()
    expect(user.credits.post.remaining).toBe(config.proSettings.standardDailyPostLimit)
  })

  it('gives and removes the admin role, but not of the admin making the change', async () => {
    expect((await update(FREE, { action: 'setAdmin', value: true })).statusCode).toBe(200)
    expect((await list({}, FREE)).statusCode).toBe(200)
    expect((await update(FREE, { action: 'setAdmin', value: false })).statusCode).toBe(200)
    expect((await list({}, FREE)).statusCode).toBe(403)
    expectError(await update(ADMIN, { action: 'setAdmin', value: false }), RESPONSE_MESSAGES.ADMIN_CANT_CHANGE_OWN_ACCOUNT_400)
    expect((await list()).statusCode).toBe(200)
  })

  it('blocks and unblocks the triggers of the account', async () => {
    expect((await update(FREE, { action: 'setTriggersBlocked', value: true })).statusCode).toBe(200)
    expect(await listedIds({ status: 'triggersBlocked' })).toEqual([FREE])
    expect((await update(FREE, { action: 'setTriggersBlocked', value: false })).statusCode).toBe(200)
    expect(await listedIds({ status: 'triggersBlocked' })).toEqual([])
  })

  it('refills the trigger credits used today', async () => {
    await fetchDetails(FREE)
    await prisma.userProfile.update({ where: { id: FREE }, data: { emailCredits: 0, postCredits: 1 } })
    expect((await fetchDetails(FREE)).credits.email.remaining).toBe(0)
    expect((await update(FREE, { action: 'refillTriggerCredits' })).statusCode).toBe(200)
    const { credits } = await fetchDetails(FREE)
    expect(credits.email.remaining).toBe(config.proSettings.standardDailyEmailLimit)
    expect(credits.post.remaining).toBe(config.proSettings.standardDailyPostLimit)
  })

  it('suspends the account, signing it out, and lifts the suspension', async () => {
    expect((await update(FREE, { action: 'setSuspended', value: true })).statusCode).toBe(200)
    expect(await isUserSuspended(FREE)).toBe(true)
    expect(revokeSessions).toHaveBeenCalledWith(FREE)
    expect((await fetchDetails(FREE)).suspendedAt).not.toBeNull()
    expect((await update(FREE, { action: 'setSuspended', value: false })).statusCode).toBe(200)
    expect(await isUserSuspended(FREE)).toBe(false)
  })

  it("doesn't suspend or delete admins, or the admin making the change", async () => {
    for (const action of [{ action: 'setSuspended', value: true }, { action: 'delete' }]) {
      expectError(await update(OTHER_ADMIN, action), RESPONSE_MESSAGES.ADMIN_ACCOUNT_PROTECTED_400)
      expectError(await update(ADMIN, action), RESPONSE_MESSAGES.ADMIN_CANT_CHANGE_OWN_ACCOUNT_400)
    }
    expect(await isUserSuspended(OTHER_ADMIN)).toBe(false)
    expect(await prisma.userProfile.count({ where: { id: { in: [ADMIN, OTHER_ADMIN] } } })).toBe(2)
    expect(revokeSessions).not.toHaveBeenCalled()
    expect(deleteSignIn).not.toHaveBeenCalled()
  })

  it('sends the emails and signs out through the auth service', async () => {
    expect((await update(FREE, { action: 'sendPasswordReset' })).statusCode).toBe(200)
    expect(sendPasswordReset).toHaveBeenCalledWith('public', FREE, EMAILS[FREE])
    expect((await update(FREE, { action: 'sendVerificationEmail' })).statusCode).toBe(200)
    expect(sendVerification).toHaveBeenCalledWith('public', FREE, FREE, EMAILS[FREE])
    expect((await update(FREE, { action: 'revokeSessions' })).statusCode).toBe(200)
    expect(revokeSessions).toHaveBeenCalledWith(FREE)
  })

  it("doesn't send emails that can't be used", async () => {
    expectError(await update(PRO, { action: 'sendVerificationEmail' }), RESPONSE_MESSAGES.EMAIL_ALREADY_VERIFIED_400)
    expectError(await update(ORPHAN, { action: 'sendPasswordReset' }), RESPONSE_MESSAGES.USER_HAS_NO_SIGN_IN_400)
    expect(sendPasswordReset).not.toHaveBeenCalled()
  })

  it('records every change in the history of the account', async () => {
    await update(FREE, { action: 'setTriggersBlocked', value: true })
    await update(FREE, { action: 'setTriggersBlocked', value: false }, OTHER_ADMIN)
    await update(FREE, { action: 'setAdmin', value: 'yes' })
    const { history } = await fetchDetails(FREE)
    expect(history.map((h: any) => [h.admin, h.description])).toEqual([
      [EMAILS[OTHER_ADMIN], 'Unblocked payment triggers'],
      [EMAILS[ADMIN], 'Blocked payment triggers']
    ])
    expect((await fetchDetails(PRO)).history).toEqual([])
  })

  it('deletes the account with everything that is only its own', async () => {
    const { paybutton } = await createPaybuttonForUser(PRO)
    const sharedAddress = paybutton.addresses[0].address.address
    const kept = (await createPaybuttonForUser(FREE, [sharedAddress])).paybutton
    await createWalletForUser(PRO, [])
    const trigger = await prisma.paybuttonTrigger.create({ data: { paybuttonId: paybutton.id, postURL: 'https://a.example', postData: '{}' } })
    await prisma.triggerLog.create({ data: { triggerId: trigger.id, isError: false, actionType: 'PostData', data: '{}' } })
    await prisma.invoice.create({
      data: {
        userId: PRO,
        invoiceNumber: '1',
        amount: 10,
        description: '',
        recipientName: '',
        recipientAddress: '',
        customerName: '',
        customerAddress: ''
      }
    })
    const addressCount = await prisma.address.count()

    expect((await update(PRO, { action: 'delete' })).statusCode).toBe(200)

    expect(revokeSessions).toHaveBeenCalledWith(PRO)
    expect(deleteSignIn).toHaveBeenCalledWith(PRO)
    expectError(await details(PRO), RESPONSE_MESSAGES.NO_USER_FOUND_404)
    expect(await prisma.paybutton.count({ where: { providerUserId: PRO } })).toBe(0)
    expect(await prisma.paybuttonTrigger.count({ where: { id: trigger.id } })).toBe(0)
    expect(await prisma.triggerLog.count()).toBe(0)
    expect(await prisma.invoice.count({ where: { userId: PRO } })).toBe(0)
    expect(await prisma.wallet.count({ where: { providerUserId: PRO } })).toBe(0)
    expect(await prisma.addressesOnUserProfiles.count({ where: { userId: PRO } })).toBe(0)
    expect(await prisma.organization.count({ where: { creatorId: PRO } })).toBe(0)

    // What other accounts have, and the addresses the chain is followed for, are kept
    expect((await fetchDetails(MEMBER)).organization).toBeNull()
    expect((await fetchDetails(FREE)).buttons.map((b: any) => b.id)).toEqual([kept.id])
    expect(await prisma.address.count()).toBe(addressCount)
    expect(await prisma.adminActionLog.findMany({ where: { targetUserId: PRO } })).toMatchObject([
      { adminId: ADMIN, action: 'delete', description: 'Deleted the account' }
    ])
  })

  it('deletes an account without sign-in record', async () => {
    expect((await update(ORPHAN, { action: 'delete' })).statusCode).toBe(200)
    expect(await prisma.userProfile.count({ where: { id: ORPHAN } })).toBe(0)
  })
})
