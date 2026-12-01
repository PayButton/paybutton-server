import { Prisma } from '@prisma/client'
import moment from 'moment-timezone'
import { generateDashboardData, getUserDashboardData } from 'redis/dashboardCache'
import { DASHBOARD_CACHE_TTL_SECONDS } from 'constants/index'
import * as paybuttonService from 'services/paybuttonService'
import * as paymentSummaryService from 'services/paymentSummaryService'
import { PaymentSummaryTotals } from 'services/paymentSummaryService'

const store = new Map<string, { value: string, ttl?: number }>()
jest.mock('redis/clientInstance', () => ({
  redis: {
    get: async (key: string) => store.get(key)?.value ?? null,
    set: async (key: string, value: string, mode?: string, ttl?: number) => {
      store.set(key, { value, ttl: mode === 'EX' ? ttl : undefined })
    },
    del: async (key: string) => { store.delete(key) }
  }
}))

jest.mock('services/paybuttonService', () => ({
  fetchPaybuttonArrayByUserId: jest.fn()
}))

jest.mock('services/paymentSummaryService', () => ({
  fetchOldestPaymentSummaryBucket: jest.fn(),
  fetchPaymentSummaryTotals: jest.fn(),
  fetchStalePaymentSummaryAddressIds: jest.fn(),
  rebuildPaymentSummaries: jest.fn()
}))

const fetchButtons = paybuttonService.fetchPaybuttonArrayByUserId as jest.Mock
const fetchOldest = paymentSummaryService.fetchOldestPaymentSummaryBucket as jest.Mock
const fetchTotals = paymentSummaryService.fetchPaymentSummaryTotals as jest.Mock
const fetchStale = paymentSummaryService.fetchStalePaymentSummaryAddressIds as jest.Mock
const rebuild = paymentSummaryService.rebuildPaymentSummaries as jest.Mock

const button = (id: string, addresses: Array<{ id: string, networkId: number }>): unknown => ({
  id,
  name: `name of ${id}`,
  providerUserId: 'user-1',
  addresses: addresses.map(address => ({ address }))
})

const totals = (
  addressId: string,
  monthIndex: number,
  dayIndex: number | undefined,
  payments: number,
  usd: number,
  lastPayment = 1000
): PaymentSummaryTotals => ({
  addressId,
  monthIndex,
  dayIndex,
  payments,
  usd: new Prisma.Decimal(usd),
  cad: new Prisma.Decimal(usd * 2),
  lastPayment
})

// 2026-06-15 12:00 UTC: mid-month, so "a few days ago" stays within the month.
const NOW = Date.UTC(2026, 5, 15, 12)

// Decimals to numbers, as the charts end up showing them.
const usdOf = (values: unknown[]): number[] => values.map(v => Number((v as { usd: Prisma.Decimal }).usd))

beforeEach(() => {
  store.clear()
  jest.clearAllMocks()
  jest.useFakeTimers({ now: NOW })
  fetchStale.mockResolvedValue([])
  rebuild.mockResolvedValue(0)
  fetchButtons.mockResolvedValue([
    button('button-1', [{ id: 'address-a', networkId: 1 }, { id: 'address-shared', networkId: 2 }]),
    button('button-2', [{ id: 'address-shared', networkId: 2 }])
  ])
  // Oldest payment in April 2026: "All" spans April, May and June.
  fetchOldest.mockResolvedValue(Date.UTC(2026, 3, 20) / 1000)
  // Month indexes are positions in the 12 months ending in June (11 = June);
  // day indexes are positions in the 30 days ending today (29 = today).
  fetchTotals.mockResolvedValue([
    totals('address-a', 9, undefined, 2, 10, 100),
    totals('address-a', 11, undefined, 1, 5, 200),
    totals('address-a', 11, 29, 3, 30, 400),
    totals('address-a', 11, 20, 4, 40, 300),
    totals('address-shared', 10, undefined, 5, 50, 500),
    totals('address-shared', 11, 28, 1, 1, 600)
  ])
})

afterEach(() => {
  jest.useRealTimers()
})

