import prisma from 'prisma-local/clientInstance'
import config from 'config'
import triggersEndpoint from 'pages/api/paybutton/triggers/[id]'
import { RESPONSE_MESSAGES } from 'constants/index'
import { clearPaybuttonsAndAddresses, createPaybuttonForUser, createUserProfile, exampleAddresses, testEndpoint } from 'tests/utils'

jest.mock('../../utils/setSession', () => ({ setSession: () => {} }))

const USER = 'trigger-limit-user'
const OTHER_USER = 'trigger-limit-other-user'
const LIMIT = config.proSettings.standardTriggersLimit
const paybuttonIds: string[] = []

const request = async (method: 'POST' | 'DELETE', paybuttonId: string, body: any, userId = USER): Promise<any> =>
  await testEndpoint({ method, body, query: { id: paybuttonId } }, triggersEndpoint, userId)
const create = async (paybuttonId: string, userId = USER): Promise<any> =>
  await request('POST', paybuttonId, { isEmailTrigger: true, emails: 'a@b.com' }, userId)
const activeTriggers = async (): Promise<number> =>
  await prisma.paybuttonTrigger.count({ where: { deletedAt: null, paybutton: { providerUserId: USER } } })

beforeAll(async () => {
  await clearPaybuttonsAndAddresses()
  await createUserProfile(USER)
  await createUserProfile(OTHER_USER)
  // Not a new account, which could have other restrictions
  await prisma.userProfile.updateMany({ where: { id: { in: [USER, OTHER_USER] } }, data: { createdAt: new Date(0) } })
  for (let i = 0; i < LIMIT + 2; i++) paybuttonIds.push((await createPaybuttonForUser(USER)).paybutton.id)
})

beforeEach(async () => {
  await prisma.paybuttonTrigger.deleteMany({ where: { paybutton: { providerUserId: USER } } })
  await prisma.userProfile.update({ where: { id: USER }, data: { proUntil: null } })
})

afterAll(async () => {
  await clearPaybuttonsAndAddresses()
  await prisma.userProfile.deleteMany({ where: { id: { in: [USER, OTHER_USER] } } })
})

describe('Limit of triggers per account', () => {
  it('is not exceeded by simultaneous requests', async () => {
    const responses = await Promise.all(paybuttonIds.map(async id => await create(id)))
    expect(responses.filter(r => r.statusCode === 200)).toHaveLength(LIMIT)
    const refused = responses.filter(r => r.statusCode !== 200)
    refused.forEach(r => expect(r._getJSONData()).toEqual(RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_ACCOUNT_400))
    expect(await activeTriggers()).toBe(LIMIT)
  })

  it('allows one trigger per type and button when requests are simultaneous', async () => {
    const responses = await Promise.all(Array(4).fill(paybuttonIds[0]).map(async id => await create(id)))
    expect(responses.filter(r => r.statusCode === 200)).toHaveLength(1)
    expect(await activeTriggers()).toBe(1)
  })

  it('allows one trigger per type for buttons sharing an address when requests are simultaneous', async () => {
    const address = `ecash:${exampleAddresses.ecash}`
    const sharing = [await createPaybuttonForUser(USER, [address]), await createPaybuttonForUser(USER, [address])]
    const responses = await Promise.all(sharing.map(async ({ paybutton }) => await create(paybutton.id)))
    expect(responses.filter(r => r.statusCode === 200)).toHaveLength(1)
    expect(await activeTriggers()).toBe(1)
  })

  it('does not count the triggers of other accounts', async () => {
    const { paybutton } = await createPaybuttonForUser(OTHER_USER)
    for (const id of paybuttonIds.slice(0, LIMIT)) await create(id)
    expect((await create(paybuttonIds[LIMIT])).statusCode).toBe(400)
    expect((await create(paybutton.id, OTHER_USER)).statusCode).toBe(200)
  })

  it('does not count deleted triggers', async () => {
    const triggers = []
    for (const id of paybuttonIds.slice(0, LIMIT)) triggers.push((await create(id))._getJSONData())
    expect((await create(paybuttonIds[LIMIT])).statusCode).toBe(400)
    expect((await request('DELETE', paybuttonIds[0], { triggerId: triggers[0].id })).statusCode).toBe(200)
    expect((await create(paybuttonIds[LIMIT])).statusCode).toBe(200)
  })

  it('does not apply to Pro accounts, whose triggers can still be edited once Pro ends', async () => {
    await prisma.userProfile.update({ where: { id: USER }, data: { proUntil: new Date(Date.now() + 60_000) } })
    const responses = await Promise.all(paybuttonIds.map(async id => await create(id)))
    expect(responses.map(r => r.statusCode)).toEqual(paybuttonIds.map(() => 200))

    await prisma.userProfile.update({ where: { id: USER }, data: { proUntil: null } })
    const edited = await request('POST', paybuttonIds[0], {
      isEmailTrigger: true, emails: 'new@b.com', currentTriggerId: responses[0]._getJSONData().id
    })
    expect(edited.statusCode).toBe(200)
    expect(await activeTriggers()).toBe(paybuttonIds.length)
  })
})
