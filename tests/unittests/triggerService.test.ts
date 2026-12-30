// FILE: tests/unittests/triggerService.test.ts

// --- Global mocks ---
import axios from 'axios'
import prisma from 'prisma-local/clientInstance'
import { prismaMock } from 'prisma-local/mockedClient'
import { Prisma, TriggerLog, UserProfile } from '@prisma/client'
import * as Mail from 'constants/mail'

// --- Module under test (import after mocks) ---
import {
  executeAddressTriggers,
  executeTriggersBatch,
  fetchTriggersForPaybuttonAddresses,
  fetchTriggerLogsForPaybutton,
  createTrigger,
  updateTrigger,
  deleteTrigger,
  TriggerLogActionType,
  isRetryablePostError,
  retryTriggerPost
} from 'services/triggerService'
import { enqueueTriggerPostRetry } from 'jobs/triggerPostRetryQueue'
import { NEW_ACCOUNT_TRIGGER_DELAY_MS, RESPONSE_MESSAGES, TRIGGER_POST_MAX_ATTEMPTS } from 'constants/index'

import { parseTriggerPostData } from 'utils/validators'
import { fetchPaybuttonById as fetchPaybuttonByIdMock, fetchPaybuttonWithTriggers as fetchPaybuttonWithTriggersMock } from 'services/paybuttonService'
import { fetchNearestPricesForNetworkAndTimestamp, fetchPricesForNetworkAndTimestamp } from 'services/priceService'

jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn() }
}))

jest.mock('config', () => ({
  __esModule: true,
  default: {
    triggerPOSTTimeout: 3000,
    proSettings: {
      standardDailyEmailLimit: 5,
      proDailyEmailLimit: 100,
      standardDailyPostLimit: 5,
      proDailyPostLimit: 100,
      standardTriggersLimit: 5,
      proTriggersLimit: Infinity
    },
    networkBlockchainURLs: { ecash: ['https://xec.paybutton.org'], bitcoincash: ['https://bch.paybutton.org'] },
    wsBaseURL: 'localhost:5000'
  }
}))

jest.mock('services/networkService', () => ({
  __esModule: true,
  getNetworkIdFromSlug: jest.fn((slug: string) => (slug === 'ecash' ? 1 : 2)),
  getNetworkFromSlug: jest.fn(async (slug: string) => ({ id: slug === 'ecash' ? 1 : 2, slug } as any))
}))

jest.mock('services/chronikService', () => ({
  __esModule: true,
  multiBlockchainClient: {
    waitForStart: jest.fn(async () => {}),
    getUrls: jest.fn(() => ({ ecash: [], bitcoincash: [] })),
    getAllSubscribedAddresses: jest.fn(() => ({ ecash: [], bitcoincash: [] })),
    subscribeAddresses: jest.fn(async () => {}),
    syncAddresses: jest.fn(async () => ({ failedAddressesWithErrors: {}, successfulAddressesWithCount: {} })),
    getTransactionDetails: jest.fn(async () => ({ hash: '', version: 0, block: { hash: '', height: 0, timestamp: '0' }, inputs: [], outputs: [] })),
    getLastBlockTimestamp: jest.fn(async () => 0),
    getBalance: jest.fn(async () => 0n),
    syncAndSubscribeAddresses: jest.fn(async () => ({ failedAddressesWithErrors: {}, successfulAddressesWithCount: {} }))
  }
}))

// Mock paybuttonService to inject fixtures
jest.mock('services/paybuttonService', () => ({
  __esModule: true,
  fetchPaybuttonById: jest.fn(),
  fetchPaybuttonWithTriggers: jest.fn()
}))

jest.mock('constants/mail', () => ({
  __esModule: true,
  MAIL_FROM: 'test@paybutton',
  MAIL_SUBJECT: 'Payment received',
  MAIL_HTML_REPLACER: jest.fn((o: { txId: string }) => `<b>${o.txId}</b>`),
  getMailerTransporter: jest.fn(() => ({ sendMail: jest.fn(async () => ({ accepted: ['to@x.com'], response: '250 OK' })) }))
}))

jest.mock('utils/index', () => ({
  __esModule: true,
  sortByAmountDesc: jest.requireActual('utils/index').sortByAmountDesc,
  runAsyncInBatches: jest.fn(async (_name: string, runners: Array<() => Promise<void>>, _concurrency: number) => {
    for (const r of runners) { await r() }
  })
}))

jest.mock('jobs/triggerPostRetryQueue', () => ({
  __esModule: true,
  enqueueTriggerPostRetry: jest.fn(async () => {})
}))

jest.mock('services/priceService', () => ({
  ...jest.requireActual('services/priceService'),
  fetchPricesForNetworkAndTimestamp: jest.fn(),
  fetchNearestPricesForNetworkAndTimestamp: jest.fn()
}))

// Keep original parseTriggerPostData behavior by default
jest.mock('utils/validators', () => {
  const original = jest.requireActual('utils/validators')
  return { ...original, parseTriggerPostData: jest.fn(original.parseTriggerPostData) }
})

// --- Shortcuts ---
const mockedAxios = axios as jest.Mocked<typeof axios>
const mockedParse = parseTriggerPostData as jest.MockedFunction<typeof parseTriggerPostData>
const now = new Date('2025-01-01T00:00:00Z')

// --- Helpers ---
const makeUser = (over: Partial<UserProfile> = {}): UserProfile => ({
  id: over.id ?? 'user-1',
  createdAt: over.createdAt ?? now,
  updatedAt: over.updatedAt ?? now,
  isAdmin: over.isAdmin ?? null,
  publicKey: over.publicKey ?? '',
  lastSentVerificationEmailAt: over.lastSentVerificationEmailAt ?? null,
  preferredCurrencyId: over.preferredCurrencyId ?? 1,
  preferredTimezone: over.preferredTimezone ?? '',
  proUntil: over.proUntil ?? null,
  csvRowCollapsing: over.csvRowCollapsing ?? true,
  organizationId: over.organizationId ?? null,
  emailCredits: over.emailCredits ?? 5,
  postCredits: over.postCredits ?? 5,
  triggerCreditsResetAt: over.triggerCreditsResetAt ?? null
})

const primaryAddr = 'ecash:qprimary'
const otherAddr1 = 'ecash:qother1'
const otherAddr2 = 'ecash:qother2'

// --- Wire prismaMock to prisma instance ---
beforeEach((): void => {
  jest.clearAllMocks()
  prisma.paybuttonTrigger.findMany = prismaMock.paybuttonTrigger.findMany
  prisma.paybuttonTrigger.findUnique = prismaMock.paybuttonTrigger.findUnique
  prisma.paybuttonTrigger.update = prismaMock.paybuttonTrigger.update
  prisma.paybuttonTrigger.updateMany = prismaMock.paybuttonTrigger.updateMany
  prisma.paybuttonTrigger.create = prismaMock.paybuttonTrigger.create
  prisma.paybuttonTrigger.findFirst = prismaMock.paybuttonTrigger.findFirst
  prismaMock.paybuttonTrigger.findFirst.mockResolvedValue(null)
  prisma.paybuttonTrigger.count = prismaMock.paybuttonTrigger.count
  prisma.$queryRaw = prismaMock.$queryRaw
  prismaMock.paybuttonTrigger.updateMany.mockResolvedValue({ count: 1 } as any)
  prisma.triggerLog.createMany = prismaMock.triggerLog.createMany
  prisma.triggerLog.create = prismaMock.triggerLog.create
  prisma.triggerLog.count = prismaMock.triggerLog.count
  prisma.triggerLog.findMany = prismaMock.triggerLog.findMany
  prisma.paybutton.findFirstOrThrow = prismaMock.paybutton.findFirstOrThrow
  prisma.paybutton.findUniqueOrThrow = prismaMock.paybutton.findUniqueOrThrow
  prisma.userProfile.findMany = prismaMock.userProfile.findMany
  prisma.userProfile.update = prismaMock.userProfile.update
  prisma.userProfile.updateMany = prismaMock.userProfile.updateMany
  prisma.userProfile.findUnique = prismaMock.userProfile.findUnique
  prisma.userProfile.findUniqueOrThrow = prismaMock.userProfile.findUniqueOrThrow
  prisma.$transaction = prismaMock.$transaction

  // Execute callback directly (no unnecessary await)
  prismaMock.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => {
    return fn(prisma as any) as any
  })

  process.env.DONT_EXECUTE_TRIGGERS = ''
})