describe('generateDashboardData', () => {
  it('asks for the totals of the user\'s addresses by the days and months of their timezone', async () => {
    await generateDashboardData('user-1', 'Asia/Kolkata')

    const [addressIds, dayStarts, monthStarts] = fetchTotals.mock.calls[0]
    expect(addressIds).toEqual(['address-a', 'address-shared'])
    expect(dayStarts).toHaveLength(30)
    expect(dayStarts[29]).toBe(moment.tz('2026-06-15 00:00', 'Asia/Kolkata').unix())
    expect(dayStarts[0]).toBe(moment.tz('2026-05-17 00:00', 'Asia/Kolkata').unix())
    expect(monthStarts).toHaveLength(12)
    expect(monthStarts[11]).toBe(moment.tz('2026-06-01 00:00', 'Asia/Kolkata').unix())
    expect(monthStarts[0]).toBe(moment.tz('2025-07-01 00:00', 'Asia/Kolkata').unix())
  })

  it('charts each period from the day and month totals, counting each address once', async () => {
    const data = await generateDashboardData('user-1', 'UTC')

    expect(data.thirtyDays.payments.labels).toHaveLength(30)
    expect(data.thirtyDays.payments.labels.slice(-2)).toEqual(['6/14', '6/15'])
    expect(data.thirtyDays.payments.datasets[0].data.slice(-10)).toEqual([4, 0, 0, 0, 0, 0, 0, 0, 1, 3])
    expect(data.thirtyDays.totalPayments).toBe(8)
    expect(Number(data.thirtyDays.totalRevenue.usd)).toBe(71)
    expect(Number(data.thirtyDays.totalRevenue.cad)).toBe(142)

    expect(data.sevenDays.payments.labels).toEqual(['6/9', '6/10', '6/11', '6/12', '6/13', '6/14', '6/15'])
    expect(data.sevenDays.payments.datasets[0].data).toEqual([0, 0, 0, 0, 0, 1, 3])
    expect(usdOf(data.sevenDays.revenue.datasets[0].data)).toEqual([0, 0, 0, 0, 0, 1, 30])
    expect(data.sevenDays.totalPayments).toBe(4)

    expect(data.year.payments.labels).toEqual(['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'])
    expect(data.year.payments.datasets[0].data).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 5, 9])
    expect(data.year.totalPayments).toBe(16)

    expect(data.all.payments.labels).toEqual(['Apr 2026', 'May 2026', 'Jun 2026'])
    expect(data.all.payments.datasets[0].data).toEqual([2, 5, 9])
    expect(usdOf(data.all.revenue.datasets[0].data)).toEqual([10, 50, 76])
    expect(data.all.revenue.isMultiQuote).toBe(true)
    expect(data.all.payments.isMultiQuote).toBe(false)

    expect(data.total.payments).toBe(16)
    expect(Number(data.total.revenue.usd)).toBe(136)
    expect(data.total.buttons).toBe(2)
    expect(data.filtered).toBe(false)
    expect(data.cacheRebuilding).toBeUndefined()
  })

  it('totals each button over its own addresses, so a shared address counts for both', async () => {
    const data = await generateDashboardData('user-1', 'UTC')

    expect(data.all.buttons['button-1'].total.payments).toBe(16)
    expect(Number(data.all.buttons['button-1'].total.revenue.usd)).toBe(136)
    expect(data.all.buttons['button-1'].displayData).toEqual({
      name: 'name of button-1',
      id: 'button-1',
      providerUserId: 'user-1',
      isXec: true,
      isBch: true,
      lastPayment: 600
    })
    expect(data.all.buttons['button-2'].total.payments).toBe(6)
    expect(data.all.buttons['button-2'].displayData.isXec).toBe(false)
    expect(data.all.buttons['button-2'].displayData.isBch).toBe(true)

    // Only what falls in the period: in the last 7 days button-1 got payments
    // on its eCash address today and on the shared BCH address yesterday.
    expect(data.sevenDays.buttons['button-1'].total.payments).toBe(4)
    expect(data.sevenDays.buttons['button-1'].displayData.lastPayment).toBe(600)
    expect(data.sevenDays.buttons['button-2'].total.payments).toBe(1)
  })

  it('leaves out of a period the buttons with no payments in it', async () => {
    fetchTotals.mockResolvedValue([
      totals('address-a', 9, undefined, 2, 10),
      totals('address-shared', 11, 29, 1, 1)
    ])

    const data = await generateDashboardData('user-1', 'UTC')

    // address-a (only on button-1) was last paid in April.
    expect(Object.keys(data.all.buttons).sort()).toEqual(['button-1', 'button-2'])
    expect(data.all.buttons['button-1'].displayData.isXec).toBe(true)
    expect(data.sevenDays.buttons['button-1'].displayData.isXec).toBe(false)
    expect(data.sevenDays.buttons['button-1'].total.payments).toBe(1)
  })

  it('covers only the selected buttons\' addresses when filtered', async () => {
    fetchTotals.mockResolvedValue([totals('address-shared', 10, undefined, 5, 50)])

    const data = await generateDashboardData('user-1', 'UTC', ['button-2'])

    expect(fetchTotals.mock.calls[0][0]).toEqual(['address-shared'])
    expect(fetchOldest).toHaveBeenCalledWith(['address-shared'])
    expect(Object.keys(data.all.buttons)).toEqual(['button-2'])
    expect(data.total).toEqual(expect.objectContaining({ payments: 5, buttons: 1 }))
    expect(data.filtered).toBe(true)
  })

  it('returns empty periods for a user without payments', async () => {
    fetchOldest.mockResolvedValue(undefined)
    fetchTotals.mockResolvedValue([])

    const data = await generateDashboardData('user-1', 'UTC')

    expect(data.all.payments.labels).toEqual([])
    expect(data.all.payments.datasets[0].data).toEqual([])
    expect(data.all.revenue.isMultiQuote).toBe(false)
    expect(data.year.payments.datasets[0].data).toEqual(Array(12).fill(0))
    expect(data.thirtyDays.payments.datasets[0].data).toEqual(Array(30).fill(0))
    expect(data.total).toEqual({ revenue: { usd: new Prisma.Decimal(0), cad: new Prisma.Decimal(0) }, payments: 0, buttons: 0 })
  })

  it('spans "All" over more than a year when the oldest payment is older', async () => {
    fetchOldest.mockResolvedValue(Date.UTC(2024, 11, 31, 23, 45) / 1000)
    fetchTotals.mockResolvedValue([totals('address-a', 0, undefined, 1, 1)])

    const data = await generateDashboardData('user-1', 'UTC')

    // December 2024 to June 2026.
    expect(fetchTotals.mock.calls[0][2]).toHaveLength(19)
    expect(data.all.payments.labels[0]).toBe('Dec 2024')
    expect(data.all.payments.datasets[0].data).toEqual([1, ...Array(18).fill(0)])
    expect(data.year.payments.datasets[0].data).toEqual(Array(12).fill(0))
  })

  it('flags the data and starts rebuilding when an address\'s summary is stale', async () => {
    fetchStale.mockResolvedValue(['address-shared'])

    const data = await generateDashboardData('user-1', 'UTC')

    expect(data.cacheRebuilding).toBe(true)
    expect(rebuild).toHaveBeenCalledWith(['address-shared'])
    // What is already summarized is still served.
    expect(data.total.payments).toBe(16)
  })
})

