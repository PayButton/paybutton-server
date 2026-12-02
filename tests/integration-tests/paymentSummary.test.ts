import { Prisma } from '@prisma/client'
import moment from 'moment-timezone'
import prisma from 'prisma-local/clientInstance'
import { redis } from 'redis/clientInstance'
import { clearDashboardCache, getUserDashboardData } from 'redis/dashboardCache'
import {
  fetchOldestPaymentSummaryBucket,
  fetchPaymentSummaryTotals,
  fetchStalePaymentSummaryAddressIds,
  invalidatePaymentSummaries,
  PaymentSummaryTotals,
  rebuildAddressPaymentSummary,
  rebuildAgedPaymentSummaries,
  rebuildPaymentSummaries,
  rebuildStalePaymentSummaries,
  refreshPaymentSummariesForTxs,
  refreshPaymentSummaryForTimestamps,
  retryPendingPaymentSummaryInvalidations
} from 'services/paymentSummaryService'
import { deleteTransactions, upsertTransaction } from 'services/transactionService'
import { CAD_QUOTE_ID, PAYMENT_SUMMARY_BUCKET_SECONDS, USD_QUOTE_ID, XEC_NETWORK_ID } from 'constants/index'

// Few txs per rebuild window, so the fixtures below span several windows; one
// rebuild at a time, so two addresses are enough to see rebuilds queue up; and
// a failure backoff short enough to wait out.
jest.mock('constants/index', () => ({
  ...jest.requireActual('constants/index'),
  PAYMENT_SUMMARY_REBUILD_WINDOW_TXS: 3,
  PAYMENT_SUMMARY_REBUILD_CONCURRENCY: 1,
  PAYMENT_SUMMARY_REBUILD_FAILURE_BACKOFF_MS: 500,
  PAYMENT_SUMMARY_AGED_REBUILD_RETRY_MS: 500
}))

const REBUILD_FAILURE_BACKOFF_MS = 500
const USER_ID = 'payment-summary-test-user'
const DAY = 86400
// Day starts (UTC) the fixtures use. Prices are per UTC day.
const today = moment.utc().startOf('day').unix()
const yesterday = today - DAY
const lastYear = today - 400 * DAY
const USD: Record<number, number> = { [today]: 2, [yesterday]: 3, [lastYear]: 5 }
const CAD: Record<number, number> = { [today]: 4, [yesterday]: 6, [lastYear]: 10 }

let addressA: string
let addressB: string
let buttonOne: string
let buttonTwo: string
const priceIds: Record<number, { usd: number, cad: number }> = {}
let txCounter = 0

const upsertPrice = async (timestamp: number, quoteId: number, value: number): Promise<number> => {
  const key = { Price_timestamp_quoteId_networkId_unique_constraint: { timestamp, quoteId, networkId: XEC_NETWORK_ID } }
  const price = await prisma.price.upsert({
    where: key,
    create: { timestamp, quoteId, networkId: XEC_NETWORK_ID, value: new Prisma.Decimal(value) },
    update: { value: new Prisma.Decimal(value) }
  })
  return price.id
}

const resetPrices = async (): Promise<void> => {
  for (const day of [today, yesterday, lastYear]) {
    priceIds[day] = {
      usd: await upsertPrice(day, USD_QUOTE_ID, USD[day]),
      cad: await upsertPrice(day, CAD_QUOTE_ID, CAD[day])
    }
  }
}

interface AddTxOptions {
  // Which of the tx's day's prices it is linked to.
  prices?: 'both' | 'usd' | 'none'
}

/** Inserts a tx straight into the DB, bypassing every hook. */
const addTx = async (addressId: string, timestamp: number, amount: number, { prices = 'both' }: AddTxOptions = {}): Promise<string> => {
  const tx = await prisma.transaction.create({
    data: {
      hash: `payment-summary-test-${++txCounter}`,
      addressId,
      timestamp,
      amount: new Prisma.Decimal(amount),
      confirmed: true,
      isPayment: amount > 0
    }
  })
  const day = timestamp - (timestamp % DAY)
  const priceIdList = prices === 'both' ? [priceIds[day].usd, priceIds[day].cad] : prices === 'usd' ? [priceIds[day].usd] : []
  if (priceIdList.length > 0) {
    await prisma.pricesOnTransactions.createMany({ data: priceIdList.map(priceId => ({ priceId, transactionId: tx.id })) })
  }
  return tx.id
}