// ------------------------------
// parseTriggerPostData basics
// ------------------------------
describe('parseTriggerPostData replacement basics', () => {
  it('keeps primary output address index 0 and amounts', () => {
    const params = {
      amount: new Prisma.Decimal(12),
      currency: 'XEC',
      timestamp: 123,
      txId: 'txid',
      buttonName: 'btn',
      address: primaryAddr,
      opReturn: { message: '', paymentId: '', rawMessage: '' },
      inputAddresses: [{ address: 'ecash:qinput', amount: new Prisma.Decimal(1) }],
      outputAddresses: [
        { address: primaryAddr, amount: new Prisma.Decimal(5) },
        { address: otherAddr1, amount: new Prisma.Decimal(7) }
      ],
      value: '0.0002'
    }
    const result = parseTriggerPostData({
      userId: 'user-1',
      postData: '{"addr": <address>, "outs": <outputAddresses>}',
      postDataParameters: params
    })
    expect(result.addr).toBe(primaryAddr)
    expect(result.outs[0].address).toBe(primaryAddr)
    result.outs.forEach((o: { amount: unknown }) => expect(o.amount).toBeDefined())
  })
})

// ------------------------------
// fetchTriggersForPaybuttonAddresses
// ------------------------------
describe('fetchTriggersForPaybuttonAddresses respects deletedAt=null', () => {
  it('returns only non-deleted triggers', async () => {
    ;(fetchPaybuttonByIdMock as jest.Mock).mockResolvedValue({
      id: 'pb-1',
      providerUserId: 'user-1',
      addresses: [{ address: { address: primaryAddr } }, { address: { address: otherAddr1 } }]
    })

    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([
      { id: 't1', isEmailTrigger: false, deletedAt: null, paybutton: { addresses: [{ address: { address: primaryAddr } }], providerUserId: 'user-1' } },
      { id: 't2', isEmailTrigger: true, deletedAt: null, paybutton: { addresses: [{ address: { address: otherAddr1 } }], providerUserId: 'user-1' } }
    ] as any)

    const rows = await fetchTriggersForPaybuttonAddresses('pb-1')
    expect(rows.map(r => r.id)).toEqual(['t1', 't2'])
    expect(prismaMock.paybuttonTrigger.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null })
      })
    )
  })
})

// ------------------------------
// create/update/delete (soft-delete)
// ------------------------------
describe('create/update/delete trigger (soft-delete path)', () => {
  const paybutton = {
    id: 'pb-1',
    providerUserId: 'user-1',
    triggers: [
      { id: 'tp1', isEmailTrigger: false, deletedAt: null }
    ]
  }

  beforeEach((): void => {
    prismaMock.paybutton.findUniqueOrThrow.mockResolvedValue(paybutton as any)
    prismaMock.paybutton.findFirstOrThrow.mockResolvedValue(paybutton as any)
    ;(fetchPaybuttonWithTriggersMock as jest.Mock).mockResolvedValue(paybutton)
    ;(fetchPaybuttonByIdMock as jest.Mock).mockResolvedValue({
      id: 'pb-1',
      providerUserId: 'user-1',
      addresses: [{ address: { address: primaryAddr } }],
      triggers: paybutton.triggers
    })
  })

  it('createTrigger rejects duplicate active kind in same paybutton', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([{ id: 'addr-post', isEmailTrigger: false, deletedAt: null }] as any)
    await expect(
      createTrigger('pb-1', { userId: 'user-1', isEmailTrigger: false, postURL: 'https://x.example.com', postData: '{}' })
    ).rejects.toThrow()
  })

  it('createTrigger allows email trigger when only post exists', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([] as any)
    prismaMock.paybuttonTrigger.create.mockResolvedValue({ id: 'new', isEmailTrigger: true } as any)
    prismaMock.userProfile.findUniqueOrThrow.mockResolvedValue({ proUntil: null } as any)
    prismaMock.paybuttonTrigger.count.mockResolvedValue(1)
    prismaMock.userProfile.findUnique.mockResolvedValue({ createdAt: new Date(0), proUntil: null } as any)
    const row = await createTrigger('pb-1', { userId: 'user-1', isEmailTrigger: true, emails: 'to@x.com' })
    expect(row.id).toBe('new')
    expect(prismaMock.paybuttonTrigger.create).toHaveBeenCalled()
  })

  it('createTrigger refuses triggers over the account limit', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([] as any)
    prismaMock.userProfile.findUnique.mockResolvedValue({ createdAt: new Date(0), proUntil: null } as any)
    prismaMock.userProfile.findUniqueOrThrow.mockResolvedValue({ proUntil: null } as any)
    prismaMock.paybuttonTrigger.count.mockResolvedValue(5)
    await expect(
      createTrigger('pb-1', { userId: 'user-1', isEmailTrigger: true, emails: 'to@x.com' })
    ).rejects.toThrow(RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_ACCOUNT_400.message)
    expect(prismaMock.paybuttonTrigger.create).not.toHaveBeenCalled()
  })

  it('createTrigger refuses triggers of new accounts, unless they are Pro', async () => {
    const createdAt = new Date(Date.now() - NEW_ACCOUNT_TRIGGER_DELAY_MS + 60_000)
    const input = { userId: 'user-1', isEmailTrigger: true, emails: 'to@x.com' }
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([] as any)
    prismaMock.paybuttonTrigger.create.mockResolvedValue({ id: 'new' } as any)

    prismaMock.userProfile.findUniqueOrThrow.mockResolvedValue({ proUntil: null } as any)
    prismaMock.paybuttonTrigger.count.mockResolvedValue(0)
    prismaMock.userProfile.findUnique.mockResolvedValue({ createdAt, proUntil: null } as any)
    await expect(createTrigger('pb-1', input)).rejects.toThrow(RESPONSE_MESSAGES.NEW_ACCOUNT_TRIGGERS_403.message)
    expect(prismaMock.paybuttonTrigger.create).not.toHaveBeenCalled()

    prismaMock.userProfile.findUnique.mockResolvedValue({ createdAt, proUntil: new Date(Date.now() + 60_000) } as any)
    expect((await createTrigger('pb-1', input)).id).toBe('new')
  })

  it('updateTrigger -> empty params performs soft-delete', async () => {
    ;(paybutton.triggers as any).push({ id: 'e1', isEmailTrigger: true, deletedAt: null })
    prismaMock.paybuttonTrigger.update.mockResolvedValue({ id: 'e1', deletedAt: now } as any)
    const ret = await updateTrigger('pb-1', {
      userId: 'user-1',
      triggerId: 'e1',
      isEmailTrigger: true,
      emails: ''
    })
    expect(ret.deletedAt).toEqual(now)
    expect(prismaMock.paybuttonTrigger.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { deletedAt: expect.any(Date) } })
    )
  })

  it('deleteTrigger sets deletedAt, not hard-deletes', async () => {
    ;(paybutton.triggers as any).push({ id: 'tp1', isEmailTrigger: false, deletedAt: null })
    prismaMock.paybuttonTrigger.update.mockResolvedValue({ id: 'tp1', deletedAt: now } as any)
    const ret = await deleteTrigger('pb-1', { userId: 'user-1', triggerId: 'tp1' })
    expect(ret.deletedAt).toEqual(now)
  })

  it('validateTriggerForPaybutton blocks cross-user modification', async () => {
    ;(fetchPaybuttonWithTriggersMock as jest.Mock).mockResolvedValue({ ...paybutton, providerUserId: 'another' })
    await expect(
      createTrigger('pb-1', { userId: 'user-1', isEmailTrigger: true, emails: 'to@x.com' })
    ).rejects.toThrow()
  })
})

