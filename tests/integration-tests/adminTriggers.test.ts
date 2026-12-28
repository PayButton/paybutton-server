import supertokensNode from 'supertokens-node'
import prisma from 'prisma-local/clientInstance'
import adminTriggersEndpoint from 'pages/api/admin/triggers'
import triggersEndpoint from 'pages/api/paybutton/triggers/[id]'
import { RESPONSE_MESSAGES } from 'constants/index'
import * as mailer from 'constants/mail'
import { executeTriggersBatch } from 'services/triggerService'
import { clearPaybuttonsAndAddresses, createPaybuttonForUser, createUserProfile, exampleAddresses, testEndpoint } from 'tests/utils'

jest.mock('../../utils/setSession', () => ({ setSession: () => {} }))

const ADMIN = 'admin-triggers-admin'
const GOOD = 'admin-triggers-good'
const BAD = 'admin-triggers-bad'
const EMAILS: Record<string, string> = { [GOOD]: 'owner@good.example', [BAD]: 'owner@bad.example' }

const ids: Record<string, string> = {}
let badPaybuttonId: string

const get = async (query: any = {}, userId = ADMIN): Promise<any> =>
  await testEndpoint({ method: 'GET', query }, adminTriggersEndpoint, userId)
const post = async (body: any, userId = ADMIN): Promise<any> =>
  await testEndpoint({ method: 'POST', body }, adminTriggersEndpoint, userId)
const ownerRequest = async (method: 'POST' | 'DELETE', body: any): Promise<any> =>
  await testEndpoint({ method, body, query: { id: badPaybuttonId } }, triggersEndpoint, BAD)

const listed = async (query: any = {}): Promise<string[]> => {
  const res = await get(query)
  expect(res.statusCode).toBe(200)
  const { triggers, totalCount } = res._getJSONData()
  expect(totalCount).toBe(triggers.length)
  return triggers.map((t: any) => Object.keys(ids).find(name => ids[name] === t.id)).sort()
}

const sorted = async (sortBy: string, sortDesc: boolean, query: any = {}): Promise<string[]> => {
  const res = await get({ ...query, sortBy, sortDesc: String(sortDesc) })
  expect(res.statusCode).toBe(200)
  return res._getJSONData().triggers.map((t: any) => Object.keys(ids).find(name => ids[name] === t.id))
}

const createTrigger = async (name: string, paybuttonId: string, data: any): Promise<void> => {
  ids[name] = (await prisma.paybuttonTrigger.create({ data: { paybuttonId, postURL: '', postData: '', ...data } })).id
}

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(supertokensNode, 'getUser').mockImplementation(async (id) => ({ emails: [EMAILS[id]] }) as any)
  jest.spyOn(supertokensNode, 'getUsersNewestFirst').mockImplementation(async ({ query }) => ({
    users: Object.keys(EMAILS)
      .filter(id => EMAILS[id].startsWith(query?.email ?? '') || EMAILS[id].split('@')[1].startsWith(query?.email ?? ''))
      .map(id => ({ id }))
  }) as any)

  await clearPaybuttonsAndAddresses()
  await Promise.all([ADMIN, GOOD, BAD].map(createUserProfile))
  await prisma.userProfile.update({ where: { id: ADMIN }, data: { isAdmin: true } })
  const goodPaybuttonId = (await createPaybuttonForUser(GOOD)).paybutton.id
  badPaybuttonId = (await createPaybuttonForUser(BAD, [`ecash:${exampleAddresses.ecash}`])).paybutton.id
  await createTrigger('goodWebhook', goodPaybuttonId, { postURL: 'https://good.example/a_b', postData: '{}' })
  await createTrigger('internalWebhook', badPaybuttonId, { postURL: 'http://users-service:3567/axb', postData: '{}' })
  await createTrigger('badEmail', badPaybuttonId, { isEmailTrigger: true, emails: 'victim@other.example' })
  await createTrigger('deleted', badPaybuttonId, { postURL: 'http://localhost', deletedAt: new Date() })
  await prisma.triggerLog.createMany({
    data: [
      { triggerId: ids.internalWebhook, isError: false, actionType: 'PostData', data: '{}' },
      { triggerId: ids.internalWebhook, isError: true, actionType: 'PostData', data: '{"errorMessage":"blocked"}' }
    ]
  })
})

beforeEach(async () => {
  await prisma.paybuttonTrigger.updateMany({ data: { disabledAt: null } })
  await prisma.userProfile.updateMany({ data: { triggersDisabledAt: null } })
})

