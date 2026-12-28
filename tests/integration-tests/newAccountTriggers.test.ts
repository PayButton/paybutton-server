import prisma from 'prisma-local/clientInstance'
import triggersEndpoint from 'pages/api/paybutton/triggers/[id]'
import { NEW_ACCOUNT_TRIGGER_DELAY_MS, RESPONSE_MESSAGES } from 'constants/index'
import { clearPaybuttonsAndAddresses, createPaybuttonForUser, createUserProfile, testEndpoint } from 'tests/utils'

jest.mock('../../utils/setSession', () => ({ setSession: () => {} }))

const USER = 'new-account-triggers-user'
let paybuttonId: string

const create = async (): Promise<any> => await testEndpoint({
  method: 'POST', body: { isEmailTrigger: true, emails: 'a@b.com' }, query: { id: paybuttonId }
}, triggersEndpoint, USER)

beforeAll(async () => {
  await clearPaybuttonsAndAddresses()
  await createUserProfile(USER)
  paybuttonId = (await createPaybuttonForUser(USER)).paybutton.id
})

afterAll(async () => {
  await clearPaybuttonsAndAddresses()
  await prisma.userProfile.delete({ where: { id: USER } })
})

it('Accounts can only create triggers a day after signing up', async () => {
  const early = await create()
  expect(early.statusCode).toBe(403)
  expect(early._getJSONData()).toEqual(RESPONSE_MESSAGES.NEW_ACCOUNT_TRIGGERS_403)

  await prisma.userProfile.update({
    where: { id: USER },
    data: { createdAt: new Date(Date.now() - NEW_ACCOUNT_TRIGGER_DELAY_MS) }
  })
  expect((await create()).statusCode).toBe(200)
})