// Day and month starts that put everything in a single day-less month, for
// tests that only care about totals.
const EVERYTHING: [number[], number[]] = [[], [0]]

interface SimpleTotals { payments: number, usd: number, cad: number, lastPayment: number }

const simplify = (rows: PaymentSummaryTotals[]): SimpleTotals => {
  expect(rows.length).toBeLessThanOrEqual(1)
  if (rows.length === 0) return { payments: 0, usd: 0, cad: 0, lastPayment: 0 }
  const [row] = rows
  return { payments: row.payments, usd: Number(row.usd), cad: Number(row.cad), lastPayment: row.lastPayment }
}

const totalsOf = async (addressId: string): Promise<SimpleTotals> =>
  simplify(await fetchPaymentSummaryTotals([addressId], ...EVERYTHING))

const isStale = async (addressId: string): Promise<boolean> =>
  (await fetchStalePaymentSummaryAddressIds([addressId])).includes(addressId)

const clearFixtures = async (): Promise<void> => {
  await prisma.transaction.deleteMany({ where: { addressId: { in: [addressA, addressB] } } })
  await prisma.addressPaymentSummary.deleteMany({ where: { addressId: { in: [addressA, addressB] } } })
  await prisma.addressPaymentSummaryState.deleteMany({ where: { addressId: { in: [addressA, addressB] } } })
}

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  await prisma.userProfile.create({ data: { id: USER_ID } })
  const createAddress = async (address: string): Promise<string> =>
    (await prisma.address.create({ data: { address, networkId: XEC_NETWORK_ID } })).id
  addressA = await createAddress('ecash:qpaymentsummarytestaddressaaaaaaaaaaaaaaaaaa')
  addressB = await createAddress('ecash:qpaymentsummarytestaddressbbbbbbbbbbbbbbbbbb')
  const createButton = async (name: string, addressIds: string[]): Promise<string> =>
    (await prisma.paybutton.create({
      data: {
        name,
        providerUserId: USER_ID,
        buttonData: '{}',
        addresses: { create: addressIds.map(addressId => ({ addressId })) }
      }
    })).id
  buttonOne = await createButton('payment-summary-test-one', [addressA, addressB])
  buttonTwo = await createButton('payment-summary-test-two', [addressB])
  await prisma.addressesOnUserProfiles.createMany({
    data: [addressA, addressB].map(addressId => ({ addressId, userId: USER_ID }))
  })
})

beforeEach(async () => {
  await clearFixtures()
  await resetPrices()
  await retryPendingPaymentSummaryInvalidations()
  await clearDashboardCache(USER_ID)
})

afterAll(async () => {
  await clearFixtures()
  await prisma.paybutton.deleteMany({ where: { providerUserId: USER_ID } })
  await prisma.address.deleteMany({ where: { id: { in: [addressA, addressB] } } })
  await prisma.userProfile.delete({ where: { id: USER_ID } })
  jest.restoreAllMocks()
})