afterAll(async () => {
  await clearPaybuttonsAndAddresses()
  await prisma.userProfile.deleteMany({ where: { id: { in: [ADMIN, GOOD, BAD] } } })
  jest.restoreAllMocks()
})

describe('GET /api/admin/triggers', () => {
  it('is only available to admins', async () => {
    expect((await get({}, GOOD)).statusCode).toBe(403)
    expect((await post({ action: 'disable', target: 'triggers', triggerIds: [ids.goodWebhook] }, GOOD)).statusCode).toBe(403)
    expect(await listed()).toContain('goodWebhook')
  })

  it('lists triggers with their owner and last run, without deleted ones', async () => {
    expect(await listed()).toEqual(['badEmail', 'goodWebhook', 'internalWebhook'])
    const { triggers } = (await get())._getJSONData()
    expect(triggers.find((t: any) => t.id === ids.internalWebhook)).toMatchObject({
      destination: 'http://users-service:3567/axb',
      isDestinationBlocked: true,
      owner: { id: BAD, email: EMAILS[BAD] },
      lastRun: { isError: true, errorMessage: 'blocked' }
    })
  })

  it('filters', async () => {
    expect(await listed({ type: 'email' })).toEqual(['badEmail'])
    expect(await listed({ onlyBlockedDestinations: 'true' })).toEqual(['internalWebhook'])
    expect(await listed({ searchField: 'owner', search: '@bad.example' })).toEqual(['badEmail', 'internalWebhook'])
    expect(await listed({ searchField: 'owner', search: GOOD })).toEqual(['goodWebhook'])
    expect(await listed({ searchField: 'destination', search: 'victim@' })).toEqual(['badEmail'])
  })

  it('searches by any part of the target URL', async () => {
    expect(await listed({ searchField: 'destination', search: 'service:3567/a' })).toEqual(['internalWebhook'])
  })

  it('searches by button name, id or link', async () => {
    const { name } = await prisma.paybutton.findUniqueOrThrow({ where: { id: badPaybuttonId } })
    const searches = [name, name.slice(1), badPaybuttonId, `https://paybutton.org/button/${badPaybuttonId}?a=b`]
    for (const search of searches) {
      expect(await listed({ searchField: 'button', search })).toEqual(['badEmail', 'internalWebhook'])
    }
    expect(await listed({ searchField: 'button', search: 'https://paybutton.org/button/unknown' })).toEqual([])
  })

  it('does not match a button named after the id or link of another one', async () => {
    const link = `https://paybutton.org/button/${badPaybuttonId}`
    const { paybuttonId: id } = await prisma.paybuttonTrigger.findUniqueOrThrow({ where: { id: ids.goodWebhook } })
    const { name } = await prisma.paybutton.findUniqueOrThrow({ where: { id } })
    await prisma.paybutton.update({ where: { id }, data: { name: `Copy of ${link}` } })
    try {
      for (const search of [badPaybuttonId, link]) {
        expect(await listed({ searchField: 'button', search })).toEqual(['badEmail', 'internalWebhook'])
      }
    } finally {
      await prisma.paybutton.update({ where: { id }, data: { name } })
    }
  })

  it('does not treat a search as a pattern', async () => {
    expect(await listed({ searchField: 'destination', search: 'a_b' })).toEqual(['goodWebhook'])
    expect(await listed({ searchField: 'destination', search: '%' })).toEqual([])
  })

  it('paginates', async () => {
    const pages = await Promise.all([0, 1, 2].map(async page => (await get({ page, pageSize: 1 }))._getJSONData()))
    expect(pages.map(p => p.totalCount)).toEqual([3, 3, 3])
    expect(new Set(pages.map(p => p.triggers[0].id)).size).toBe(3)
  })

  it('sorts by the columns stored with the trigger, in both directions', async () => {
    expect(await sorted('destination', false)).toEqual(['internalWebhook', 'goodWebhook', 'badEmail'])
    expect(await sorted('destination', true)).toEqual(['badEmail', 'goodWebhook', 'internalWebhook'])

    const { triggers } = (await get({ sortBy: 'button', sortDesc: 'false' }))._getJSONData()
    const buttonNames: string[] = triggers.map((t: any) => t.buttonName)
    expect(buttonNames).toEqual([...buttonNames].sort())
    expect(new Set(buttonNames).size).toBe(2)
  })

  it('sorts email triggers by their emails, even if they have a URL too', async () => {
    await prisma.paybuttonTrigger.update({ where: { id: ids.badEmail }, data: { postURL: 'https://z.example' } })
    await createTrigger('otherEmail', badPaybuttonId, { isEmailTrigger: true, postURL: 'https://a.example', emails: 'z@other.example' })
    try {
      expect(await sorted('destination', false, { type: 'email' })).toEqual(['badEmail', 'otherEmail'])
      expect(await sorted('destination', true, { type: 'email' })).toEqual(['otherEmail', 'badEmail'])
    } finally {
      await prisma.paybuttonTrigger.delete({ where: { id: ids.otherEmail } })
      await prisma.paybuttonTrigger.update({ where: { id: ids.badEmail }, data: { postURL: '' } })
      delete ids.otherEmail // eslint-disable-line @typescript-eslint/no-dynamic-delete
    }
  })

  it('shows the owners that the triggers were sorted by, if looking one up fails once', async () => {
    jest.mocked(supertokensNode.getUser).mockRejectedValueOnce(new Error('down'))
    const { triggers } = (await get({ sortBy: 'owner', sortDesc: 'false' }))._getJSONData()
    const shown: string[] = triggers.map((t: any) => (t.owner.email ?? t.owner.id).toLowerCase())
    expect(shown).toEqual([...shown].sort())
  })

  it('sorts by status, keeping active triggers apart from disabled and blocked ones', async () => {
    await prisma.paybuttonTrigger.update({ where: { id: ids.badEmail }, data: { disabledAt: new Date() } })
    await prisma.userProfile.update({ where: { id: GOOD }, data: { triggersDisabledAt: new Date() } })
    expect(await sorted('status', false, { status: 'all' })).toEqual(['internalWebhook', 'badEmail', 'goodWebhook'])
    expect(await sorted('status', true, { status: 'all' })).toEqual(['goodWebhook', 'badEmail', 'internalWebhook'])
  })

  it('sorts by owner email', async () => {
    expect((await sorted('owner', false))[2]).toBe('goodWebhook')
    expect((await sorted('owner', true))[0]).toBe('goodWebhook')
  })

  it('sorts by last run, with the triggers that never ran at the end of the most recent first', async () => {
    await prisma.triggerLog.create({ data: { triggerId: ids.goodWebhook, isError: false, actionType: 'PostData', data: '{}' } })
    try {
      expect(await sorted('lastRun', true)).toEqual(['goodWebhook', 'internalWebhook', 'badEmail'])
      expect(await sorted('lastRun', false)).toEqual(['badEmail', 'internalWebhook', 'goodWebhook'])
    } finally {
      await prisma.triggerLog.deleteMany({ where: { triggerId: ids.goodWebhook } })
    }
  })

  it.each(['owner', 'destination', 'lastRun', 'status'])('paginates when sorted by %s, without repeating or skipping triggers', async (sortBy) => {
    const all = await sorted(sortBy, false)
    const pages = await Promise.all([0, 1, 2].map(async page => await sorted(sortBy, false, { page, pageSize: 1 })))
    expect(pages.flat()).toEqual(all)
    expect([...all].sort()).toEqual(['badEmail', 'goodWebhook', 'internalWebhook'])
  })

  it('applies the filters when sorting', async () => {
    expect(await sorted('lastRun', true, { type: 'webhook' })).toEqual(['internalWebhook', 'goodWebhook'])
    expect(await sorted('owner', false, { searchField: 'owner', search: '@good.example' })).toEqual(['goodWebhook'])
  })

  it.each([{ status: 'x' }, { type: 'x' }, { onlyBlockedDestinations: 'x' }, { search: ['a'] }, { pageSize: '101' }, { page: '-1' }, { sortBy: 'x' }, { sortDesc: 'x' }])(
    'rejects invalid input: %p', async (query) => {
      expect((await get(query)).statusCode).toBe(400)
    })

  it('rejects an owner search with more accounts than supertokens can return', async () => {
    jest.mocked(supertokensNode.getUsersNewestFirst).mockResolvedValueOnce({ users: Array(1000).fill({ id: GOOD }) } as any)
    expect((await get({ search: 'a' })).statusCode).toBe(400)
  })
})

