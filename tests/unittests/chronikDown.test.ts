// Simulates every chronik server of every network being down (or hanging), and
// checks that the web app and the jobs degrade gracefully instead of crashing,
// hanging or blocking startup.
import { ChronikBlockchainClient, ChronikUnavailableError, isChronikUnavailableError, multiBlockchainClient } from '../../services/chronikService'
import { getNetworks } from '../../services/networkService'
import { fetchAddressesArray } from '../../services/addressService'
import prisma from '../../prisma-local/clientInstance'
import { RESPONSE_MESSAGES } from '../../constants/index'
import { TimeoutError } from '../../utils/timeout'
import balanceHandler from '../../pages/api/address/balance/[address]'
import transactionHandler from '../../pages/api/transaction/[transactionId]'
import { mockedXECAddress } from '../mockedObjects'
import { ChronikClient } from 'chronik-client'

// Small timings so the tests run quickly; the logic doesn't depend on the values.
jest.mock('../../constants/index', () => ({
  ...jest.requireActual('../../constants/index'),
  CHRONIK_HTTP_BASE_DELAY_MS: 1,
  CHRONIK_HTTP_ATTEMPT_TIMEOUT_MS: 50,
  CHRONIK_REQUEST_TIMEOUT_MS: 200,
  CHRONIK_UNAVAILABLE_BACKOFF_MS: 1000,
  LATENCY_TEST_CHECK_DELAY: 1
}))

const ALL_DOWN = 'Error connecting to known Chronik instances'

// What chronik-client does when no server answers: HTTP calls reject after
// trying every URL, and the WebSocket never opens. `mode` switches to servers
// that accept connections but never answer.
const chronikState = { mode: 'refusing' as 'refusing' | 'hanging' }
const mockFailing = jest.fn(async () => {
  if (chronikState.mode === 'hanging') return await new Promise(() => {})
  throw new Error(ALL_DOWN)
})
const failing = mockFailing
// The clients are built while this file's imports run, before mockFailing is
// initialized, so it is only looked up when a call is made.
jest.mock('chronik-client', () => {
  const call = async (): Promise<unknown> => await mockFailing()
  return {
    ChronikClient: {
      useStrategy: jest.fn(async () => ({
        blockchainInfo: call,
        block: call,
        tx: call,
        blockTxs: call,
        script: jest.fn(() => ({ history: call, utxos: call })),
        ws: jest.fn(() => ({
          waitForOpen: jest.fn(async () => { throw new Error('Error connecting to known Chronik websockets') }),
          subscribeToBlocks: jest.fn(),
          subscribeToAddress: jest.fn(),
          close: jest.fn(),
          subs: { scripts: [] }
        })),
        proxyInterface: () => ({ getEndpointArray: () => [{ url: 'https://xec.paybutton.org' }] })
      }))
    },
    ConnectionStrategy: { ClosestFirst: 'ClosestFirst' }
  }
})

jest.mock('socket.io-client', () => jest.fn(() => ({ emit: jest.fn(), close: jest.fn() })))

jest.mock('config', () => ({
  networkBlockchainURLs: {
    ecash: ['https://xec.paybutton.org'],
    bitcoincash: ['https://bch.paybutton.org']
  },
  networksUnderMaintenance: {},
  wsBaseURL: 'localhost:5000'
}))

jest.mock('../../prisma-local/clientInstance', () => ({
  __esModule: true,
  default: { network: { findMany: jest.fn() } }
}))

jest.mock('../../services/addressService', () => ({
  fetchAllAddressesForNetworkId: jest.fn().mockResolvedValue([]),
  fetchAllUserAddresses: jest.fn(),
  fetchAddressesArray: jest.fn().mockResolvedValue([]),
  getEarliestUnconfirmedTxTimestampForAddress: jest.fn(),
  getLatestConfirmedTxTimestampForAddress: jest.fn(),
  setSyncing: jest.fn(),
  setSyncingBatch: jest.fn(),
  updateLastSynced: jest.fn()
}))