describe('rebuilding an address\'s payment summary', () => {
  it('summarizes the address\'s priced incoming txs and nothing else', async () => {
    await addTx(addressA, today + 100, 10)
    await addTx(addressA, today + 200, 5)
    await addTx(addressA, yesterday + 50000, 7)
    await addTx(addressA, lastYear + 10, 1)
    // Not payments: outgoing, not linked to prices yet, linked to only one.
    await addTx(addressA, today + 300, -4)
    await addTx(addressA, today + 400, 1000, { prices: 'none' })
    await addTx(addressA, today + 500, 1000, { prices: 'usd' })
    // Another address's.
    await addTx(addressB, today + 100, 50)

    await expect(rebuildAddressPaymentSummary(addressA)).resolves.toBe(true)

    expect(await totalsOf(addressA)).toEqual({
      payments: 4,
      usd: 15 * 2 + 7 * 3 + 1 * 5,
      cad: 15 * 4 + 7 * 6 + 1 * 10,
      lastPayment: today + 200
    })
    expect(await totalsOf(addressB)).toEqual({ payments: 0, usd: 0, cad: 0, lastPayment: 0 })
    expect(await isStale(addressA)).toBe(false)
    expect(await isStale(addressB)).toBe(true)
  })

  it('covers the whole history when it takes several windows, however the txs are spread', async () => {
    // More txs in one bucket than a window holds, then others far apart.
    for (let i = 0; i < 8; i++) await addTx(addressA, lastYear + i, 1)
    for (let i = 0; i < 4; i++) await addTx(addressA, yesterday + i * 3 * PAYMENT_SUMMARY_BUCKET_SECONDS, 1)
    await addTx(addressA, today + 1, 1)

    await rebuildAddressPaymentSummary(addressA)

    expect(await totalsOf(addressA)).toEqual({
      payments: 13,
      usd: 8 * 5 + 4 * 3 + 2,
      cad: 8 * 10 + 4 * 6 + 4,
      lastPayment: today + 1
    })
  })

  it('gives the same result when repeated, and drops what no longer exists', async () => {
    const removed = await addTx(addressA, yesterday + 10, 7)
    await addTx(addressA, today + 10, 1)
    await rebuildAddressPaymentSummary(addressA)
    await rebuildAddressPaymentSummary(addressA)
    expect((await totalsOf(addressA)).payments).toBe(2)

    await prisma.transaction.delete({ where: { id: removed } })
    await rebuildAddressPaymentSummary(addressA)

    expect(await totalsOf(addressA)).toEqual({ payments: 1, usd: 2, cad: 4, lastPayment: today + 10 })
  })

  it('marks an address without txs as built', async () => {
    await expect(rebuildAddressPaymentSummary(addressA)).resolves.toBe(true)

    expect(await isStale(addressA)).toBe(false)
    expect(await fetchOldestPaymentSummaryBucket([addressA])).toBeUndefined()
  })
})