// ------------------------------
// fetchTriggerLogsForPaybutton
// ------------------------------
const makeLog = (over: Partial<TriggerLog> = {}): TriggerLog => ({
  id: over.id ?? 1,
  data: over.data ?? '{}',
  createdAt: over.createdAt ?? now,
  updatedAt: over.updatedAt ?? now,
  triggerId: over.triggerId ?? 'trig_1',
  isError: over.isError ?? false,
  actionType: over.actionType ?? ('PostData' as TriggerLogActionType),
  attempt: over.attempt ?? 1
})

describe('fetchTriggerLogsForPaybutton basic paging/sorting', () => {
  it('paginates/sorts and mirrors where into count', async () => {
    const rows = [makeLog({ id: 1 }), makeLog({ id: 2 })]
    prismaMock.triggerLog.findMany.mockResolvedValue(rows)
    prismaMock.triggerLog.count.mockResolvedValue(2)

    const result = await fetchTriggerLogsForPaybutton({
      paybuttonId: 'pb1', page: 0, pageSize: 10, orderBy: 'createdAt', orderDesc: true, actionType: 'PostData'
    })
    expect(result).toEqual({ data: rows, totalCount: 2 })
    const findArgs = prismaMock.triggerLog.findMany.mock.calls[0][0] as { where: unknown }
    const countArgs = prismaMock.triggerLog.count.mock.calls[0][0] as { where: unknown }
    expect(countArgs).toEqual(expect.objectContaining({ where: findArgs.where }))
  })

  it('omits actionType when not provided', async () => {
    prismaMock.triggerLog.findMany.mockResolvedValue([makeLog()])
    prismaMock.triggerLog.count.mockResolvedValue(1)
    await fetchTriggerLogsForPaybutton({
      paybuttonId: 'pbX', page: 0, pageSize: 10, orderBy: 'id', orderDesc: true
    } as any)
    const where = (prismaMock.triggerLog.findMany.mock.calls[0][0] as any).where
    expect(where.actionType).toBeUndefined()
  })
})

// ------------------------------
// executeAddressTriggers end-to-end
// ------------------------------
describe('executeAddressTriggers end-to-end (soft-deleted triggers ignored)', () => {
  const userA = makeUser({ id: 'userA', emailCredits: 1, postCredits: 1 })
  const userB = makeUser({ id: 'userB', emailCredits: 2, postCredits: 1 })

  const tPostA = {
    id: 't-post-A',
    isEmailTrigger: false,
    deletedAt: null,
    postURL: 'https://post.example.com/a',
    postData: '{"address": <address>, "outputAddresses": <outputAddresses>}',
    paybutton: { name: 'PB A', providerUserId: 'userA', user: userA, addresses: [{ address: { address: primaryAddr } }] }
  }
  const tEmailA = {
    id: 't-mail-A',
    isEmailTrigger: true,
    deletedAt: null,
    emails: 'to@a.com',
    paybutton: { name: 'PB A', providerUserId: 'userA', user: userA, addresses: [{ address: { address: primaryAddr } }] }
  }
  const tPostBDeleted = {
    id: 't-post-B-del',
    isEmailTrigger: false,
    deletedAt: new Date(),
    postURL: 'https://post.example.com/b',
    postData: '{"address": <address>}',
    paybutton: { name: 'PB B', providerUserId: 'userB', user: userB, addresses: [{ address: { address: primaryAddr } }] }
  }
  const tPostB = {
    id: 't-post-B',
    isEmailTrigger: false,
    deletedAt: null,
    postURL: 'https://post.example.com/b',
    postData: '{"address": <address>}',
    paybutton: { name: 'PB B', providerUserId: 'userB', user: userB, addresses: [{ address: { address: primaryAddr } }] }
  }

  const txItem = {
    hash: 'h1',
    amount: new Prisma.Decimal(1),
    paymentId: '',
    confirmed: true,
    message: '',
    timestamp: 1700000000,
    address: primaryAddr,
    rawMessage: '',
    inputAddresses: [{ address: 'ecash:qinp', amount: new Prisma.Decimal(1) }],
    outputAddresses: [
      { address: primaryAddr, amount: new Prisma.Decimal(3) },
      { address: otherAddr1, amount: new Prisma.Decimal(2) },
      { address: otherAddr2, amount: new Prisma.Decimal(4) }
    ],
    prices: [
      { price: { value: new Prisma.Decimal('0.5'), quoteId: 1 } },
      { price: { value: new Prisma.Decimal('0.6'), quoteId: 2 } }
    ]
  }

  beforeEach((): void => {
    // reset transport/mocks and credits for each test
    ;(Mail.getMailerTransporter as jest.Mock).mockReturnValue({ sendMail: jest.fn(async () => ({ accepted: ['to@a.com'], response: '250 OK' })) })

    ;(tPostA as any).paybutton.user = makeUser({ id: 'userA', emailCredits: 1, postCredits: 1 })
    ;(tEmailA as any).paybutton.user = makeUser({ id: 'userA', emailCredits: 1, postCredits: 1 })

    mockedAxios.post.mockResolvedValue({ status: 200, data: 'ok' })
    mockedParse.mockImplementation((args: { postData: string }) => {
      const replaced = args.postData
        .replace('<address>', '"' + primaryAddr + '"')
        .replace('<outputAddresses>', JSON.stringify(txItem.outputAddresses))
      return JSON.parse(replaced)
    })
    prismaMock.triggerLog.createMany.mockResolvedValue({ count: 0 } as any)
    prismaMock.userProfile.update.mockResolvedValue({} as any)
    prismaMock.userProfile.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }): Promise<UserProfile[]> => {
      const ids = args.where.id.in
      const currentUserA = (tPostA as any).paybutton.user as UserProfile
      return [currentUserA, userB].filter(u => ids.includes(u.id))
    })
  })

  it('skips deleted triggers, respects credits, writes logs in batches, decrements attempted', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([tPostA, tEmailA, tPostBDeleted, tPostB] as any)
    const broadcast = { address: primaryAddr, txs: [txItem] }
    await executeAddressTriggers(broadcast as any, 1)

    expect(mockedAxios.post).toHaveBeenCalledTimes(2)
    expect(prismaMock.triggerLog.createMany).toHaveBeenCalled()

    const updates = prismaMock.userProfile.update.mock.calls.map((c: any[]) => c[0])
    const updatesByUser: Record<string, unknown> = Object.fromEntries(updates.map((u: any) => [u.where.id, u.data]))
    expect(updatesByUser.userA).toMatchObject({ emailCredits: { decrement: 1 }, postCredits: { decrement: 1 } })
    expect(updatesByUser.userB).toMatchObject({ postCredits: { decrement: 1 } })
  })

  it('passes inputAddresses to the post data sorted by amount DESC', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([tPostB] as any)
    const inputs = [
      { address: 'ecash:qsmall', amount: new Prisma.Decimal(1) },
      { address: 'ecash:qbig', amount: new Prisma.Decimal(500) },
      { address: 'ecash:qmid', amount: new Prisma.Decimal('10.5') },
      { address: 'ecash:qmid2', amount: new Prisma.Decimal('10.5') }
    ]
    const broadcast = { address: primaryAddr, txs: [{ ...txItem, inputAddresses: inputs }] }
    mockedParse.mockClear()
    await executeAddressTriggers(broadcast as any, 1)

    expect(mockedParse).toHaveBeenCalled()
    const params = mockedParse.mock.calls[0][0].postDataParameters
    expect(params.inputAddresses?.map((i: { address: string }) => i.address))
      .toEqual(['ecash:qbig', 'ecash:qmid', 'ecash:qmid2', 'ecash:qsmall'])
    // the transaction itself is left untouched
    expect(inputs[0].address).toBe('ecash:qsmall')
  })

  it('out-of-credits appends error logs for overflow tasks', async () => {
    const userAZero = makeUser({ id: 'userA', emailCredits: 0, postCredits: 0 })
    ;(tPostA as any).paybutton.user = userAZero
    ;(tEmailA as any).paybutton.user = userAZero

    prismaMock.userProfile.findMany.mockResolvedValue([userAZero, userB])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([tPostA, tEmailA] as any)

    const broadcast = { address: primaryAddr, txs: [txItem] }
    await executeAddressTriggers(broadcast as any, 1)

    const flat = prismaMock.triggerLog.createMany.mock.calls.flatMap((c: any[]) => c[0].data as any[])
    const hasOOC = flat.some(r => {
      try {
        const d = JSON.parse(r.data)
        return d.errorName === 'USER_OUT_OF_POST_CREDITS' || d.errorName === 'USER_OUT_OF_EMAIL_CREDITS'
      } catch { return false }
    })
    expect(hasOOC).toBe(true)
  })

  it('handles transporter email failures but still logs and decrements attempted', async () => {
    ;(Mail.getMailerTransporter as jest.Mock).mockReturnValue({
      sendMail: jest.fn(async () => { throw Object.assign(new Error('SMTP down'), { name: 'SMTPError' }) })
    })

    ;(tEmailA as any).paybutton.user = makeUser({ id: 'userA', emailCredits: 1, postCredits: 1 })

    prismaMock.userProfile.findMany.mockResolvedValue([(tEmailA as any).paybutton.user])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([tEmailA] as any)

    const broadcast = { address: primaryAddr, txs: [txItem] }
    await executeAddressTriggers(broadcast as any, 1)

    const batches = prismaMock.triggerLog.createMany.mock.calls.map((c: any[]) => c[0].data as any[]).flat()
    const emailErr = batches.find(b => b.actionType === 'SendEmail' && b.isError === true)
    expect(emailErr).toBeTruthy()

    const upd = prismaMock.userProfile.update.mock.calls[0]?.[0] as any
    expect(upd.where.id).toBe('userA')
    // Cast to any to avoid union complaints (number | IntFieldUpdateOperationsInput)
    expect((upd.data.emailCredits).decrement).toBeGreaterThanOrEqual(0)
  })

  it('DONT_EXECUTE_TRIGGERS env short-circuits', async () => {
    process.env.DONT_EXECUTE_TRIGGERS = 'true'
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([tPostA] as any)
    const broadcast = { address: primaryAddr, txs: [txItem] }
    await executeAddressTriggers(broadcast as any, 1)
    expect(prismaMock.paybuttonTrigger.findMany).not.toHaveBeenCalled()
    expect(prismaMock.triggerLog.createMany).not.toHaveBeenCalled()
  })
})