describe('POST /api/admin/triggers', () => {
  const filters = { status: 'active', type: 'all', searchField: 'owner', search: 'bad.example', onlyBlockedDestinations: false }

  it('disables and re-enables the given triggers only', async () => {
    const res = await post({ action: 'disable', target: 'triggers', triggerIds: [ids.internalWebhook] })
    expect(res._getJSONData()).toEqual({ count: 1 })
    expect(await listed()).toEqual(['badEmail', 'goodWebhook'])
    expect(await listed({ status: 'disabled' })).toEqual(['internalWebhook'])

    await post({ action: 'enable', target: 'triggers', triggerIds: [ids.internalWebhook] })
    expect(await listed({ status: 'disabled' })).toEqual([])
  })

  it('disables every trigger matching the filters', async () => {
    const res = await post({ action: 'disable', target: 'triggers', filters, expectedCount: 2 })
    expect(res._getJSONData()).toEqual({ count: 2 })
    expect(await listed()).toEqual(['goodWebhook'])
  })

  it('changes nothing if the matching triggers are not the ones confirmed', async () => {
    const res = await post({ action: 'disable', target: 'triggers', filters, expectedCount: 1 })
    expect(res.statusCode).toBe(409)
    expect(await listed({ status: 'disabled' })).toEqual([])
  })

  it('blocks accounts, keeping individually disabled triggers disabled once unblocked', async () => {
    await post({ action: 'disable', target: 'triggers', triggerIds: [ids.internalWebhook] })
    const res = await post({ action: 'disable', target: 'accounts', triggerIds: [ids.internalWebhook, ids.badEmail] })
    expect(res._getJSONData()).toEqual({ count: 1 })
    expect(await listed()).toEqual(['goodWebhook'])

    await post({ action: 'enable', target: 'accounts', triggerIds: [ids.badEmail] })
    expect(await listed({ status: 'disabled' })).toEqual(['internalWebhook'])
  })

  it.each([
    {},
    { action: 'disable', target: 'triggers' },
    { action: 'disable', target: 'triggers', triggerIds: [] },
    { action: 'disable', target: 'triggers', filters },
    { action: 'disable', target: 'triggers', filters: { ...filters, status: 'x' }, expectedCount: 3 },
    { action: 'delete', target: 'triggers', triggerIds: ['x'] },
    { action: 'disable', target: 'triggers', triggerIds: ['x'], filters, expectedCount: 1 }
  ])('rejects invalid input: %p', async (body) => {
    expect((await post(body)).statusCode).toBe(400)
  })
})