describe('marking payment summaries stale', () => {
  it('keeps serving a stale summary until it is rebuilt', async () => {
    await addTx(addressA, today + 10, 1)
    await rebuildAddressPaymentSummary(addressA)
    await addTx(addressA, today + 20, 1)

    await invalidatePaymentSummaries({ addresses: ['ecash:qpaymentsummarytestaddressaaaaaaaaaaaaaaaaaa', 'ecash:qnosuchaddress'] })

    expect(await isStale(addressA)).toBe(true)
    expect((await totalsOf(addressA)).payments).toBe(1)

    await expect(rebuildPaymentSummaries([addressA])).resolves.toBe(1)

    expect(await isStale(addressA)).toBe(false)
    expect((await totalsOf(addressA)).payments).toBe(2)
  })

  it('accepts address ids, skipping ones that don\'t exist, and "all"', async () => {
    await rebuildPaymentSummaries([addressA, addressB])

    await invalidatePaymentSummaries({ addressIds: [addressA, 'no-such-address-id'] })
    expect(await fetchStalePaymentSummaryAddressIds([addressA, addressB])).toEqual([addressA])

    await invalidatePaymentSummaries('all')
    expect(await fetchStalePaymentSummaryAddressIds([addressA, addressB])).toEqual([addressA, addressB])
  })

  it('leaves a summary stale if it is invalidated while being rebuilt', async () => {
    await addTx(addressA, today + 10, 1)
    // The rebuild looks for each window's end with findFirst: invalidate at that point.
    const findFirst = jest.spyOn(prisma.transaction, 'findFirst')
    findFirst.mockImplementationOnce((async () => {
      await invalidatePaymentSummaries({ addressIds: [addressA] })
      return null
    }) as any)

    await expect(rebuildAddressPaymentSummary(addressA)).resolves.toBe(false)
    findFirst.mockRestore()

    expect(await isStale(addressA)).toBe(true)
    await expect(rebuildAddressPaymentSummary(addressA)).resolves.toBe(true)
  })

  it('remembers an invalidation that failed and applies it on the next rebuild pass', async () => {
    await addTx(addressA, today + 10, 1)
    await rebuildAddressPaymentSummary(addressA)
    await addTx(addressA, today + 20, 1)
    const executeRaw = jest.spyOn(prisma, '$executeRaw').mockRejectedValue(new Error('connection lost'))

    await expect(invalidatePaymentSummaries({ addressIds: [addressA] })).rejects.toThrow('connection lost')
    executeRaw.mockRestore()
    // Still marked as built, so nothing would ever look at it again...
    expect(await isStale(addressA)).toBe(false)

    // ...if the rebuild pass didn't retry what failed.
    await rebuildStalePaymentSummaries()

    expect((await totalsOf(addressA)).payments).toBe(2)
    await expect(retryPendingPaymentSummaryInvalidations()).resolves.toBe(0)
  })

  it('keeps a failed invalidation pending until it succeeds, for ids, addresses and "all"', async () => {
    await rebuildPaymentSummaries([addressA, addressB])
    const executeRaw = jest.spyOn(prisma, '$executeRaw').mockRejectedValue(new Error('connection lost'))
    await expect(invalidatePaymentSummaries({ addressIds: [addressA] })).rejects.toThrow()
    await expect(invalidatePaymentSummaries({ addresses: ['ecash:qpaymentsummarytestaddressbbbbbbbbbbbbbbbbbb'] })).rejects.toThrow()

    // Retried while the DB is still failing: nothing is lost.
    await expect(retryPendingPaymentSummaryInvalidations()).resolves.toBe(2)
    executeRaw.mockRestore()
    expect(await fetchStalePaymentSummaryAddressIds([addressA, addressB])).toEqual([])

    await expect(retryPendingPaymentSummaryInvalidations()).resolves.toBe(2)
    expect(await fetchStalePaymentSummaryAddressIds([addressA, addressB])).toEqual([addressA, addressB])

    await rebuildPaymentSummaries([addressA, addressB])
    const failAgain = jest.spyOn(prisma, '$executeRaw').mockRejectedValue(new Error('connection lost'))
    await expect(invalidatePaymentSummaries('all')).rejects.toThrow()
    failAgain.mockRestore()
    await expect(retryPendingPaymentSummaryInvalidations()).resolves.toBe(1)
    expect(await fetchStalePaymentSummaryAddressIds([addressA, addressB])).toEqual([addressA, addressB])
  })

  it('picks up invalidations a retry pass took on but was stopped before applying', async () => {
    await rebuildPaymentSummaries([addressA])
    // What such a pass leaves behind: taken off the pending list, not yet applied.
    await redis.sadd('paymentSummaries:claimedInvalidations', `id:${addressA}`)

    await expect(retryPendingPaymentSummaryInvalidations()).resolves.toBe(1)

    expect(await isStale(addressA)).toBe(true)
    await expect(retryPendingPaymentSummaryInvalidations()).resolves.toBe(0)
  })

  it('rebuilds every stale or missing summary in one pass', async () => {
    await addTx(addressA, today + 10, 1)
    await addTx(addressB, today + 10, 2)
    await rebuildAddressPaymentSummary(addressA)
    await invalidatePaymentSummaries({ addressIds: [addressA] })

    const result = await rebuildStalePaymentSummaries()

    expect(result.built).toBe(result.stale)
    expect(result.stale).toBeGreaterThanOrEqual(2)
    expect(await fetchStalePaymentSummaryAddressIds([addressA, addressB])).toEqual([])
    expect((await totalsOf(addressB)).payments).toBe(1)
    await expect(rebuildStalePaymentSummaries()).resolves.toEqual({ stale: 0, built: 0 })
  })
})

describe('rebuilding payment summaries on request', () => {
  it('shares a rebuild between concurrent requests and runs no more at once than allowed', async () => {
    await addTx(addressA, today + 10, 1)
    await addTx(addressB, today + 10, 1)
    // A rebuild starts by reading the address's state and ends by marking it built.
    let started = 0
    let running = 0
    let mostRunning = 0
    const realFindUnique = prisma.addressPaymentSummaryState.findUnique
    const realUpdateMany = prisma.addressPaymentSummaryState.updateMany
    const findUnique = jest.spyOn(prisma.addressPaymentSummaryState, 'findUnique').mockImplementation((async (args: any) => {
      started++
      mostRunning = Math.max(mostRunning, ++running)
      return await realFindUnique(args)
    }) as any)
    const updateMany = jest.spyOn(prisma.addressPaymentSummaryState, 'updateMany').mockImplementation((async (args: any) => {
      const result = await realUpdateMany(args)
      running--
      return result
    }) as any)

    const results = await Promise.all([
      rebuildPaymentSummaries([addressA, addressB]),
      rebuildPaymentSummaries([addressB, addressA])
    ])
    findUnique.mockRestore()
    updateMany.mockRestore()

    expect(results).toEqual([2, 2])
    // Each address rebuilt once, however many callers asked, and one at a time.
    expect(started).toBe(2)
    expect(mostRunning).toBe(1)
    expect(await fetchStalePaymentSummaryAddressIds([addressA, addressB])).toEqual([])
  })

  it('backs off from an address whose rebuild just failed, then tries again', async () => {
    const transaction = jest.spyOn(prisma, '$transaction').mockRejectedValue(new Error('connection lost'))
    await expect(rebuildPaymentSummaries([addressA])).resolves.toBe(0)
    transaction.mockRestore()

    // Not attempted again yet, though it would succeed now.
    await expect(rebuildPaymentSummaries([addressA])).resolves.toBe(0)
    expect(await isStale(addressA)).toBe(true)

    await new Promise(resolve => setTimeout(resolve, REBUILD_FAILURE_BACKOFF_MS + 50))
    await expect(rebuildPaymentSummaries([addressA])).resolves.toBe(1)
  })
})