// ------------------------------
// executeTriggersBatch mechanics
// ------------------------------
describe('executeTriggersBatch mechanics', () => {
  const user = makeUser({ id: 'u', emailCredits: 1, postCredits: 2 })
  const trigPost = {
    id: 'tP',
    isEmailTrigger: false,
    deletedAt: null,
    postURL: 'https://p.example.com',
    postData: '{"address": <address>}',
    paybutton: { name: 'PB', providerUserId: 'u', user, addresses: [{ address: { address: primaryAddr } }] }
  }
  const trigMail = {
    id: 'tM',
    isEmailTrigger: true,
    deletedAt: null,
    emails: 'to@x.com',
    paybutton: { name: 'PB', providerUserId: 'u', user, addresses: [{ address: { address: primaryAddr } }] }
  }
  const mkTx = (h: string): any => ({
    hash: h,
    amount: new Prisma.Decimal(1),
    paymentId: '',
    confirmed: true,
    message: '',
    timestamp: 1700000000,
    address: primaryAddr,
    rawMessage: '',
    inputAddresses: [],
    outputAddresses: [{ address: primaryAddr, amount: new Prisma.Decimal(1) }],
    prices: [
      { price: { value: new Prisma.Decimal('0.5'), quoteId: 1 } },
      { price: { value: new Prisma.Decimal('0.6'), quoteId: 2 } }
    ]
  })

  beforeEach((): void => {
    mockedParse.mockImplementation((args: { postData: string }) => JSON.parse(args.postData.replace('<address>', '"' + primaryAddr + '"')))
    mockedAxios.post.mockResolvedValue({ status: 200, data: 'ok' })
    prismaMock.triggerLog.createMany.mockResolvedValue({ count: 0 } as any)
    prismaMock.userProfile.findMany.mockResolvedValue([user])
    prismaMock.userProfile.update.mockResolvedValue({} as any)
  })

  it('attempts up to credits, not only successes', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost, trigPost, trigMail] as any)
    const broadcasts = [
      { address: primaryAddr, txs: [mkTx('h1')] },
      { address: primaryAddr, txs: [mkTx('h2')] }
    ]
    await executeTriggersBatch(broadcasts as any, 1)

    const updates = prismaMock.userProfile.update.mock.calls
    expect(updates.length).toBe(1)
    const dataAny = updates[0][0].data as any
    expect(dataAny.postCredits.decrement).toBe(2)
    expect(dataAny.emailCredits.decrement).toBe(1)
  })

  it('refills stale daily credits before running and uses the current balances', async () => {
    // the user loaded with the trigger has 0 credits, but the refreshed balance has 2
    const staleUser = makeUser({ id: 'u', emailCredits: 0, postCredits: 0 })
    const trig = { ...trigPost, paybutton: { ...trigPost.paybutton, user: staleUser } }
    prismaMock.userProfile.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.userProfile.findMany.mockResolvedValue([{ ...staleUser, postCredits: 2 }])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trig, trig] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx('h1')] }] as any, 1)

    expect(prismaMock.userProfile.updateMany).toHaveBeenCalledTimes(2)
    for (const call of prismaMock.userProfile.updateMany.mock.calls) {
      expect(JSON.stringify(call[0].where)).toContain('"in":["u"]')
    }
    expect(mockedAxios.post).toHaveBeenCalledTimes(2)
    const upd = prismaMock.userProfile.update.mock.calls[0][0] as any
    expect(upd.data.postCredits.decrement).toBe(2)
  })

  it('still runs triggers with the loaded credits if refreshing them fails', async () => {
    prismaMock.userProfile.updateMany.mockRejectedValueOnce(new Error('db down'))
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx('h1')] }] as any, 1)

    expect(mockedAxios.post).toHaveBeenCalledTimes(1)
  })

  it('credit decrement tx failure does not break logs', async () => {
    prismaMock.userProfile.findMany.mockResolvedValue([user])
    prismaMock.$transaction.mockImplementationOnce(() => { throw new Error('tx failure') })
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx('h1')] }] as any, 1)
    expect(prismaMock.triggerLog.createMany).toHaveBeenCalled()
  })
  it('logs out-of-credits when attempts==limit but accepted<limit (failed attempts)', async () => {
    // usuário com 1 crédito de POST; 3 tasks na fila; a 1ª falha
    const u2 = makeUser({ id: 'u2', emailCredits: 0, postCredits: 1 })

    // triggers (todos POST) para o mesmo user
    const trigA = {
      id: 'tA',
      isEmailTrigger: false,
      deletedAt: null,
      postURL: 'https://p.example.com/a',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'u2', user: u2, addresses: [{ address: { address: primaryAddr } }] }
    }
    const trigB = {
      id: 'tB',
      isEmailTrigger: false,
      deletedAt: null,
      postURL: 'https://p.example.com/b',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'u2', user: u2, addresses: [{ address: { address: primaryAddr } }] }
    }
    const trigC = {
      id: 'tC',
      isEmailTrigger: false,
      deletedAt: null,
      postURL: 'https://p.example.com/c',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'u2', user: u2, addresses: [{ address: { address: primaryAddr } }] }
    }

    // parse ok pra todos
    mockedParse.mockImplementation((args: { postData: string }) =>
      JSON.parse(args.postData.replace('<address>', '"' + primaryAddr + '"'))
    )

    // 1º attempt falha; os demais nem serão tentados por falta de créditos
    mockedAxios.post.mockRejectedValueOnce(new Error('boom'))
    mockedAxios.post.mockResolvedValue({ status: 200, data: 'ok' })

    prismaMock.userProfile.findMany.mockResolvedValue([u2])
    prismaMock.userProfile.update.mockResolvedValue({} as any)
    prismaMock.triggerLog.createMany.mockResolvedValue({ count: 0 } as any)
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigA, trigB, trigC] as any)

    const mkTx = (h: string): any => ({
      hash: h,
      amount: new Prisma.Decimal(1),
      paymentId: '',
      confirmed: true,
      message: '',
      timestamp: 1700000000,
      address: primaryAddr,
      rawMessage: '',
      inputAddresses: [],
      outputAddresses: [{ address: primaryAddr, amount: new Prisma.Decimal(1) }],
      prices: [
        { price: { value: new Prisma.Decimal('0.5'), quoteId: 1 } },
        { price: { value: new Prisma.Decimal('0.6'), quoteId: 2 } }
      ]
    })

    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx('hX')] }] as any, 1)

    // Deve haver logs "out of credits" pros itens que ficaram na fila
    const logs = prismaMock.triggerLog.createMany.mock.calls.flatMap((c: any[]) => c[0].data as any[])
    const ooc = logs.filter(
      (l: any) =>
        l.actionType === 'PostData' &&
      l.isError === true &&
      (() => { try { return JSON.parse(l.data).errorName === 'USER_OUT_OF_POST_CREDITS' } catch { return false } })()
    )
    expect(ooc.length).toBeGreaterThan(0)
  })
})

