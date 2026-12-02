import { CacheSet } from 'redis/index'
import { clearBalanceCache } from 'redis/balanceCache'
import { clearDashboardCache } from 'redis/dashboardCache'
import { invalidatePaymentSummaries, refreshPaymentSummariesForTxs } from 'services/paymentSummaryService'
import { fetchUsersForAddresses } from 'services/userService'

jest.mock('redis/balanceCache', () => ({
  clearBalanceCache: jest.fn(),
  getBalanceForAddress: jest.fn()
}))
jest.mock('redis/dashboardCache', () => ({
  clearDashboardCache: jest.fn(),
  getUserDashboardData: jest.fn()
}))
jest.mock('services/paymentSummaryService', () => ({
  invalidatePaymentSummaries: jest.fn(),
  refreshPaymentSummariesForTxs: jest.fn()
}))
jest.mock('services/userService', () => ({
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
  ;(fetchUsersForAddresses as jest.Mock).mockResolvedValue([{ id: 'user-1' }])
})

describe('CacheSet.txCreation', () => {
  beforeEach(() => {
    ;(fetchUsersForAddresses as jest.Mock).mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }])
  })

  it('refreshes the summary where the tx is, then drops its users\' dashboards', async () => {
    await CacheSet.txCreation(tx('a', 1000))

    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledWith([{ addressId: 'a', timestamp: 1000 }])
    expect(clearBalanceCache).toHaveBeenCalledWith('ecash:a')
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

  it('drops the cached balance instead of adding the tx to it, so a tx seen twice is counted once', async () => {
    // First seen in the mempool, then again when its block confirms it.
    await CacheSet.txCreation(tx('a', 1000))
    await CacheSet.txCreation(tx('a', 5000), 1000)

    expect((clearBalanceCache as jest.Mock).mock.calls.map(c => c[0])).toEqual(['ecash:a', 'ecash:a'])
  })

  it('still refreshes the summary and drops the dashboards when the balance can\'t be dropped', async () => {
    ;(clearBalanceCache as jest.Mock).mockRejectedValueOnce(new Error('redis down'))

    await expect(CacheSet.txCreation(tx('a', 1000))).rejects.toThrow('redis down')

    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledTimes(1)
    expect(clearDashboardCache).toHaveBeenCalledTimes(2)
  })

  it('marks the address stale when the tx existed but where it was is unknown', async () => {
    await CacheSet.txCreation(tx('a', 5000), 'unknown')

    expect(invalidatePaymentSummaries).toHaveBeenCalledWith({ addressIds: ['a'] })
    expect(refreshPaymentSummariesForTxs).not.toHaveBeenCalled()
    expect(clearDashboardCache).toHaveBeenCalledTimes(2)
  })

  it('still handles the tx when marking its address stale fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(invalidatePaymentSummaries as jest.Mock).mockRejectedValueOnce(new Error('db down'))

    await expect(CacheSet.txCreation(tx('a', 5000), 'unknown')).resolves.toBeUndefined()

    expect(clearBalanceCache).toHaveBeenCalledWith('ecash:a')
    expect(clearDashboardCache).toHaveBeenCalledTimes(2)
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

  it('still refreshes the created txs and drops the caches when marking an address stale fails', async () => {
    const txs = [tx('a', 1000), tx('b', 3000)]
    ;(invalidatePaymentSummaries as jest.Mock).mockRejectedValueOnce(new Error('db down'))

    await expect(CacheSet.txsCreation(txs, ['b'])).rejects.toThrow('db down')

    expect(refreshPaymentSummariesForTxs).toHaveBeenCalledWith([txs[0]])
    expect(clearDashboardCache).toHaveBeenCalledWith('user-1')
    expect((clearBalanceCache as jest.Mock).mock.calls.map(c => c[0])).toEqual(['ecash:a', 'ecash:b'])
  })

  it('still marks addresses stale when a cache can\'t be dropped', async () => {
    ;(clearBalanceCache as jest.Mock).mockRejectedValueOnce(new Error('redis down'))

    await expect(CacheSet.txsCreation([tx('a', 1000), tx('b', 3000)], ['b'])).rejects.toThrow('redis down')

    expect(invalidatePaymentSummaries).toHaveBeenCalledWith({ addressIds: ['b'] })
    expect(clearBalanceCache).toHaveBeenCalledTimes(2)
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

  it('still drops the balances and dashboards when marking the summaries stale fails', async () => {
    ;(invalidatePaymentSummaries as jest.Mock).mockRejectedValueOnce(new Error('db down'))

    // Rejects, so callers that keep a retry list still retry.
    await expect(CacheSet.addressesSynced(['ecash:a', 'ecash:b'])).rejects.toThrow('db down')

    expect((clearBalanceCache as jest.Mock).mock.calls.map(c => c[0])).toEqual(['ecash:a', 'ecash:b'])
    expect(clearDashboardCache).toHaveBeenCalledWith('user-1')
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