describe('rebuilding payment summaries that have reached their maximum age', () => {
  const DAY_MS = 24 * 60 * 60 * 1000
  const setAge = async (addressId: string, days: number): Promise<void> => {
    await prisma.addressPaymentSummaryState.update({ where: { addressId }, data: { builtAt: new Date(Date.now() - days * DAY_MS) } })
  }
  const builtAt = async (addressId: string): Promise<number> =>
    (await prisma.addressPaymentSummaryState.findUniqueOrThrow({ where: { addressId } })).builtAt?.getTime() ?? 0

  // Both addresses summarized, then given a tx their summaries were never told about.
  beforeEach(async () => {
    await addTx(addressA, today + 10, 1)
    await addTx(addressB, today + 10, 1)
    await rebuildPaymentSummaries([addressA, addressB])
    await addTx(addressA, today + 20, 1)
    await addTx(addressB, today + 20, 1)
  })

  it('rebuilds a summary nothing marked stale once it is a week old, correcting what it had missed', async () => {
    await setAge(addressA, 6)
    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(0)
    expect((await totalsOf(addressA)).payments).toBe(1)

    await setAge(addressA, 8)
    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(1)

    expect((await totalsOf(addressA)).payments).toBe(2)
    expect(await isStale(addressA)).toBe(false)
    expect(await builtAt(addressA)).toBeGreaterThan(Date.now() - 60 * 1000)
    // The one that isn't that old is left alone.
    expect((await totalsOf(addressB)).payments).toBe(1)
  })

  it('takes the oldest first and only a share of them per pass', async () => {
    await setAge(addressA, 8)
    await setAge(addressB, 9)

    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(1)
    expect((await totalsOf(addressB)).payments).toBe(2)
    expect((await totalsOf(addressA)).payments).toBe(1)

    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(1)
    expect((await totalsOf(addressA)).payments).toBe(2)
    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(0)
  })

  it('moves on to the next one when the oldest one\'s rebuild fails', async () => {
    await setAge(addressA, 9)
    await setAge(addressB, 8)
    const transaction = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('connection lost'))

    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(0)
    transaction.mockRestore()
    // Still marked as built: its totals are still served as they were.
    expect(await isStale(addressA)).toBe(false)

    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(1)
    expect((await totalsOf(addressB)).payments).toBe(2)
    expect((await totalsOf(addressA)).payments).toBe(1)
    // The one that failed isn't picked again straight away, in anyone's place.
    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(0)

    await new Promise(resolve => setTimeout(resolve, REBUILD_FAILURE_BACKOFF_MS + 50))
    await expect(rebuildAgedPaymentSummaries()).resolves.toBe(1)
    expect((await totalsOf(addressA)).payments).toBe(2)
  })
})