// ------------------------------
// txs without linked prices (bulk sync path)
// ------------------------------
describe('executeTriggersBatch with txs missing linked prices', () => {
  const mockedFetchPrices = fetchPricesForNetworkAndTimestamp as jest.MockedFunction<typeof fetchPricesForNetworkAndTimestamp>
  const mockedFetchNearestPrices = fetchNearestPricesForNetworkAndTimestamp as jest.MockedFunction<typeof fetchNearestPricesForNetworkAndTimestamp>
  const user = makeUser({ id: 'u', emailCredits: 5, postCredits: 5, preferredCurrencyId: 1 })
  const mkTrigger = (id: string, postData: string): any => ({
    id,
    isEmailTrigger: false,
    deletedAt: null,
    postURL: `https://p.example.com/${id}`,
    postData,
    paybutton: { name: 'PB', providerUserId: 'u', user, addresses: [{ address: { address: primaryAddr } }] }
  })
  const trigWithValue = mkTrigger('tValue', '{"value": <value>}')
  const trigNoValue = mkTrigger('tNoValue', '{"address": <address>}')
  const trigMail = {
    id: 'tM',
    isEmailTrigger: true,
    deletedAt: null,
    postData: '',
    emails: 'to@x.com',
    paybutton: { name: 'PB', providerUserId: 'u', user, addresses: [{ address: { address: primaryAddr } }] }
  }
  // Same shape as the stub chronikService builds for txs committed by the bulk sync
  const unpricedTx = (h: string, timestamp = 1700000000): any => ({
    hash: h,
    amount: new Prisma.Decimal(2),
    paymentId: '',
    confirmed: true,
    message: '',
    timestamp,
    address: primaryAddr,
    rawMessage: '',
    inputAddresses: [],
    outputAddresses: [],
    prices: []
  })
  const allLogs = (): any[] => prismaMock.triggerLog.createMany.mock.calls.flatMap((c: any[]) => c[0].data as any[])

  beforeEach((): void => {
    ;(Mail.getMailerTransporter as jest.Mock).mockReturnValue({ sendMail: jest.fn(async () => ({ accepted: ['to@x.com'], response: '250 OK' })) })
    mockedParse.mockImplementation(jest.requireActual('utils/validators').parseTriggerPostData)
    mockedAxios.post.mockResolvedValue({ status: 200, data: 'ok' })
    prismaMock.triggerLog.createMany.mockResolvedValue({ count: 0 } as any)
    prismaMock.userProfile.findMany.mockResolvedValue([user])
    prismaMock.userProfile.update.mockResolvedValue({} as any)
  })

  it('looks up the day prices to fill <value>, once per day', async () => {
    mockedFetchPrices.mockResolvedValue({
      usd: { value: new Prisma.Decimal('0.5') },
      cad: { value: new Prisma.Decimal('0.6') }
    } as any)
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigWithValue] as any)

    await executeTriggersBatch([
      { address: primaryAddr, txs: [unpricedTx('h1', 1700000000), unpricedTx('h2', 1700000100)] }
    ] as any, 1)

    expect(mockedFetchPrices).toHaveBeenCalledTimes(1)
    expect(mockedAxios.post).toHaveBeenCalledTimes(2)
    expect(mockedAxios.post.mock.calls[0][1]).toEqual({ value: '1' }) // 2 * 0.5 USD
    expect(allLogs().every(l => l.isError === false)).toBe(true)
  })

  it('does not look up prices when no trigger uses <value>', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigNoValue, trigMail] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [unpricedTx('h1')] }] as any, 1)

    expect(mockedFetchPrices).not.toHaveBeenCalled()
    expect(mockedAxios.post).toHaveBeenCalledTimes(1)
    expect(allLogs().filter(l => l.isError === false)).toHaveLength(2)
  })

  it('when the day price is missing, uses the nearest day price to fill <value>', async () => {
    mockedFetchPrices.mockRejectedValue(new Error('No Price found'))
    mockedFetchNearestPrices.mockResolvedValue({
      usd: { value: new Prisma.Decimal('0.25'), timestamp: 1699920000 },
      cad: { value: new Prisma.Decimal('0.3'), timestamp: 1699920000 }
    } as any)
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigWithValue] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [unpricedTx('h1', 1700000000)] }] as any, 1)

    expect(mockedFetchNearestPrices).toHaveBeenCalledTimes(1)
    expect(mockedFetchNearestPrices.mock.calls[0].slice(0, 3)).toEqual([1, 1699920000, 3])
    expect(mockedAxios.post).toHaveBeenCalledTimes(1)
    expect(mockedAxios.post.mock.calls[0][1]).toEqual({ value: '0.5' }) // 2 * 0.25 USD
    expect(allLogs().every(l => l.isError === false)).toBe(true)
  })

  it('does not look up the nearest price when the day price exists', async () => {
    mockedFetchPrices.mockResolvedValue({
      usd: { value: new Prisma.Decimal('0.5') },
      cad: { value: new Prisma.Decimal('0.6') }
    } as any)
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigWithValue] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [unpricedTx('h1')] }] as any, 1)

    expect(mockedFetchNearestPrices).not.toHaveBeenCalled()
  })

  it('when no price is available, logs an error for <value> triggers and still runs the others', async () => {
    mockedFetchPrices.mockRejectedValue(new Error('No Price found'))
    mockedFetchNearestPrices.mockRejectedValue(new Error('No nearby price'))
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigWithValue, trigNoValue, trigMail] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [unpricedTx('h1')] }] as any, 1)

    expect(mockedAxios.post).toHaveBeenCalledTimes(1)
    expect(mockedAxios.post.mock.calls[0][0]).toBe('https://p.example.com/tNoValue')

    const logs = allLogs()
    const valueLog = logs.find(l => l.triggerId === 'tValue')
    expect(valueLog.isError).toBe(true)
    expect(JSON.parse(valueLog.data).errorMessage).toContain('No Price found')
    expect(logs.find(l => l.triggerId === 'tNoValue').isError).toBe(false)
    expect(logs.find(l => l.triggerId === 'tM').isError).toBe(false)

    // the skipped trigger is not charged
    const upd = prismaMock.userProfile.update.mock.calls[0][0] as any
    expect(upd.data.postCredits.decrement).toBe(1)
  })
})

