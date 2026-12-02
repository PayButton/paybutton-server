import { redis } from './clientInstance'
import { ChartData, DashboardData, PaymentDataByButton, PeriodData } from './types'
import { Prisma } from '@prisma/client'
import moment from 'moment-timezone'
import { XEC_NETWORK_ID, BCH_NETWORK_ID, DASHBOARD_CACHE_TTL_SECONDS } from 'constants/index'
import { QuoteValues } from 'services/priceService'
import { fetchPaybuttonArrayByUserId, PaybuttonWithAddresses } from 'services/paybuttonService'
import {
  fetchOldestPaymentSummaryBucket,
  fetchPaymentSummaryTotals,
  fetchStalePaymentSummaryAddressIds,
  rebuildPaymentSummaries
} from 'services/paymentSummaryService'

const CHART_COLORS = { revenue: '#66fe91', payments: '#669cfe' }
const THIRTY_DAYS = 30
const SEVEN_DAYS = 7
const MONTHS_IN_YEAR = 12

// USERID:dashboard
const getDashboardSummaryKey = (userId: string): string => {
  return `${userId}:dashboard`
}

interface Totals {
  payments: number
  usd: Prisma.Decimal
  cad: Prisma.Decimal
  lastPayment: number
}

const emptyTotals = (): Totals => ({
  payments: 0,
  usd: new Prisma.Decimal(0),
  cad: new Prisma.Decimal(0),
  lastPayment: 0
})

const addTotals = (into: Totals, totals: Totals): void => {
  into.payments += totals.payments
  into.usd = into.usd.plus(totals.usd)
  into.cad = into.cad.plus(totals.cad)
  into.lastPayment = Math.max(into.lastPayment, totals.lastPayment)
}

const sumTotals = (list: Totals[]): Totals => {
  const sum = emptyTotals()
  list.forEach(totals => addTotals(sum, totals))
  return sum
}

const toQuoteValues = (totals: Totals): QuoteValues => ({ usd: totals.usd, cad: totals.cad })

const getChartData = (labels: string[], data: number[] | QuoteValues[], borderColor: string): ChartData => ({
  isMultiQuote: data.length > 0 && typeof data[0] !== 'number',
  labels,
  datasets: [{ data, borderColor }]
})

/** The timezone to group payments by: the given one if it is a known zone, else UTC. */
const resolveTimezone = (timezone?: string): string => {
  return timezone !== undefined && timezone !== '' && moment.tz.zone(timezone) !== null ? timezone : 'UTC'
}

// An address's totals for each of the days and months the dashboard covers.
interface AddressSeries {
  days: Totals[]
  months: Totals[]
}

/**
 * Period data for the last `count` entries of the day or month series: the
 * charts add up every address once, the leaderboard adds up each button's
 * addresses (so an address on two buttons counts for both).
 */
const buildPeriodData = (
  buttons: PaybuttonWithAddresses[],
  seriesByAddressId: Map<string, AddressSeries>,
  kind: keyof AddressSeries,
  count: number,
  labels: string[]
): PeriodData => {
  const periodOf = (series: AddressSeries): Totals[] => count === 0 ? [] : series[kind].slice(-count)

  const chartTotals = Array.from({ length: count }, emptyTotals)
  for (const series of seriesByAddressId.values()) {
    periodOf(series).forEach((totals, i) => addTotals(chartTotals[i], totals))
  }

  const buttonData: PaymentDataByButton = {}
  for (const button of buttons) {
    const buttonTotals = emptyTotals()
    let isXec = false
    let isBch = false
    for (const { address } of button.addresses) {
      const series = seriesByAddressId.get(address.id)
      if (series === undefined) continue
      const addressTotals = sumTotals(periodOf(series))
      if (addressTotals.payments === 0) continue
      addTotals(buttonTotals, addressTotals)
      isXec = isXec || address.networkId === XEC_NETWORK_ID
      isBch = isBch || address.networkId === BCH_NETWORK_ID
    }
    if (buttonTotals.payments === 0) continue
    buttonData[button.id] = {
      displayData: {
        name: button.name,
        id: button.id,
        providerUserId: button.providerUserId,
        isXec,
        isBch,
        lastPayment: buttonTotals.lastPayment
      },
      total: {
        revenue: toQuoteValues(buttonTotals),
        payments: buttonTotals.payments
      }
    }
  }

  const periodTotals = sumTotals(chartTotals)
  return {
    revenue: getChartData(labels, chartTotals.map(toQuoteValues), CHART_COLORS.revenue),
    payments: getChartData(labels, chartTotals.map(totals => totals.payments), CHART_COLORS.payments),
    totalRevenue: toQuoteValues(periodTotals),
    totalPayments: periodTotals.payments,
    buttons: buttonData
  }
}

/**
 * Builds the user's dashboard from their addresses' payment summaries. Days
 * and months are the ones of `timezone`. If any of the addresses' summaries is
 * stale, its rebuild is started in the background and the data (built from
 * what there is) is flagged with `cacheRebuilding`.
 */