describe('refreshing a payment summary around txs', () => {
  beforeEach(async () => {
    await addTx(addressA, yesterday + 10, 7)
    await addTx(addressA, today + 10, 1)
    await rebuildAddressPaymentSummary(addressA)
  })

  it('picks up a new tx in its bucket without touching the rest', async () => {
    await addTx(addressA, today + 20, 2)
    // Not refreshed, so not expected to show up.
    await addTx(addressA, yesterday + 20, 100)

    await refreshPaymentSummaryForTimestamps(addressA, [today + 20])

    expect(await totalsOf(addressA)).toEqual({ payments: 3, usd: 7 * 3 + 3 * 2, cad: 7 * 6 + 3 * 4, lastPayment: today + 20 })
    expect(await isStale(addressA)).toBe(false)
  })

  it('counts a tx once after it moves to another timestamp', async () => {
    const id = await addTx(addressA, today + 5000, 2)
    await refreshPaymentSummaryForTimestamps(addressA, [today + 5000])
    expect((await totalsOf(addressA)).payments).toBe(3)

    await prisma.transaction.update({ where: { id }, data: { timestamp: today + 9000 } })
    await refreshPaymentSummaryForTimestamps(addressA, [today + 9000, today + 5000])

    expect(await totalsOf(addressA)).toEqual({ payments: 3, usd: 7 * 3 + 3 * 2, cad: 7 * 6 + 3 * 4, lastPayment: today + 9000 })
  })

  it('marks the address stale instead of failing when a refresh fails', async () => {
    await addTx(addressA, today + 20, 2)
    const transaction = jest.spyOn(prisma, '$transaction').mockRejectedValue(new Error('connection lost'))

    await expect(refreshPaymentSummariesForTxs([{ addressId: addressA, timestamp: today + 20 }])).resolves.toBeUndefined()
    transaction.mockRestore()

    expect(await isStale(addressA)).toBe(true)
    await rebuildPaymentSummaries([addressA])
    expect((await totalsOf(addressA)).payments).toBe(3)
  })

  it('marks the address stale when the txs are spread over too many buckets', async () => {
    const timestamps = Array.from({ length: 25 }, (_, i) => lastYear + i * PAYMENT_SUMMARY_BUCKET_SECONDS)
    for (const timestamp of timestamps) await addTx(addressA, timestamp, 1)

    await refreshPaymentSummariesForTxs(timestamps.map(timestamp => ({ addressId: addressA, timestamp })))

    expect(await isStale(addressA)).toBe(true)
    expect((await totalsOf(addressA)).payments).toBe(2)
  })
})

describe('reading payment summary totals', () => {
  it('groups payments by the days and months it is given', async () => {
    // 23:50 and 00:10 UTC around today's start: the same day in Kolkata
    // (UTC+5:30), different days in UTC.
    await addTx(addressA, today - 600, 1)
    await addTx(addressA, today + 600, 1)
    await addTx(addressA, lastYear + 10, 1)
    await rebuildAddressPaymentSummary(addressA)
    const byDay = async (timezone: string): Promise<Array<[day: string | undefined, payments: number]>> => {
      const dayStarts = [2, 1, 0].map(daysAgo => moment.tz(timezone).startOf('day').subtract(daysAgo, 'days'))
      const rows = await fetchPaymentSummaryTotals([addressA], dayStarts.map(d => d.unix()), [0])
      return rows
        .map((row): [string | undefined, number] => [row.dayIndex === undefined ? undefined : dayStarts[row.dayIndex].format('YYYY-MM-DD'), row.payments])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    }
    const kolkataDay = moment.tz(today * 1000, 'Asia/Kolkata').format('YYYY-MM-DD')

    expect(await byDay('UTC')).toEqual([
      [moment.utc(yesterday * 1000).format('YYYY-MM-DD'), 1],
      [moment.utc(today * 1000).format('YYYY-MM-DD'), 1],
      [undefined, 1]
    ])
    // 05:20 and 05:40 of the Kolkata day that started 5:30 before today (UTC)
    // did: Kolkata's today or yesterday, depending on the time this runs.
    expect(await byDay('Asia/Kolkata')).toEqual([
      [kolkataDay, 2],
      [undefined, 1]
    ])
  })

  it('leaves out what is older than the first month and reports the oldest bucket', async () => {
    await addTx(addressA, lastYear + 1000, 1)
    await addTx(addressA, today + 10, 1)
    await rebuildAddressPaymentSummary(addressA)

    const rows = await fetchPaymentSummaryTotals([addressA], [], [yesterday, today])

    expect(rows.map(row => [row.monthIndex, row.payments])).toEqual([[1, 1]])
    expect(await fetchOldestPaymentSummaryBucket([addressA, addressB])).toBe(lastYear + 1000 - ((lastYear + 1000) % PAYMENT_SUMMARY_BUCKET_SECONDS))
  })

  it('values payments at the current value of their prices', async () => {
    await addTx(addressA, today + 10, 10)
    await rebuildAddressPaymentSummary(addressA)
    expect(await totalsOf(addressA)).toEqual(expect.objectContaining({ usd: 20, cad: 40 }))

    // Today's price keeps changing during the day.
    await upsertPrice(today, USD_QUOTE_ID, 2.5)

    expect(await totalsOf(addressA)).toEqual(expect.objectContaining({ payments: 1, usd: 25, cad: 40 }))
  })

  it('does not count payments whose USD price is zero', async () => {
    await addTx(addressA, today + 10, 10)
    await addTx(addressA, yesterday + 10, 10)
    await rebuildAddressPaymentSummary(addressA)

    await upsertPrice(today, USD_QUOTE_ID, 0)

    expect(await totalsOf(addressA)).toEqual({ payments: 1, usd: 30, cad: 60, lastPayment: yesterday + 10 })
  })
})