// ------------------------------
// task-level error handling
// ------------------------------
describe('task-level error handling', () => {
  const user = makeUser({ id: 'u', emailCredits: 1, postCredits: 1 })
  const trigPost = {
    id: 'tP',
    isEmailTrigger: false,
    deletedAt: null,
    postURL: 'https://p.example.com',
    postData: '{"x": <invalid>}', // will break
    paybutton: { name: 'PB', providerUserId: 'u', user, addresses: [{ address: { address: primaryAddr } }] }
  }
  const mkTx = (): any => ({
    hash: 'h',
    amount: new Prisma.Decimal(1),
    paymentId: '',
    confirmed: true,
    message: '',
    timestamp: 1,
    address: primaryAddr,
    rawMessage: '',
    inputAddresses: [],
    outputAddresses: [],
    prices: [
      { price: { value: new Prisma.Decimal('0.5'), quoteId: 1 } },
      { price: { value: new Prisma.Decimal('0.6'), quoteId: 2 } }
    ]
  })

  beforeEach((): void => {
    mockedAxios.post.mockResolvedValue({ status: 200, data: 'ok' })
    prismaMock.userProfile.findMany.mockResolvedValue([user])
    prismaMock.userProfile.update.mockResolvedValue({} as any)
    prismaMock.triggerLog.createMany.mockResolvedValue({ count: 1 } as any)
    mockedParse.mockImplementation(() => { throw Object.assign(new Error('bad json'), { name: 'SyntaxError' }) })
  })

  it('logs PostData parse failure and still decrements attempted', async () => {
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)
    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx()] }] as any, 1)
    const batch = prismaMock.triggerLog.createMany.mock.calls[0][0].data as any[]
    const err = batch.find(b => b.actionType === 'PostData' && b.isError)
    expect(err).toBeTruthy()
    const upd = prismaMock.userProfile.update.mock.calls[0]?.[0] as any
    expect((upd.data.postCredits).decrement).toBe(1)
  })
})

// ------------------------------
// fetchTriggerLogsForPaybutton edges
// ------------------------------
describe('fetchTriggerLogsForPaybutton edges', () => {
  it('ascending order', async () => {
    prismaMock.triggerLog.findMany.mockResolvedValue([makeLog({ id: 10, actionType: 'SendEmail' })])
    prismaMock.triggerLog.count.mockResolvedValue(1)
    await fetchTriggerLogsForPaybutton({
      paybuttonId: 'pb2', page: 1, pageSize: 20, orderBy: 'timestamp' as any, orderDesc: false, actionType: 'SendEmail'
    })
    expect(prismaMock.triggerLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { timestamp: 'asc' } }))
  })

  it('empty result', async () => {
    prismaMock.triggerLog.findMany.mockResolvedValue([])
    prismaMock.triggerLog.count.mockResolvedValue(0)
    const r = await fetchTriggerLogsForPaybutton({
      paybuttonId: 'pb3', page: 2, pageSize: 5, orderBy: 'id', orderDesc: false, actionType: 'SendEmail'
    })
    expect(r).toEqual({ data: [], totalCount: 0 })
  })

  it('bubbles db error', async () => {
    prismaMock.triggerLog.findMany.mockRejectedValue(new Error('DB error'))
    prismaMock.triggerLog.count.mockResolvedValue(0)
    await expect(fetchTriggerLogsForPaybutton({
      paybuttonId: 'pb6', page: 0, pageSize: 10, orderBy: 'createdAt', orderDesc: true, actionType: 'PostData'
    })).rejects.toThrow('DB error')
  })
})

