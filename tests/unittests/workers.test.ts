import { invalidateCachesAfterBlockchainSync, verifyUnconfirmedTransactions } from '../../jobs/workers'
import { multiBlockchainClient } from '../../services/chronikService'
import { fetchUnconfirmedTransactionsToRecheck } from '../../services/transactionService'
import { UNCONFIRMED_TX_CHECK_MAX_PER_RUN, UNCONFIRMED_TX_CHECK_MIN_AGE_SECONDS } from '../../constants/index'
import { invalidatePaymentSummaries } from '../../services/paymentSummaryService'
import { clearBalanceCache } from '../../redis/balanceCache'
import { clearDashboardCache } from '../../redis/dashboardCache'
import { fetchAllAddresses } from '../../services/addressService'
import { fetchAllUsers, fetchUsersForAddresses } from '../../services/userService'

jest.mock('bullmq', () => ({ Worker: jest.fn() }))
jest.mock('../../redis/clientInstance', () => ({ redisBullMQ: {} }))
jest.mock('../../services/paymentSummaryService', () => ({
  invalidatePaymentSummaries: jest.fn(),
  rebuildAgedPaymentSummaries: jest.fn(),
  rebuildStalePaymentSummaries: jest.fn()
}))
jest.mock('../../redis/balanceCache', () => ({ clearBalanceCache: jest.fn() }))
jest.mock('../../redis/dashboardCache', () => ({ clearDashboardCache: jest.fn() }))
jest.mock('../../services/addressService', () => ({ fetchAllAddresses: jest.fn() }))
jest.mock('../../services/userService', () => ({
  fetchAllUsers: jest.fn(),
  fetchUsersForAddresses: jest.fn()
}))
jest.mock('../../services/clientPaymentService', () => ({ cleanupExpiredClientPayments: jest.fn() }))
jest.mock('../../services/chronikService', () => ({ multiBlockchainClient: { recheckUnconfirmedTransaction: jest.fn() } }))
jest.mock('../../services/transactionService', () => ({
  connectAllTransactionsToPrices: jest.fn(),
  fetchUnconfirmedTransactionsToRecheck: jest.fn()
}))
jest.mock('../../services/priceService', () => ({}))
jest.mock('../../services/triggerService', () => ({ retryTriggerPost: jest.fn() }))

describe('invalidateCachesAfterBlockchainSync', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('only invalidates the changed addresses and the dashboards of their users', async () => {
    ;(fetchUsersForAddresses as jest.Mock).mockResolvedValue([{ id: 'user-1' }])

    await invalidateCachesAfterBlockchainSync(['ecash:a', 'ecash:b', 'ecash:a'])

    expect(fetchAllAddresses).not.toHaveBeenCalled()
    expect(fetchAllUsers).not.toHaveBeenCalled()
    expect(invalidatePaymentSummaries).toHaveBeenCalledTimes(1)
    expect(invalidatePaymentSummaries).toHaveBeenCalledWith({ addresses: ['ecash:a', 'ecash:b'] })
    expect((clearBalanceCache as jest.Mock).mock.calls.map(c => c[0] as string).sort((a, b) => a.localeCompare(b))).toEqual(['ecash:a', 'ecash:b'])
    expect(fetchUsersForAddresses).toHaveBeenCalledWith(['ecash:a', 'ecash:b'])
    expect(clearDashboardCache).toHaveBeenCalledTimes(1)
    expect(clearDashboardCache).toHaveBeenCalledWith('user-1')
  })

  it('clears nothing when no address changed', async () => {
    ;(fetchUsersForAddresses as jest.Mock).mockResolvedValue([])

    await invalidateCachesAfterBlockchainSync([])

    expect(invalidatePaymentSummaries).toHaveBeenCalledWith({ addresses: [] })
    expect(clearBalanceCache).not.toHaveBeenCalled()
    expect(clearDashboardCache).not.toHaveBeenCalled()
  })

  it('falls back to invalidating everything when the changed addresses are unknown', async () => {
    ;(fetchAllAddresses as jest.Mock).mockResolvedValue([{ address: 'ecash:a' }, { address: 'ecash:c' }])
    ;(fetchAllUsers as jest.Mock).mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }])

    await invalidateCachesAfterBlockchainSync(undefined)

    expect(invalidatePaymentSummaries).toHaveBeenCalledWith('all')
    expect((clearBalanceCache as jest.Mock).mock.calls.map(c => c[0] as string).sort((a, b) => a.localeCompare(b))).toEqual(['ecash:a', 'ecash:c'])
    expect(fetchUsersForAddresses).not.toHaveBeenCalled()
    expect(clearDashboardCache).toHaveBeenCalledTimes(2)
  })

  it('still drops balance and dashboard caches when marking the summaries stale fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    ;(invalidatePaymentSummaries as jest.Mock).mockRejectedValueOnce(new Error('db down'))
    ;(fetchUsersForAddresses as jest.Mock).mockResolvedValue([{ id: 'user-1' }])

    await expect(invalidateCachesAfterBlockchainSync(['ecash:a'])).resolves.toBeUndefined()

    expect(clearBalanceCache).toHaveBeenCalledWith('ecash:a')
    expect(clearDashboardCache).toHaveBeenCalledWith('user-1')
  })
})