describe('payment summaries through the transaction service', () => {
  const txData = (timestamp: number, confirmed: boolean): Prisma.TransactionUncheckedCreateInput => ({
    hash: 'payment-summary-test-upserted',
    addressId: addressA,
    amount: new Prisma.Decimal(8),
    timestamp,
    confirmed,
    isPayment: true
  })

  it('follows a tx from the mempool to its block and to its removal', async () => {
    await rebuildAddressPaymentSummary(addressA)

    const seen = await upsertTransaction(txData(today + 100, false))
    expect(seen.created).toBe(true)
    expect(await totalsOf(addressA)).toEqual({ payments: 1, usd: 16, cad: 32, lastPayment: today + 100 })

    // Confirmed in a block with a later time, in another bucket.
    await upsertTransaction(txData(today + 7000, true))
    expect(await totalsOf(addressA)).toEqual({ payments: 1, usd: 16, cad: 32, lastPayment: today + 7000 })
    expect(await isStale(addressA)).toBe(false)

    const tx = await prisma.transaction.findFirstOrThrow({
      where: { hash: 'payment-summary-test-upserted' },
      include: { address: true, prices: { include: { price: true } }, inputs: true }
    })
    await deleteTransactions([tx])
    expect(await totalsOf(addressA)).toEqual({ payments: 0, usd: 0, cad: 0, lastPayment: 0 })
  })
})

describe('the dashboard built from payment summaries', () => {
  it('reports the user\'s payments per period and per button', async () => {
    await addTx(addressA, today + 100, 10)
    await addTx(addressA, yesterday + 100, 5)
    await addTx(addressA, lastYear + 100, 1)
    await addTx(addressB, today + 200, 3)
    await rebuildPaymentSummaries([addressA, addressB])

    const data = await getUserDashboardData(USER_ID, 'UTC')

    expect(data.cacheRebuilding).toBeUndefined()
    expect(data.total.payments).toBe(4)
    expect(Number(data.total.revenue.usd)).toBe(10 * 2 + 5 * 3 + 1 * 5 + 3 * 2)
    expect(data.total.buttons).toBe(2)
    expect(data.sevenDays.payments.datasets[0].data.slice(-2)).toEqual([1, 2])
    expect(data.thirtyDays.totalPayments).toBe(3)
    expect(Number(data.thirtyDays.totalRevenue.cad)).toBe(10 * 4 + 5 * 6 + 3 * 4)
    expect(data.all.payments.labels[0]).toBe(moment.utc(lastYear * 1000).format('MMM YYYY'))
    expect(data.all.payments.labels[data.all.payments.labels.length - 1]).toBe(moment.utc().format('MMM YYYY'))
    expect(data.all.buttons[buttonOne].total.payments).toBe(4)
    expect(data.all.buttons[buttonTwo].total.payments).toBe(1)
    expect(data.all.buttons[buttonTwo].displayData.lastPayment).toBe(today + 200)

    const filtered = await getUserDashboardData(USER_ID, 'UTC', [buttonTwo])
    expect(filtered.filtered).toBe(true)
    expect(filtered.total.payments).toBe(1)
    expect(Object.keys(filtered.all.buttons)).toEqual([buttonTwo])
  })

  it('flags its data while an address\'s summary is stale, then stops once it is rebuilt', async () => {
    await addTx(addressA, today + 100, 10)

    const first = await getUserDashboardData(USER_ID, 'UTC')
    expect(first.cacheRebuilding).toBe(true)

    // The request started the rebuild in the background; this waits for it.
    await rebuildPaymentSummaries([addressA, addressB])
    const second = await getUserDashboardData(USER_ID, 'UTC')
    expect(second.cacheRebuilding).toBeUndefined()
    expect(second.total.payments).toBe(1)
  })
})