jest.mock('../../services/transactionService', () => ({
  createManyTransactions: jest.fn(),
  createManyTransactionsForSync: jest.fn(async () => ({ insertedCount: 0, inserted: [], updatedAddressIds: [] })),
  filterRowsNeedingCreateMany: jest.fn(async (rows: unknown[]) => rows),
  deleteTransactions: jest.fn(),
  fetchUnconfirmedTransactions: jest.fn(),
  markTransactionsOrphaned: jest.fn(),
  upsertTransaction: jest.fn(),
  getSimplifiedTransactions: jest.fn(),
  getSimplifiedTrasaction: jest.fn(),
  connectTransactionsToPricesForAddresses: jest.fn(),
  connectTransactionsListToPrices: jest.fn(),
  invalidateCachesForAddresses: jest.fn()
}))

jest.mock('../../redis/index', () => ({ CacheSet: { addressesSynced: jest.fn() } }))
jest.mock('../../services/paymentSummaryService', () => ({ rebuildPaymentSummaries: jest.fn(async () => 0) }))
jest.mock('../../services/triggerService', () => ({ executeAddressTriggers: jest.fn(), executeTriggersBatch: jest.fn() }))
jest.mock('../../prisma-local/seeds/transactions', () => ({ appendTxsToFile: jest.fn() }))
jest.mock('../../prisma-local/seeds/addresses', () => ({ productionAddresses: [] }))

const XEC_ADDRESS = mockedXECAddress.address

const mockRes = (): any => {
  const res: any = { headers: {} }
  res.status = jest.fn().mockReturnValue(res)
  res.json = jest.fn().mockReturnValue(res)
  res.send = jest.fn().mockReturnValue(res)
  res.setHeader = jest.fn((k: string, v: string) => { res.headers[k] = v })
  res.getHeader = jest.fn((k: string) => res.headers[k])
  return res
}

const clients = (): any => (multiBlockchainClient as any).clients

beforeAll(async () => {
  // Startup must finish even though no chronik server answers.
  await multiBlockchainClient.waitForStart()
})