describe('Owner of a disabled trigger', () => {
  it('cannot edit or delete it', async () => {
    await post({ action: 'disable', target: 'triggers', triggerIds: [ids.badEmail] })
    const edit = await ownerRequest('POST', { isEmailTrigger: true, emails: 'a@b.com', currentTriggerId: ids.badEmail })
    const clear = await ownerRequest('DELETE', { triggerId: ids.badEmail })
    for (const res of [edit, clear]) {
      expect(res.statusCode).toBe(403)
      expect(res._getJSONData()).toEqual(RESPONSE_MESSAGES.TRIGGER_DISABLED_403)
    }
    expect(await listed({ status: 'disabled' })).toEqual(['badEmail'])
  })

  it('cannot create new ones if the account is blocked', async () => {
    await post({ action: 'disable', target: 'accounts', triggerIds: [ids.badEmail] })
    const res = await ownerRequest('POST', { isEmailTrigger: true, emails: 'a@b.com' })
    expect(res.statusCode).toBe(403)
    expect(res._getJSONData()).toEqual(RESPONSE_MESSAGES.USER_TRIGGERS_DISABLED_403)
  })
})

describe('Disabled triggers', () => {
  it('do not run', async () => {
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['victim@other.example'], response: 'OK' })
    jest.spyOn(mailer, 'getMailerTransporter').mockReturnValue({ sendMail } as any)
    const { addresses } = await prisma.paybutton.findUniqueOrThrow({
      where: { id: badPaybuttonId }, include: { addresses: { include: { address: true } } }
    })
    const address = addresses[0].address.address
    const run = async (): Promise<void> => await executeTriggersBatch([{
      address,
      messageType: 'NewTx',
      txs: [{ hash: 'h', amount: '1', address, timestamp: 1700000000, paymentId: '', message: '', rawMessage: '', inputAddresses: [], outputAddresses: [], prices: [] }]
    } as any], 1)

    await post({ action: 'disable', target: 'triggers', triggerIds: [ids.badEmail] })
    await run()
    await post({ action: 'enable', target: 'triggers', triggerIds: [ids.badEmail] })
    await post({ action: 'disable', target: 'accounts', triggerIds: [ids.badEmail] })
    await run()
    expect(sendMail).not.toHaveBeenCalled()

    await post({ action: 'enable', target: 'accounts', triggerIds: [ids.badEmail] })
    await run()
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
})
