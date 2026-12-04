import { Prisma } from '@prisma/client'
import prisma from 'prisma-local/clientInstance'
import {
  fetchAllPaymentsByUserIdWithPagination,
  fetchDistinctPaymentYearsByUser,
  fetchTransactionsByPaybuttonIdWithPagination,
  getFilteredTransactionCount
} from 'services/transactionService'
import { CAD_QUOTE_ID, USD_QUOTE_ID, XEC_NETWORK_ID } from 'constants/index'
import { Payment } from 'redis/types'

// Lets a test page through the single query used for users with many addresses.
let mockMergeMaxAddresses: number | undefined
jest.mock('constants/index', () => {
  const actual = jest.requireActual('constants/index')
  return {
    ...actual,
    get TX_PAGE_MERGE_MAX_ADDRESSES () {
      return mockMergeMaxAddresses ?? actual.TX_PAGE_MERGE_MAX_ADDRESSES
    }
  }
})

const USER_ID = 'payments-pagination-test-user'
const OTHER_USER_ID = 'payments-pagination-test-other-user'
const TZ = 'UTC'
const t2023 = Date.UTC(2023, 5, 1) / 1000
const t2025 = Date.UTC(2025, 2, 1) / 1000

let addressA: string
let addressB: string
let addressC: string
let otherAddress: string
let alpha: string
let beta: string
let txCounter = 0
let priceIds: number[]

const addTx = async (addressId: string, timestamp: number, amount: number): Promise<string> => {
  const tx = await prisma.transaction.create({
    data: {
      hash: `payments-pagination-test-${++txCounter}`,
      addressId,
      timestamp,
      amount: new Prisma.Decimal(amount),
      confirmed: true,
      isPayment: amount > 0,
      prices: { create: priceIds.map(priceId => ({ priceId })) }
    }
  })
  return tx.id
}

const byTimestampThenId = (desc: boolean) => (a: { timestamp: number, id?: string }, b: { timestamp: number, id?: string }): number => {
  const d = a.timestamp !== b.timestamp
    ? a.timestamp - b.timestamp
    : (a.id as string) < (b.id as string) ? -1 : 1
  return desc ? -d : d
}

const allPages = async (pageSize: number, fetchPage: (page: number) => Promise<Payment[]>): Promise<Payment[]> => {
  const all: Payment[] = []
  for (let page = 0; ; page++) {
    const payments = await fetchPage(page)
    all.push(...payments)
    if (payments.length < pageSize) return all
  }
}

const expectedPayments = async (addressIds: string[], desc: boolean, range?: { gte: number, lte: number }): Promise<string[]> => {
  const txs = await prisma.transaction.findMany({
    where: { addressId: { in: addressIds }, isPayment: true, ...(range !== undefined ? { timestamp: range } : {}) },
    select: { id: true, timestamp: true }
  })
  return txs.sort(byTimestampThenId(desc)).map(tx => tx.id)
}

beforeAll(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  await prisma.userProfile.createMany({ data: [{ id: USER_ID }, { id: OTHER_USER_ID }] })
  const createAddress = async (suffix: string): Promise<string> =>
    (await prisma.address.create({ data: { address: `ecash:qpaymentspaginationtest${suffix}`, networkId: XEC_NETWORK_ID } })).id
  addressA = await createAddress('aaaaaaaaaaaaaaaaaaaa')
  addressB = await createAddress('bbbbbbbbbbbbbbbbbbbb')
  addressC = await createAddress('cccccccccccccccccccc')
  otherAddress = await createAddress('dddddddddddddddddddd')
  await prisma.addressesOnUserProfiles.createMany({
    data: [
      ...[addressA, addressB, addressC].map(addressId => ({ addressId, userId: USER_ID })),
      { addressId: otherAddress, userId: OTHER_USER_ID }
    ]
  })
  const createButton = async (name: string, providerUserId: string, addressIds: string[]): Promise<string> =>
    (await prisma.paybutton.create({
      data: { name, providerUserId, buttonData: '{}', addresses: { create: addressIds.map(addressId => ({ addressId })) } }
    })).id
  alpha = await createButton('payments-pagination-alpha', USER_ID, [addressA, addressB])
  beta = await createButton('payments-pagination-beta', USER_ID, [addressB])
  await createButton('payments-pagination-other', OTHER_USER_ID, [otherAddress])

  priceIds = []
  for (const quoteId of [USD_QUOTE_ID, CAD_QUOTE_ID]) {
    const price = await prisma.price.upsert({
      where: { Price_timestamp_quoteId_networkId_unique_constraint: { timestamp: t2023, quoteId, networkId: XEC_NETWORK_ID } },
      create: { timestamp: t2023, quoteId, networkId: XEC_NETWORK_ID, value: new Prisma.Decimal(2) },
      update: {}
    })
    priceIds.push(price.id)
  }

  for (let i = 0; i < 9; i++) await addTx(addressA, t2023 + i * 60, i + 1)
  for (let i = 0; i < 6; i++) await addTx(addressB, t2025 + i * 60, i + 1)
  for (let i = 0; i < 3; i++) await addTx(addressB, t2025 + i * 60 + 1, -(i + 1))
  for (let i = 0; i < 4; i++) await addTx(addressC, t2023 + i * 3600, 10)
  // txs sharing a timestamp, within an address and across addresses
  for (const addressId of [addressA, addressA, addressB, addressC]) await addTx(addressId, t2023 + 120, 5)
  await addTx(otherAddress, t2023 + 120, 7)
})

