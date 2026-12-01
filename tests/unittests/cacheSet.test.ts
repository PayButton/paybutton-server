import { CacheSet } from 'redis/index'
import { clearBalanceCache, updateBalanceCacheFromTx } from 'redis/balanceCache'
import { clearDashboardCache } from 'redis/dashboardCache'
import { invalidatePaymentSummaries, refreshPaymentSummariesForTxs } from 'services/paymentSummaryService'
import { fetchUsersForAddress, fetchUsersForAddresses } from 'services/userService'

jest.mock('redis/balanceCache', () => ({
  clearBalanceCache: jest.fn(),
  updateBalanceCacheFromTx: jest.fn(),
  getBalanceForAddress: jest.fn()
}))
jest.mock('redis/cacheGeneration', () => ({ bumpCacheGeneration: jest.fn() }))
jest.mock('redis/dashboardCache', () => ({
  clearDashboardCache: jest.fn(),
  getUserDashboardData: jest.fn()
}))
jest.mock('services/paymentSummaryService', () => ({
  invalidatePaymentSummaries: jest.fn(),
  refreshPaymentSummariesForTxs: jest.fn()
}))
jest.mock('services/userService', () => ({
  fetchUsersForAddress: jest.fn(),
  fetchUsersForAddresses: jest.fn()
}))

const tx = (addressId: string, timestamp: number): any => ({
  addressId,
  timestamp,
  address: { address: `ecash:${addressId}` }
})

// What each mock was called with, in call order across all of them.
const callOrder = (...mocks: Array<[name: string, mock: unknown]>): string[] =>
  mocks
    .flatMap(([name, mock]) => (mock as jest.Mock).mock.invocationCallOrder.map(order => ({ name, order })))
    .sort((a, b) => a.order - b.order)
    .map(call => call.name)

beforeEach(() => {
  jest.clearAllMocks()
  ;(fetchUsersForAddress as jest.Mock).mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }])
  ;(fetchUsersForAddresses as jest.Mock).mockResolvedValue([{ id: 'user-1' }])
})

describe('CacheSet.txCreation', () => {
  it('refreshes the summary where the tx is, then drops its users\' dashboards', async () => {
    await CacheSet.txCreation(tx('a', 1000))

    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledWith([{ addressId: 'a', timestamp: 1000 }])
    expect(updateBalanceCacheFromTx).toHaveBeenCalledTimes(1)
    expect((clearDashboardCache as jest.Mock).mock.calls.map(c => c[0])).toEqual(['user-1', 'user-2'])
    // A dashboard dropped before the summary is current could be rebuilt from the old one.
    expect(callOrder(['summary', refreshPaymentSummariesForTxs], ['dashboard', clearDashboardCache]))
      .toEqual(['summary', 'dashboard', 'dashboard'])
  })

  it('also refreshes where the tx was before, when it existed already', async () => {
    await CacheSet.txCreation(tx('a', 5000), 1000)

    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledWith([
      { addressId: 'a', timestamp: 5000 },
      { addressId: 'a', timestamp: 1000 }
    ])
  })
})

describe('CacheSet.txsCreation', () => {
  it('refreshes the summaries around created txs and drops the affected caches', async () => {
    const txs = [tx('a', 1000), tx('a', 2000), tx('b', 3000)]

    await CacheSet.txsCreation(txs)

    expect(invalidatePaymentSummaries).not.toHaveBeenCalled()
    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledWith(txs)
    expect(fetchUsersForAddresses).toHaveBeenCalledWith(['ecash:a', 'ecash:b'])
    expect(clearDashboardCache).toHaveBeenCalledWith('user-1')
    expect((clearBalanceCache as jest.Mock).mock.calls.map(c => c[0])).toEqual(['ecash:a', 'ecash:b'])
  })

  it('marks stale, instead of refreshing, the addresses whose existing txs were changed', async () => {
    const txs = [tx('a', 1000), tx('b', 3000)]

    await CacheSet.txsCreation(txs, ['b'])

    expect(invalidatePaymentSummaries).toHaveBeenCalledWith({ addressIds: ['b'] })
    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledWith([txs[0]])
  })
})

describe('CacheSet.txsDeletion', () => {
  it('refreshes the summaries where the deleted txs were and drops the affected caches', async () => {
    const txs = [tx('a', 1000)]

    await CacheSet.txsDeletion(txs)

    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledWith(txs)
    expect(clearDashboardCache).toHaveBeenCalledWith('user-1')
    expect(clearBalanceCache).toHaveBeenCalledWith('ecash:a')
  })
})

describe('CacheSet.addressesSynced', () => {
  it('marks the addresses\' summaries stale and drops their balances and users\' dashboards', async () => {
    await CacheSet.addressesSynced(['ecash:a', 'ecash:b'])

    expect(invalidatePaymentSummaries).toHaveBeenCalledWith({ addresses: ['ecash:a', 'ecash:b'] })
    expect((clearBalanceCache as jest.Mock).mock.calls.map(c => c[0])).toEqual(['ecash:a', 'ecash:b'])
    expect(clearDashboardCache).toHaveBeenCalledWith('user-1')
    expect(callOrder(['summary', invalidatePaymentSummaries], ['dashboard', clearDashboardCache]))
      .toEqual(['summary', 'dashboard'])
  })

  it('does nothing for an empty list', async () => {
    await CacheSet.addressesSynced([])

    expect(invalidatePaymentSummaries).not.toHaveBeenCalled()
    expect(fetchUsersForAddresses).not.toHaveBeenCalled()
  })
})

describe('CacheSet paybutton changes', () => {
  it('drop only the owner\'s dashboard', async () => {
    await CacheSet.paybuttonCreation({ userId: 'user-9' })
    await CacheSet.paybuttonUpdate({ userId: 'user-9' })
    await CacheSet.paybuttonDeletion({ userId: 'user-9' })

    expect((clearDashboardCache as jest.Mock).mock.calls.map(c => c[0])).toEqual(['user-9', 'user-9', 'user-9'])
    expect(invalidatePaymentSummaries).not.toHaveBeenCalled()
    expect(refreshPaymentSummariesForTxs).not.toHaveBeenCalled()
  })
})
