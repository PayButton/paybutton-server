import { invalidateCachesAfterBlockchainSync } from '../../jobs/workers'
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
jest.mock('../../services/chronikService', () => ({ multiBlockchainClient: {} }))
jest.mock('../../services/transactionService', () => ({ connectAllTransactionsToPrices: jest.fn() }))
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