// ------------------------------
// retries of failed post triggers
// ------------------------------
describe('post trigger retries', () => {
  const mockedEnqueue = enqueueTriggerPostRetry as jest.MockedFunction<typeof enqueueTriggerPostRetry>
  const axiosError = (status?: number): any => Object.assign(
    new Error(status === undefined ? 'timeout of 3000ms exceeded' : `Request failed with status code ${status}`),
    { isAxiosError: true, response: status === undefined ? undefined : { status } }
  )
  const user = makeUser({ id: 'u', emailCredits: 5, postCredits: 5 })
  const trigPost = {
    id: 'tP',
    isEmailTrigger: false,
    deletedAt: null,
    postURL: 'https://p.example.com',
    postData: '{"address": <address>}',
    paybutton: { name: 'PB', providerUserId: 'u', user, addresses: [{ address: { address: primaryAddr } }] }
  }
  const tx = {
    hash: 'h',
    amount: new Prisma.Decimal(1),
    paymentId: '',
    confirmed: true,
    message: '',
    timestamp: 1700000000,
    address: primaryAddr,
    rawMessage: '',
    inputAddresses: [],
    outputAddresses: [],
    prices: [
      { price: { value: new Prisma.Decimal('0.5'), quoteId: 1 } },
      { price: { value: new Prisma.Decimal('0.6'), quoteId: 2 } }
    ]
  }
  const retryJob = (over: Record<string, unknown> = {}): any => ({
    retryId: 'r1',
    triggerId: 'tP',
    postURL: 'https://p.example.com',
    postData: '{"address": <address>}',
    postedData: { address: primaryAddr },
    attempt: 2,
    firstAttemptAt: Date.now() - 1000,
    ...over
  })

  beforeEach((): void => {
    mockedParse.mockImplementation((args: { postData: string }) => JSON.parse(args.postData.replace('<address>', '"' + primaryAddr + '"')))
    prismaMock.triggerLog.createMany.mockResolvedValue({ count: 0 } as any)
    prismaMock.triggerLog.create.mockResolvedValue({} as any)
    prismaMock.userProfile.findMany.mockResolvedValue([user])
    prismaMock.userProfile.update.mockResolvedValue({} as any)
    prismaMock.paybuttonTrigger.findUnique.mockResolvedValue(trigPost as any)
    mockedEnqueue.mockResolvedValue(undefined)
  })

  it('isRetryablePostError retries only errors that may be temporary', () => {
    expect(isRetryablePostError(axiosError())).toBe(true)
    expect(isRetryablePostError(axiosError(502))).toBe(true)
    expect(isRetryablePostError(axiosError(500))).toBe(true)
    expect(isRetryablePostError(axiosError(429))).toBe(true)
    expect(isRetryablePostError(axiosError(408))).toBe(true)
    expect(isRetryablePostError(axiosError(400))).toBe(false)
    expect(isRetryablePostError(axiosError(404))).toBe(false)
    expect(isRetryablePostError(new Error('bad json'))).toBe(false)
  })

  it('schedules a retry of a post that failed with a 5xx, charging the first attempt only', async () => {
    mockedAxios.post.mockRejectedValueOnce(axiosError(502))
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [tx] }] as any, 1)

    expect(mockedEnqueue).toHaveBeenCalledTimes(1)
    const [job, delay] = mockedEnqueue.mock.calls[0]
    expect(job).toMatchObject({
      triggerId: 'tP',
      postURL: 'https://p.example.com',
      postData: '{"address": <address>}',
      postedData: { address: primaryAddr },
      attempt: 2
    })
    expect(delay).toBeGreaterThan(4000)
    expect(delay).toBeLessThanOrEqual(5000)
    const upd = prismaMock.userProfile.update.mock.calls[0][0] as any
    expect(upd.data.postCredits.decrement).toBe(1)
  })

  it('does not retry posts rejected with a 4xx or that could not be built', async () => {
    mockedAxios.post.mockRejectedValueOnce(axiosError(400))
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)
    await executeTriggersBatch([{ address: primaryAddr, txs: [tx] }] as any, 1)

    mockedParse.mockImplementation(() => { throw new Error('bad json') })
    await executeTriggersBatch([{ address: primaryAddr, txs: [tx] }] as any, 1)

    expect(mockedEnqueue).not.toHaveBeenCalled()
  })

  it('does not break the batch if a retry cannot be scheduled', async () => {
    mockedAxios.post.mockRejectedValueOnce(axiosError())
    mockedEnqueue.mockRejectedValueOnce(new Error('redis down'))
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)

    await expect(executeTriggersBatch([{ address: primaryAddr, txs: [tx] }] as any, 1)).resolves.toBeUndefined()
    expect(prismaMock.triggerLog.createMany).toHaveBeenCalled()
  })

  it('a successful retry is logged with its attempt number and not retried again', async () => {
    mockedAxios.post.mockResolvedValueOnce({ status: 200, data: 'ok' })

    await retryTriggerPost(retryJob({ attempt: 3 }))

    expect(mockedAxios.post).toHaveBeenCalledWith('https://p.example.com', { address: primaryAddr }, expect.objectContaining({ maxRedirects: 0, proxy: false }))
    const log = prismaMock.triggerLog.create.mock.calls[0][0].data as any
    expect(log).toMatchObject({ triggerId: 'tP', isError: false, actionType: 'PostData', attempt: 3 })
    expect(mockedEnqueue).not.toHaveBeenCalled()
    expect(prismaMock.userProfile.update).not.toHaveBeenCalled()
  })

  it('a failed retry is logged and the next one scheduled per the schedule', async () => {
    mockedAxios.post.mockRejectedValueOnce(axiosError(503))
    const firstAttemptAt = Date.now() - 1000

    await retryTriggerPost(retryJob({ attempt: 2, firstAttemptAt }))

    const log = prismaMock.triggerLog.create.mock.calls[0][0].data as any
    expect(log).toMatchObject({ isError: true, attempt: 2 })
    expect(JSON.parse(log.data).errorMessage).toContain('503')
    expect(mockedEnqueue).toHaveBeenCalledTimes(1)
    const [job, delay] = mockedEnqueue.mock.calls[0]
    expect(job.attempt).toBe(3)
    // attempt 3 is 10s after the first one
    expect(delay).toBeGreaterThan(8000)
    expect(delay).toBeLessThanOrEqual(9000)
  })

  it('does not post a retry to an internal address, nor retry it again', async () => {
    const postURL = 'http://127.0.0.1:3567'
    prismaMock.paybuttonTrigger.findUnique.mockResolvedValueOnce({ ...trigPost, postURL } as any)

    await retryTriggerPost(retryJob({ postURL }))

    expect(mockedAxios.post).not.toHaveBeenCalled()
    const log = prismaMock.triggerLog.create.mock.calls[0][0].data as any
    expect(JSON.parse(log.data).errorName).toBe('BlockedWebhookDestinationError')
    expect(mockedEnqueue).not.toHaveBeenCalled()
  })

  it('still schedules the next retry if logging fails', async () => {
    mockedAxios.post.mockRejectedValueOnce(axiosError(503))
    prismaMock.triggerLog.create.mockRejectedValueOnce(new Error('db down'))

    await expect(retryTriggerPost(retryJob())).rejects.toThrow('db down')
    expect(mockedEnqueue).toHaveBeenCalledTimes(1)
  })

  it('gives up after the last attempt', async () => {
    mockedAxios.post.mockRejectedValueOnce(axiosError(503))
    await retryTriggerPost(retryJob({ attempt: TRIGGER_POST_MAX_ATTEMPTS }))
    expect(prismaMock.triggerLog.create).toHaveBeenCalledTimes(1)
    expect(mockedEnqueue).not.toHaveBeenCalled()
  })

  it('drops retries of deleted, disabled or changed triggers', async () => {
    prismaMock.paybuttonTrigger.findUnique.mockResolvedValueOnce({ ...trigPost, deletedAt: new Date() } as any)
    await retryTriggerPost(retryJob())
    prismaMock.paybuttonTrigger.findUnique.mockResolvedValueOnce({ ...trigPost, postURL: 'https://other.example.com' } as any)
    await retryTriggerPost(retryJob())
    prismaMock.paybuttonTrigger.findUnique.mockResolvedValueOnce({ ...trigPost, disabledAt: new Date() } as any)
    await retryTriggerPost(retryJob())
    prismaMock.paybuttonTrigger.findUnique.mockResolvedValueOnce({ ...trigPost, paybutton: { user: { triggersDisabledAt: new Date() } } } as any)
    await retryTriggerPost(retryJob())
    prismaMock.paybuttonTrigger.findUnique.mockResolvedValueOnce(null)
    await retryTriggerPost(retryJob())

    expect(mockedAxios.post).not.toHaveBeenCalled()
    expect(prismaMock.triggerLog.create).not.toHaveBeenCalled()
  })
})