export const generateDashboardData = async (userId: string, timezone: string, paybuttonIds?: string[]): Promise<DashboardData> => {
  const filtered = paybuttonIds !== undefined && paybuttonIds.length > 0
  const userButtons = await fetchPaybuttonArrayByUserId(userId)
  const buttons = filtered ? userButtons.filter(button => paybuttonIds.includes(button.id)) : userButtons
  const addressIds = [...new Set(buttons.flatMap(button => button.addresses.map(conn => conn.address.id)))]

  const staleAddressIds = await fetchStalePaymentSummaryAddressIds(addressIds)
  if (staleAddressIds.length > 0) {
    void rebuildPaymentSummaries(staleAddressIds)
  }

  const today = moment.tz(timezone).startOf('day')
  const thisMonth = moment.tz(timezone).startOf('month')
  const oldestBucket = await fetchOldestPaymentSummaryBucket(addressIds)
  // Months from the oldest payment's to the current one, for the "All" period.
  const allMonthsCount = oldestBucket === undefined
    ? 0
    : Math.max(1, thisMonth.diff(moment.tz(oldestBucket * 1000, timezone).startOf('month'), 'months') + 1)
  const monthsCount = Math.max(allMonthsCount, MONTHS_IN_YEAR)

  const days = Array.from({ length: THIRTY_DAYS }, (_, i) => today.clone().subtract(THIRTY_DAYS - 1 - i, 'days'))
  const months = Array.from({ length: monthsCount }, (_, i) => thisMonth.clone().subtract(monthsCount - 1 - i, 'months'))

  const seriesByAddressId = new Map<string, AddressSeries>()
  const rows = await fetchPaymentSummaryTotals(addressIds, days.map(day => day.unix()), months.map(month => month.unix()))
  for (const row of rows) {
    let series = seriesByAddressId.get(row.addressId)
    if (series === undefined) {
      series = {
        days: Array.from({ length: THIRTY_DAYS }, emptyTotals),
        months: Array.from({ length: monthsCount }, emptyTotals)
      }
      seriesByAddressId.set(row.addressId, series)
    }
    addTotals(series.months[row.monthIndex], row)
    if (row.dayIndex !== undefined) addTotals(series.days[row.dayIndex], row)
  }

  const dayLabels = days.map(day => day.format('M/D'))
  const thirtyDays = buildPeriodData(buttons, seriesByAddressId, 'days', THIRTY_DAYS, dayLabels)
  const sevenDays = buildPeriodData(buttons, seriesByAddressId, 'days', SEVEN_DAYS, dayLabels.slice(-SEVEN_DAYS))
  const year = buildPeriodData(
    buttons, seriesByAddressId, 'months', MONTHS_IN_YEAR,
    months.slice(-MONTHS_IN_YEAR).map(month => month.format('MMM'))
  )
  const all = buildPeriodData(
    buttons, seriesByAddressId, 'months', allMonthsCount,
    allMonthsCount === 0 ? [] : months.slice(-allMonthsCount).map(month => month.format('MMM YYYY'))
  )

  return {
    thirtyDays,
    sevenDays,
    year,
    all,
    total: {
      revenue: all.totalRevenue,
      payments: all.totalPayments,
      buttons: Object.keys(all.buttons).length
    },
    filtered,
    ...(staleAddressIds.length > 0 ? { cacheRebuilding: true } : {})
  }
}

export const getUserDashboardData = async function (userId: string, timezone: string, paybuttonIds?: string[]): Promise<DashboardData> {
  const resolvedTimezone = resolveTimezone(timezone)
  const filtered = paybuttonIds !== undefined && paybuttonIds.length > 0
  if (!filtered) {
    const cached = await getCachedDashboardData(userId, resolvedTimezone)
    if (cached !== null) return cached
  }
  const dashboardData = await generateDashboardData(userId, resolvedTimezone, paybuttonIds)
  // Not while summaries are being rebuilt: the next request should pick up
  // their progress instead of what was there a minute ago.
  if (!filtered && dashboardData.cacheRebuilding !== true) {
    await cacheDashboardData(userId, resolvedTimezone, dashboardData)
  }
  return dashboardData
}

interface CachedDashboard {
  timezone: string
  dashboardData: DashboardData
}

export const cacheDashboardData = async (userId: string, timezone: string, dashboardData: DashboardData): Promise<void> => {
  const key = getDashboardSummaryKey(userId)
  const cached: CachedDashboard = { timezone, dashboardData }
  await redis.set(key, JSON.stringify(cached), 'EX', DASHBOARD_CACHE_TTL_SECONDS)
}

/** The user's cached dashboard, if there is one and it was built for this timezone. */
export const getCachedDashboardData = async (userId: string, timezone: string): Promise<DashboardData | null> => {
  const key = getDashboardSummaryKey(userId)
  const dashboardString = await redis.get(key)
  if (dashboardString === null) return null
  const cached: Partial<CachedDashboard> = JSON.parse(dashboardString)
  if (cached.timezone !== timezone || cached.dashboardData === undefined) return null
  return cached.dashboardData
}

export const clearDashboardCache = async (userId: string): Promise<void> => {
  const key = getDashboardSummaryKey(userId)
  await redis.del(key, () => {})
}