describe('getUserDashboardData', () => {
  it('caches the dashboard for a short time and serves it from there', async () => {
    const first = await getUserDashboardData('user-1', 'UTC')
    const second = await getUserDashboardData('user-1', 'UTC')

    expect(fetchTotals).toHaveBeenCalledTimes(1)
    expect(second.total.payments).toBe(first.total.payments)
    expect(store.get('user-1:dashboard')?.ttl).toBe(DASHBOARD_CACHE_TTL_SECONDS)
  })

  it('does not serve a dashboard cached for another timezone', async () => {
    await getUserDashboardData('user-1', 'UTC')
    await getUserDashboardData('user-1', 'Asia/Tokyo')

    expect(fetchTotals).toHaveBeenCalledTimes(2)
  })

  it('never caches or serves from cache a dashboard filtered by buttons', async () => {
    await getUserDashboardData('user-1', 'UTC')
    await getUserDashboardData('user-1', 'UTC', ['button-2'])
    await getUserDashboardData('user-1', 'UTC', ['button-2'])

    expect(fetchTotals).toHaveBeenCalledTimes(3)
    expect(JSON.parse(store.get('user-1:dashboard')?.value ?? '{}').dashboardData.filtered).toBe(false)
  })

  it('does not cache a dashboard built while summaries are being rebuilt', async () => {
    fetchStale.mockResolvedValue(['address-a'])

    await getUserDashboardData('user-1', 'UTC')

    expect(store.has('user-1:dashboard')).toBe(false)
  })

  it('falls back to UTC for a missing or unknown timezone', async () => {
    await getUserDashboardData('user-1', undefined as unknown as string)
    await getUserDashboardData('user-1', 'Not/AZone')

    const utcToday = moment.tz('2026-06-15 00:00', 'UTC').unix()
    expect(fetchTotals.mock.calls[0][1][29]).toBe(utcToday)
    // The second call found the first one's UTC dashboard in the cache.
    expect(fetchTotals).toHaveBeenCalledTimes(1)
  })

  it('ignores a cached value that is not in the current format', async () => {
    store.set('user-1:dashboard', { value: JSON.stringify({ total: { payments: 999 } }) })

    const data = await getUserDashboardData('user-1', 'UTC')

    expect(data.total.payments).toBe(16)
  })
})