// ------------------------------
// Out-of-credits log deduplication
// ------------------------------
describe('out-of-credits log deduplication', () => {
  const mockedFetchPrices = fetchPricesForNetworkAndTimestamp as jest.MockedFunction<typeof fetchPricesForNetworkAndTimestamp>
  const todayStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()))
  const afterTodayStart = new Date(todayStart.getTime() + 60_000)
  const laterToday = new Date(todayStart.getTime() + 120_000)
  const yesterday = new Date(todayStart.getTime() - 60_000)

  const mkTx = (h: string, withPrices = true): any => ({
    hash: h,
    amount: new Prisma.Decimal(1),
    paymentId: '',
    confirmed: true,
    message: '',
    timestamp: 1700000000,
    address: primaryAddr,
    rawMessage: '',
    inputAddresses: [],
    outputAddresses: [{ address: primaryAddr, amount: new Prisma.Decimal(1) }],
    prices: withPrices
      ? [
          { price: { value: new Prisma.Decimal('0.5'), quoteId: 1 } },
          { price: { value: new Prisma.Decimal('0.6'), quoteId: 2 } }
        ]
      : []
  })

  const claimCall = (triggerId: string, periodStart: Date): any => ({
    where: {
      id: triggerId,
      OR: [{ outOfCreditsLoggedAt: null }, { outOfCreditsLoggedAt: { lt: periodStart } }]
    },
    data: { outOfCreditsLoggedAt: periodStart }
  })

  const allOocLogs = (): any[] =>
    prismaMock.triggerLog.createMany.mock.calls
      .flatMap((c: any[]) => c[0].data as any[])
      .filter((l: any) => {
        try {
          const d = JSON.parse(l.data)
          return d.errorName === 'USER_OUT_OF_POST_CREDITS' || d.errorName === 'USER_OUT_OF_EMAIL_CREDITS'
        } catch { return false }
      })

  beforeEach((): void => {
    ;(Mail.getMailerTransporter as jest.Mock).mockReturnValue({
      sendMail: jest.fn(async () => ({ accepted: ['to@x.com'], response: '250 OK' }))
    })
    mockedAxios.post.mockResolvedValue({ status: 200, data: 'ok' })
    mockedParse.mockImplementation((args: { postData: string }) =>
      JSON.parse(args.postData.replace('<address>', '"' + primaryAddr + '"'))
    )
    prismaMock.triggerLog.createMany.mockResolvedValue({ count: 0 } as any)
    prismaMock.userProfile.update.mockResolvedValue({} as any)
    prismaMock.userProfile.updateMany.mockResolvedValue({ count: 0 } as any)
  })

  it('logs out-of-credits only once per trigger across multiple txs when starting at 0 credits', async () => {
    const uZero = makeUser({ id: 'uZero', emailCredits: 0, postCredits: 0, triggerCreditsResetAt: afterTodayStart })
    const trigPost = {
      id: 't-post-zero',
      isEmailTrigger: false,
      deletedAt: null,
      outOfCreditsLoggedAt: null,
      postURL: 'https://p.example.com/zero',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'uZero', user: uZero, addresses: [{ address: { address: primaryAddr } }] }
    }
    const trigMail = {
      id: 't-mail-zero',
      isEmailTrigger: true,
      deletedAt: null,
      outOfCreditsLoggedAt: null,
      emails: 'to@x.com',
      paybutton: { name: 'PB', providerUserId: 'uZero', user: uZero, addresses: [{ address: { address: primaryAddr } }] }
    }

    prismaMock.userProfile.findMany.mockResolvedValue([uZero])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost, trigMail] as any)

    await executeTriggersBatch([
      { address: primaryAddr, txs: [mkTx('h1'), mkTx('h2'), mkTx('h3')] }
    ] as any, 1)

    expect(mockedAxios.post).not.toHaveBeenCalled()
    const ooc = allOocLogs()
    expect(ooc).toHaveLength(2)
    expect(ooc.map(l => String(l.triggerId)).sort((a, b) => a.localeCompare(b))).toEqual(['t-mail-zero', 't-post-zero'])
    expect(prismaMock.paybuttonTrigger.updateMany).toHaveBeenCalledTimes(2)
    expect(prismaMock.paybuttonTrigger.updateMany).toHaveBeenCalledWith(claimCall('t-post-zero', afterTodayStart))
    expect(prismaMock.paybuttonTrigger.updateMany).toHaveBeenCalledWith(claimCall('t-mail-zero', afterTodayStart))
  })

  it('skips logging and price resolution when trigger already logged out-of-credits in the current period', async () => {
    const uZero = makeUser({ id: 'uZero', emailCredits: 0, postCredits: 0, triggerCreditsResetAt: afterTodayStart })
    const trigPostWithValue = {
      id: 't-post-already',
      isEmailTrigger: false,
      deletedAt: null,
      outOfCreditsLoggedAt: laterToday,
      postURL: 'https://p.example.com/zero',
      postData: '{"value": <value>}',
      paybutton: { name: 'PB', providerUserId: 'uZero', user: uZero, addresses: [{ address: { address: primaryAddr } }] }
    }

    prismaMock.userProfile.findMany.mockResolvedValue([uZero])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPostWithValue] as any)

    await executeTriggersBatch([
      { address: primaryAddr, txs: [mkTx('h1', false), mkTx('h2', false)] }
    ] as any, 1)

    expect(mockedFetchPrices).not.toHaveBeenCalled()
    expect(mockedAxios.post).not.toHaveBeenCalled()
    expect(prismaMock.triggerLog.createMany).not.toHaveBeenCalled()
    expect(prismaMock.paybuttonTrigger.updateMany).not.toHaveBeenCalled()
  })

  it('logs again once after credits reset on a new period', async () => {
    const uZero = makeUser({ id: 'uZero', emailCredits: 0, postCredits: 0, triggerCreditsResetAt: afterTodayStart })
    const trigPostYesterday = {
      id: 't-post-yesterday',
      isEmailTrigger: false,
      deletedAt: null,
      outOfCreditsLoggedAt: yesterday,
      postURL: 'https://p.example.com/zero',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'uZero', user: uZero, addresses: [{ address: { address: primaryAddr } }] }
    }

    prismaMock.userProfile.findMany.mockResolvedValue([uZero])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPostYesterday] as any)

    await executeTriggersBatch([
      { address: primaryAddr, txs: [mkTx('h1'), mkTx('h2')] }
    ] as any, 1)

    const ooc = allOocLogs()
    expect(ooc).toHaveLength(1)
    expect(ooc[0].triggerId).toBe('t-post-yesterday')
    expect(prismaMock.paybuttonTrigger.updateMany).toHaveBeenCalledTimes(1)
  })

  it('logs out-of-credits only once per trigger when exhausting credits mid-batch', async () => {
    const uOne = makeUser({ id: 'uOne', emailCredits: 0, postCredits: 1, triggerCreditsResetAt: afterTodayStart })
    const trigPost = {
      id: 't-post-mid',
      isEmailTrigger: false,
      deletedAt: null,
      outOfCreditsLoggedAt: null,
      postURL: 'https://p.example.com/mid',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'uOne', user: uOne, addresses: [{ address: { address: primaryAddr } }] }
    }

    prismaMock.userProfile.findMany.mockResolvedValue([uOne])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)

    await executeTriggersBatch([
      { address: primaryAddr, txs: [mkTx('h1'), mkTx('h2'), mkTx('h3'), mkTx('h4')] }
    ] as any, 1)

    expect(mockedAxios.post).toHaveBeenCalledTimes(1)
    const ooc = allOocLogs()
    expect(ooc).toHaveLength(1)
    expect(ooc[0].triggerId).toBe('t-post-mid')
    expect(prismaMock.paybuttonTrigger.updateMany).toHaveBeenCalledWith(claimCall('t-post-mid', afterTodayStart))
  })

  it('continues credit decrements if updating outOfCreditsLoggedAt fails', async () => {
    const uOne = makeUser({ id: 'uOne', emailCredits: 0, postCredits: 1, triggerCreditsResetAt: afterTodayStart })
    const trigPost = {
      id: 't-post-err',
      isEmailTrigger: false,
      deletedAt: null,
      outOfCreditsLoggedAt: null,
      postURL: 'https://p.example.com/err',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'uOne', user: uOne, addresses: [{ address: { address: primaryAddr } }] }
    }

    prismaMock.userProfile.findMany.mockResolvedValue([uOne])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue([trigPost] as any)
    prismaMock.paybuttonTrigger.updateMany.mockRejectedValueOnce(new Error('update failed'))

    await executeTriggersBatch([
      { address: primaryAddr, txs: [mkTx('h1'), mkTx('h2')] }
    ] as any, 1)

    expect(prismaMock.triggerLog.createMany).toHaveBeenCalled()
    expect(prismaMock.userProfile.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'uOne' },
      data: { postCredits: { decrement: 1 } }
    }))
  })

  const mkZeroCreditTriggers = (ids: string[], triggerCreditsResetAt: Date): void => {
    const uZero = makeUser({ id: 'uZero', emailCredits: 0, postCredits: 0, triggerCreditsResetAt })
    prismaMock.userProfile.findMany.mockResolvedValue([uZero])
    prismaMock.paybuttonTrigger.findMany.mockResolvedValue(ids.map(id => ({
      id,
      isEmailTrigger: false,
      deletedAt: null,
      outOfCreditsLoggedAt: null,
      postURL: 'https://p.example.com/zero',
      postData: '{"address": <address>}',
      paybutton: { name: 'PB', providerUserId: 'uZero', user: uZero, addresses: [{ address: { address: primaryAddr } }] }
    })) as any)
  }

  it('does not log if a concurrent batch already claimed the period', async () => {
    mkZeroCreditTriggers(['t-claimed'], afterTodayStart)
    prismaMock.paybuttonTrigger.updateMany.mockResolvedValueOnce({ count: 0 } as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx('h1')] }] as any, 1)

    expect(prismaMock.paybuttonTrigger.updateMany).toHaveBeenCalledTimes(1)
    expect(allOocLogs()).toHaveLength(0)
  })

  it('marks the observed refill, even if it happened after the batch started', async () => {
    const refilledLater = new Date(Date.now() + 60_000)
    mkZeroCreditTriggers(['t-late'], refilledLater)

    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx('h1')] }] as any, 1)

    expect(prismaMock.paybuttonTrigger.updateMany).toHaveBeenCalledWith(claimCall('t-late', refilledLater))
  })

  it('claims and logs in one transaction, isolating failures per trigger', async () => {
    mkZeroCreditTriggers(['t-fail', 't-ok'], afterTodayStart)
    const failure = new Error('insert failed')
    prismaMock.triggerLog.createMany.mockRejectedValueOnce(failure)
    const txResults: unknown[] = []
    prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prisma) => Promise<unknown>) => {
      try {
        const res = await fn(prisma)
        txResults.push(res)
        return res
      } catch (e) {
        txResults.push(e)
        throw e
      }
    }) as any)

    await executeTriggersBatch([{ address: primaryAddr, txs: [mkTx('h1')] }] as any, 1)

    // the error reaches the transaction, so the claim is rolled back with the log
    expect(txResults).toEqual([failure, true])
    expect(allOocLogs().map(l => l.triggerId)).toEqual(['t-fail', 't-ok'])
  })
})