describe('paging a user\'s payments by timestamp', () => {
  afterEach(() => { mockMergeMaxAddresses = undefined })

  it.each([
    ['newest first', true, undefined],
    ['oldest first', false, undefined],
    ['newest first, with a single query over all addresses', true, 1],
    ['oldest first, with a single query over all addresses', false, 1]
  ])('lists every payment once, in order (%s)', async (_, desc, mergeMax) => {
    mockMergeMaxAddresses = mergeMax
    const expected = await expectedPayments([addressA, addressB, addressC], desc)
    expect(expected).toHaveLength(9 + 6 + 4 + 4)

    for (const pageSize of [1, 4, 7, 100]) {
      const payments = await allPages(pageSize, async page =>
        await fetchAllPaymentsByUserIdWithPagination(USER_ID, page, pageSize, TZ, 'timestamp', desc)
      )
      expect(payments.map(p => p.id)).toEqual(expected)
    }
    expect(await getFilteredTransactionCount(USER_ID, undefined, undefined, TZ)).toBe(expected.length)
  })

  it('returns full payments', async () => {
    const [payment] = await fetchAllPaymentsByUserIdWithPagination(USER_ID, 0, 1, TZ)
    expect(payment).toEqual(expect.objectContaining({
      timestamp: t2025 + 5 * 60,
      networkId: XEC_NETWORK_ID,
      buttonDisplayDataList: expect.arrayContaining([
        expect.objectContaining({ id: alpha }),
        expect.objectContaining({ id: beta })
      ]),
      invoices: []
    }))
    expect(payment.buttonDisplayDataList).toHaveLength(2)
    expect(Number(payment.amount)).toBe(6)
    expect(Number(payment.values.usd)).toBe(12)
  })

  it('filters by button and by year', async () => {
    const betaPayments = await fetchAllPaymentsByUserIdWithPagination(USER_ID, 0, 100, TZ, undefined, true, [beta])
    expect(betaPayments.map(p => p.id)).toEqual(await expectedPayments([addressB], true))
    expect(await getFilteredTransactionCount(USER_ID, [beta], undefined, TZ)).toBe(betaPayments.length)

    const range2023 = { gte: Date.UTC(2023, 0, 1) / 1000, lte: Date.UTC(2024, 0, 1) / 1000 - 1 }
    const payments2023 = await fetchAllPaymentsByUserIdWithPagination(USER_ID, 0, 100, TZ, undefined, false, undefined, ['2023'])
    expect(payments2023.map(p => p.id)).toEqual(await expectedPayments([addressA, addressB, addressC], false, range2023))
    expect(await getFilteredTransactionCount(USER_ID, undefined, ['2023'], TZ)).toBe(payments2023.length)

    expect(await fetchAllPaymentsByUserIdWithPagination(USER_ID, 0, 100, TZ, undefined, true, undefined, ['2024'])).toEqual([])
    expect(await getFilteredTransactionCount(USER_ID, undefined, ['2024'], TZ)).toBe(0)
  })

  it('has nothing past the last page', async () => {
    expect(await fetchAllPaymentsByUserIdWithPagination(USER_ID, 5, 10, TZ)).toEqual([])
  })
})

describe('other payment listings', () => {
  it('pages by button name, each payment once per button, newest first within a button', async () => {
    const payments = await allPages(3, async page =>
      await fetchAllPaymentsByUserIdWithPagination(USER_ID, page, 3, TZ, 'buttonDisplayDataList', false)
    )
    const alphaIds = await expectedPayments([addressA, addressB], true)
    const betaIds = await expectedPayments([addressB], true)
    expect(payments.map(p => [p.buttonDisplayDataList.map(b => b.id), p.id])).toEqual([
      ...alphaIds.map(id => [[alpha], id]),
      ...betaIds.map(id => [[beta], id])
    ])

    const betaIn2025 = await fetchAllPaymentsByUserIdWithPagination(USER_ID, 0, 100, TZ, 'buttonDisplayDataList', true, [beta], ['2025'])
    const range2025 = { gte: Date.UTC(2025, 0, 1) / 1000, lte: Date.UTC(2026, 0, 1) / 1000 - 1 }
    const betaIdsIn2025 = await expectedPayments([addressB], true, range2025)
    expect(betaIdsIn2025).toHaveLength(6)
    expect(betaIn2025.map(p => p.id)).toEqual(betaIdsIn2025)
  })

  it('sorts by amount with a stable order', async () => {
    const payments = await allPages(4, async page =>
      await fetchAllPaymentsByUserIdWithPagination(USER_ID, page, 4, TZ, 'amount', true)
    )
    expect(new Set(payments.map(p => p.id)).size).toBe(23)
    const amounts = payments.map(p => Number(p.amount))
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a))
  })

  it('lists the years with payments', async () => {
    expect(await fetchDistinctPaymentYearsByUser(USER_ID)).toEqual([2023, 2025])
  })

  it('pages all of a button\'s txs by timestamp', async () => {
    const txs = await prisma.transaction.findMany({
      where: { addressId: { in: [addressA, addressB] } },
      select: { id: true, timestamp: true }
    })
    const expected = txs.sort(byTimestampThenId(true)).map(tx => tx.id)
    const listed: string[] = []
    for (let page = 0; page * 5 < expected.length + 5; page++) {
      const pageTxs = await fetchTransactionsByPaybuttonIdWithPagination(alpha, page, 5, true)
      listed.push(...pageTxs.map(tx => tx.id))
      for (const tx of pageTxs) expect(tx.prices).toHaveLength(2)
    }
    expect(listed).toEqual(expected)
  })
})
