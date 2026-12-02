import { clearBalanceCache, getBalanceForAddress } from 'redis/balanceCache'
import * as addressService from 'services/addressService'

// In-memory stand-in for the commands the balance cache uses. eval mirrors the
// generation-check script in redis/cacheGeneration.ts (that script is the only
// one run through eval).
const store = new Map<string, string>()
jest.mock('redis/clientInstance', () => ({
  redis: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => { store.set(key, value) },
    del: async (key: string) => { store.delete(key) },
    incr: async (key: string) => {
      const next = Number(store.get(key) ?? '0') + 1
      store.set(key, String(next))
      return next
    },
    // KEYS: generation, then cache keys. ARGV: generation, then values.
    eval: async (_script: string, numKeys: number, ...rest: string[]) => {
      const keys = rest.slice(0, numKeys)
      const args = rest.slice(numKeys)
      if ((store.get(keys[0]) ?? '0') !== args[0]) return 0
      for (let i = 1; i < keys.length; i++) store.set(keys[i], args[i])
      return 1
    }
  }
}))

jest.mock('services/addressService', () => ({
  ...jest.requireActual('services/addressService'),
  generateAddressPaymentInfo: jest.fn()
}))

const mockedGenerateBalance = addressService.generateAddressPaymentInfo as jest.Mock

describe('balance cache vs invalidation', () => {
  const address = 'ecash:qtest'
  const info = { balance: '10', paymentCount: 1 }

  beforeEach(() => {
    store.clear()
    jest.clearAllMocks()
  })

  it('does not cache a balance computed before a balance invalidation', async () => {
    mockedGenerateBalance.mockImplementation(async () => {
      await clearBalanceCache(address)
      return info
    })

    await expect(getBalanceForAddress(address)).resolves.toEqual(info)

    expect(store.has(`${address}:balance`)).toBe(false)
  })

  it('caches a balance computed without interference', async () => {
    mockedGenerateBalance.mockResolvedValue(info)

    await getBalanceForAddress(address)

    expect(store.get(`${address}:balance`)).toBe(JSON.stringify(info))
  })

  it('serves the cached balance without computing it again', async () => {
    mockedGenerateBalance.mockResolvedValue(info)

    await getBalanceForAddress(address)
    await expect(getBalanceForAddress(address)).resolves.toEqual(info)

    expect(mockedGenerateBalance).toHaveBeenCalledTimes(1)
  })
})