beforeEach(() => {
  chronikState.mode = 'refusing'
  failing.mockClear();
  (multiBlockchainClient as any).unavailableUntil = {}
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('with every chronik server down', () => {
  it('startup completes', () => {
    expect(multiBlockchainClient.initializing).toBe(false)
  })

  it('getBalance and getTransactionDetails fail with ChronikUnavailableError', async () => {
    await expect(multiBlockchainClient.getBalance(XEC_ADDRESS)).rejects.toBeInstanceOf(ChronikUnavailableError)
    await expect(multiBlockchainClient.getTransactionDetails('ab'.repeat(32), 'bitcoincash')).rejects.toBeInstanceOf(ChronikUnavailableError)
  })

  it('fails fast while the network is known to be down, then tries again', async () => {
    await expect(multiBlockchainClient.getBalance(XEC_ADDRESS)).rejects.toBeInstanceOf(ChronikUnavailableError)
    const callsAfterFirst = failing.mock.calls.length
    expect(callsAfterFirst).toBeGreaterThan(0)

    await expect(multiBlockchainClient.getBalance(XEC_ADDRESS)).rejects.toBeInstanceOf(ChronikUnavailableError)
    expect(failing.mock.calls.length).toBe(callsAfterFirst)

    // The other network isn't affected by ecash being marked down.
    await expect(multiBlockchainClient.getTransactionDetails('ab'.repeat(32), 'bitcoincash')).rejects.toBeInstanceOf(ChronikUnavailableError)
    expect(failing.mock.calls.length).toBeGreaterThan(callsAfterFirst)

    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + 1001)
    const before = failing.mock.calls.length
    await expect(multiBlockchainClient.getBalance(XEC_ADDRESS)).rejects.toBeInstanceOf(ChronikUnavailableError)
    expect(failing.mock.calls.length).toBeGreaterThan(before)
  })

  it('a successful call clears the fail-fast state', async () => {
    await expect(multiBlockchainClient.getBalance(XEC_ADDRESS)).rejects.toBeInstanceOf(ChronikUnavailableError);
    (multiBlockchainClient as any).unavailableUntil = {}
    jest.spyOn(clients().ecash, 'getBalance').mockResolvedValue(5n)
    await expect(multiBlockchainClient.getBalance(XEC_ADDRESS)).resolves.toBe(5n)
    expect((multiBlockchainClient as any).unavailableUntil.ecash).toBeUndefined()
  })

  it('does not swallow chronik answering with an error (e.g. unknown txid)', async () => {
    jest.spyOn(clients().ecash, 'getTransactionDetails').mockRejectedValue(new Error('Failed getting /tx/ab: txid not found'))
    await expect(multiBlockchainClient.getTransactionDetails('ab', 'ecash')).rejects.toThrow('txid not found')
    expect((multiBlockchainClient as any).unavailableUntil.ecash).toBeUndefined()
  })

  it('rejects an unknown network slug instead of crashing on an undefined client', async () => {
    await expect(multiBlockchainClient.getTransactionDetails('ab', 'dogecoin')).rejects.toThrow(RESPONSE_MESSAGES.INVALID_NETWORK_SLUG_400.message)
  })

  it('the networks list reports both networks as disconnected', async () => {
    (prisma.network.findMany as jest.Mock).mockResolvedValue([
      { id: 1, slug: 'ecash', title: 'eCash', ticker: 'xec' },
      { id: 2, slug: 'bitcoincash', title: 'Bitcoin Cash', ticker: 'bch' }
    ])
    const networks = await getNetworks()
    expect(networks?.map(n => [n.slug, n.connected])).toEqual([['ecash', false], ['bitcoincash', false]])
  })

  it('GET /api/address/balance answers 503', async () => {
    const res = mockRes()
    await balanceHandler({ method: 'GET', query: { address: XEC_ADDRESS }, headers: {} } as any, res)
    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).toHaveBeenCalledWith(RESPONSE_MESSAGES.CHRONIK_UNAVAILABLE_503)
  })

  it('GET /api/transaction answers 503', async () => {
    const res = mockRes()
    await transactionHandler({ method: 'GET', query: { transactionId: 'ab'.repeat(32), networkSlug: 'ecash' } } as any, res)
    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).toHaveBeenCalledWith(RESPONSE_MESSAGES.CHRONIK_UNAVAILABLE_503)
  })

  it('on-demand sync and subscribe (fired and forgotten by API routes) resolves instead of rejecting', async () => {
    jest.spyOn(clients().ecash, 'syncAddresses').mockRejectedValue(new Error(ALL_DOWN))
    const result = await multiBlockchainClient.syncAndSubscribeAddresses([mockedXECAddress as any])
    expect(result.failedAddressesWithErrors[XEC_ADDRESS]).toBe(ALL_DOWN)
    expect(result.changedAddresses).toBeUndefined()
  })

  it('the startup sync job skips the networks instead of failing every address', async () => {
    const syncEcash = jest.spyOn(clients().ecash, 'syncAddresses')
    const syncBch = jest.spyOn(clients().bitcoincash, 'syncAddresses')
    await expect(multiBlockchainClient.syncMissedTransactions()).resolves.toEqual([])
    expect(syncEcash).not.toHaveBeenCalled()
    expect(syncBch).not.toHaveBeenCalled()
  })

  it('a WS message handler failing does not become an unhandled rejection', async () => {
    const client = clients().ecash
    client.initializing = false
    const unhandled = jest.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const config = client.getWsConfig(client.wsGeneration)
      config.onMessage({ type: 'Block', msgType: 'BLK_FINALIZED', blockHash: 'bh', blockHeight: 1 })
      // Let the handler's chronik calls fail and the rejection propagate.
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(unhandled).not.toHaveBeenCalled()
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Failed to process Block WebSocket message'))
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('with every chronik server hanging', () => {
  beforeEach(() => {
    chronikState.mode = 'hanging'
  })

  it('a chronik call times out instead of hanging forever', async () => {
    await expect(clients().ecash.getBlockchainInfo('ecash')).rejects.toBeInstanceOf(TimeoutError)
    expect(failing).toHaveBeenCalledTimes(3) // every retry timed out too
  })

  it('web requests give up within their time budget', async () => {
    const start = Date.now()
    await expect(multiBlockchainClient.getTransactionDetails('ab'.repeat(32), 'ecash')).rejects.toBeInstanceOf(ChronikUnavailableError)
    expect(Date.now() - start).toBeLessThan(1000)
  })
})

describe('before the chronik clients finished initializing', () => {
  let client: any

  beforeEach(async () => {
    client = new ChronikBlockchainClient('ecash')
    await client.waitForLatencyTest()
    client.chronik = undefined
    client.chronikWSEndpoint = undefined
  })

  it('getUrls falls back to the configured URLs', () => {
    expect(client.getUrls()).toEqual(['https://xec.paybutton.org'])
  })

  it('getSubscribedAddresses is empty', () => {
    expect(client.getSubscribedAddresses()).toEqual([])
  })

  it('chronik calls fail as unavailable instead of with a TypeError', async () => {
    const err = await client.getBalance(XEC_ADDRESS).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ChronikUnavailableError)
    expect(isChronikUnavailableError(err)).toBe(true)
  })
})

describe('when the chronik client cannot even be set up', () => {
  it('startup still completes and calls fail as unavailable', async () => {
    (ChronikClient.useStrategy as jest.Mock).mockRejectedValueOnce(new Error('Invalid url found in array'))
    const client: any = new ChronikBlockchainClient('ecash')
    await client.waitForLatencyTest()
    expect(client.chronik).toBeUndefined()
    expect(client.getUrls()).toEqual(['https://xec.paybutton.org'])
    await expect(client.getBalance(XEC_ADDRESS)).rejects.toBeInstanceOf(ChronikUnavailableError)
    await expect(client.subscribeAddresses([mockedXECAddress])).resolves.toBeDefined()
  })
})

describe('when chronik comes back', () => {
  it('syncs subscribed addresses once the WS connects after failing at startup', async () => {
    const client: any = clients().ecash
    const backfill = jest.spyOn(client, 'backfillAfterReconnect').mockResolvedValue(undefined)
    client.wsHasConnected = false
    let attempts = 0
    const endpoint = {
      waitForOpen: jest.fn(async () => {
        attempts += 1
        if (attempts < 3) throw new Error('Error connecting to known Chronik websockets')
      })
    }
    await client.connectWsWithRetry(endpoint, client.wsGeneration, 1)
    expect(endpoint.waitForOpen).toHaveBeenCalledTimes(3)
    expect(backfill).toHaveBeenCalledTimes(1)
  })

  it('does not backfill when the very first connection attempt works', async () => {
    const client: any = clients().ecash
    const backfill = jest.spyOn(client, 'backfillAfterReconnect').mockResolvedValue(undefined)
    client.wsHasConnected = false
    await client.connectWsWithRetry({ waitForOpen: jest.fn(async () => {}) }, client.wsGeneration, 1)
    expect(backfill).not.toHaveBeenCalled()
  })

  it('backfill sync failures are contained', async () => {
    const client: any = clients().ecash
    client.chronikWSEndpoint = { subs: { scripts: [{ scriptType: 'p2pkh', payload: 'f7ef65aee4ab24f973611222164f23faf0199ff0' }] } };
    (fetchAddressesArray as jest.Mock).mockResolvedValue([mockedXECAddress])
    jest.spyOn(client, 'syncAddresses').mockRejectedValue(new Error(ALL_DOWN))
    await expect(client.backfillAfterReconnect()).resolves.toBeUndefined()
  })
})
