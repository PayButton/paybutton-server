import prisma from 'prisma-local/clientInstance'
import config from 'config'
import triggersEndpoint from 'pages/api/paybutton/triggers/[id]'
import { RESPONSE_MESSAGES } from 'constants/index'
import { clearPaybuttonsAndAddresses, createPaybuttonForUser, createUserProfile, testEndpoint } from 'tests/utils'

jest.mock('../../utils/setSession', () => ({ setSession: () => {} }))

const USER = 'trigger-limit-user'
const LIMIT = config.proSettings.standardTriggersLimit
const paybuttonIds: string[] = []

const request = async (method: 'POST' | 'DELETE', paybuttonId: string, body: any): Promise<any> =>
  await testEndpoint({ method, body, query: { id: paybuttonId } }, triggersEndpoint, USER)
const create = async (paybuttonId: string): Promise<any> =>
  await request('POST', paybuttonId, { isEmailTrigger: true, emails: 'a@b.com' })
const activeTriggers = async (): Promise<number> =>
  await prisma.paybuttonTrigger.count({ where: { deletedAt: null, paybutton: { providerUserId: USER } } })

beforeAll(async () => {
  await clearPaybuttonsAndAddresses()
  await createUserProfile(USER)
  // Not a new account, which could have other restrictions
  await prisma.userProfile.update({ where: { id: USER }, data: { createdAt: new Date(0) } })
  for (let i = 0; i < LIMIT + 2; i++) paybuttonIds.push((await createPaybuttonForUser(USER)).paybutton.id)
})

beforeEach(async () => {
  await prisma.paybuttonTrigger.deleteMany({ where: { paybutton: { providerUserId: USER } } })
  await prisma.userProfile.update({ where: { id: USER }, data: { proUntil: null } })
})

afterAll(async () => {
  await clearPaybuttonsAndAddresses()
  await prisma.userProfile.delete({ where: { id: USER } })
})

describe('Limit of triggers per account', () => {
  it('is not exceeded by simultaneous requests', async () => {
    const responses = await Promise.all(paybuttonIds.map(create))
    expect(responses.filter(r => r.statusCode === 200)).toHaveLength(LIMIT)
    const refused = responses.filter(r => r.statusCode !== 200)
    refused.forEach(r => expect(r._getJSONData()).toEqual(RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_ACCOUNT_400))
    expect(await activeTriggers()).toBe(LIMIT)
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
    const responses = await Promise.all(paybuttonIds.map(create))
    expect(responses.map(r => r.statusCode)).toEqual(paybuttonIds.map(() => 200))

    await prisma.userProfile.update({ where: { id: USER }, data: { proUntil: null } })
    const edited = await request('POST', paybuttonIds[0], {
      isEmailTrigger: true, emails: 'new@b.com', currentTriggerId: responses[0]._getJSONData().id
    })
    expect(edited.statusCode).toBe(200)
    expect(await activeTriggers()).toBe(paybuttonIds.length)
  })
})
