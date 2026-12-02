import { Queue } from 'bullmq'
import {
  ADDRESS_SYNC_QUEUE_NAME,
  enqueueAddressSync,
  fetchChronikListenerStatus,
  getChronikProcessRole,
  publishChronikListenerStatus
} from 'services/chronikListenerService'
import { CHRONIK_LISTENER_STATUS_STALE_MS } from 'constants/index'

const store = new Map<string, string>()
jest.mock('redis/clientInstance', () => ({
  redis: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => { store.set(key, value) }
  },
  redisBullMQ: {}
}))

const add = jest.fn()
jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({ add }))
}))

beforeEach(() => {
  store.clear()
  add.mockReset()
})

describe('getChronikProcessRole', () => {
  const env = { ...process.env }
  afterEach(() => {
    process.env = { ...env }
  })
  const roleWith = (vars: Record<string, string>): string => {
    const { JOBS_ENV, CHRONIK_LISTENER_ENV, ...rest } = env
    process.env = { ...rest, NODE_ENV: 'production', ...vars }
    return getChronikProcessRole()
  }

  it('is the listener only for the process started as one', () => {
    expect(roleWith({ CHRONIK_LISTENER_ENV: '1' })).toBe('listener')
    expect(roleWith({ JOBS_ENV: '1' })).toBe('jobs')
  })

  it('is web for anything else, such as the next server and one-off scripts', () => {
    expect(roleWith({})).toBe('web')
    expect(roleWith({ NEXT_PHASE: 'phase-production-build' })).toBe('web')
  })

  it('is test under jest, whatever else is set', () => {
    expect(roleWith({ NODE_ENV: 'test', CHRONIK_LISTENER_ENV: '1' })).toBe('test')
  })
})

describe('enqueueAddressSync', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('queues the addresses for the listener, on a queue of its own', async () => {
    await publishChronikListenerStatus({ ecash: [], bitcoincash: [] })

    await enqueueAddressSync(['address-1', 'address-2'])

    expect((Queue as unknown as jest.Mock).mock.calls[0][0]).toBe(ADDRESS_SYNC_QUEUE_NAME)
    expect(add).toHaveBeenCalledTimes(1)
    expect(add.mock.calls[0][1]).toEqual({ addressIds: ['address-1', 'address-2'] })
    // Retried if the sync fails, and not kept around once done.
    expect(add.mock.calls[0][2]).toEqual(expect.objectContaining({ attempts: 3, removeOnComplete: true }))
    expect(console.error).not.toHaveBeenCalled()
  })

  it('queues nothing for an empty list', async () => {
    await enqueueAddressSync([])

    expect(add).not.toHaveBeenCalled()
  })

  it('still queues, but says so loudly, when the listener has never reported', async () => {
    await enqueueAddressSync(['address-1'])

    expect(add).toHaveBeenCalledTimes(1)
    expect((console.error as jest.Mock).mock.calls[0][0]).toContain('chronik listener process has not reported')
  })

  it('says so when the listener stopped reporting', async () => {
    await publishChronikListenerStatus({ ecash: [], bitcoincash: [] })
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + CHRONIK_LISTENER_STATUS_STALE_MS + 1000)

    await enqueueAddressSync(['address-1'])

    expect(add).toHaveBeenCalledTimes(1)
    expect((console.error as jest.Mock).mock.calls[0][0]).toContain('last reported')
  })
})

describe('chronik listener status', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('is null until the listener reports', async () => {
    await expect(fetchChronikListenerStatus()).resolves.toBeNull()
  })

  it('returns what the listener last reported and when', async () => {
    const before = Date.now()
    await publishChronikListenerStatus({ ecash: ['ecash:qa'], bitcoincash: [] })

    const status = await fetchChronikListenerStatus()

    expect(status?.subscribedAddresses).toEqual({ ecash: ['ecash:qa'], bitcoincash: [] })
    expect(status?.updatedAt).toBeGreaterThanOrEqual(before)
    expect(status?.stale).toBe(false)
  })

  it('flags a report that is too old for the listener to be running', async () => {
    await publishChronikListenerStatus({ ecash: ['ecash:qa'], bitcoincash: [] })
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + CHRONIK_LISTENER_STATUS_STALE_MS + 1000)

    const status = await fetchChronikListenerStatus()

    expect(status?.stale).toBe(true)
    expect(status?.subscribedAddresses.ecash).toEqual(['ecash:qa'])
  })
})