describe('verifyUnconfirmedTransactions', () => {
  const NOW = 1_700_000_000
  const recheck = multiBlockchainClient.recheckUnconfirmedTransaction as jest.Mock
  const fetchToRecheck = fetchUnconfirmedTransactionsToRecheck as jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000)
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('only fetches txs older than the minimum age, capped per run', async () => {
    fetchToRecheck.mockResolvedValue([])

    const summary = await verifyUnconfirmedTransactions()

    expect(fetchToRecheck).toHaveBeenCalledWith(NOW - UNCONFIRMED_TX_CHECK_MIN_AGE_SECONDS, UNCONFIRMED_TX_CHECK_MAX_PER_RUN)
    expect(recheck).not.toHaveBeenCalled()
    expect(summary).toEqual({ checked: 0, confirmed: 0, orphaned: 0, stillUnconfirmed: 0, failed: 0 })
  })

  it('rechecks each tx on its own network, one at a time, and counts the outcomes', async () => {
    fetchToRecheck.mockResolvedValue([
      { hash: 'conf', networkId: 1, timestamp: NOW - 3600 },
      { hash: 'orph', networkId: 2, timestamp: NOW - 3600 },
      { hash: 'mempool', networkId: 1, timestamp: NOW - 3600 }
    ])
    let inFlight = 0
    let maxInFlight = 0
    recheck.mockImplementation(async (hash: string) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setImmediate(resolve))
      inFlight -= 1
      return { conf: 'confirmed', orph: 'orphaned', mempool: 'unconfirmed' }[hash]
    })

    const summary = await verifyUnconfirmedTransactions()

    expect(recheck.mock.calls).toEqual([
      ['conf', 'ecash'],
      ['orph', 'bitcoincash'],
      ['mempool', 'ecash']
    ])
    expect(maxInFlight).toBe(1)
    expect(summary).toEqual({ checked: 3, confirmed: 1, orphaned: 1, stillUnconfirmed: 1, failed: 0 })
  })

  it('keeps going when a lookup fails, leaving that tx for the next run', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    fetchToRecheck.mockResolvedValue([
      { hash: 'bad', networkId: 1, timestamp: NOW - 3600 },
      { hash: 'good', networkId: 1, timestamp: NOW - 3600 }
    ])
    recheck
      .mockRejectedValueOnce(new Error('Error connecting to known Chronik instances'))
      .mockResolvedValueOnce('confirmed')

    const summary = await verifyUnconfirmedTransactions()

    expect(recheck).toHaveBeenCalledTimes(2)
    expect(summary).toEqual({ checked: 2, confirmed: 1, orphaned: 0, stillUnconfirmed: 0, failed: 1 })
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('bad'))
  })

  it('warns about txs that have been in the mempool for over a day', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    fetchToRecheck.mockResolvedValue([
      { hash: 'old', networkId: 1, timestamp: NOW - 2 * 24 * 3600 },
      { hash: 'recent', networkId: 1, timestamp: NOW - 3600 }
    ])
    recheck.mockResolvedValue('unconfirmed')

    await verifyUnconfirmedTransactions()

    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('old'))
  })
})
