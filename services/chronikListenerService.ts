import { ConnectionOptions, Queue } from 'bullmq'
import { redis, redisBullMQ } from 'redis/clientInstance'
import { CHRONIK_LISTENER_STATUS_STALE_MS } from 'constants/index'
import { SubbedAddressesLog } from 'types/chronikTypes'

/*
 * New payments are noticed by one process only, the chronik listener: it holds
 * the chronik WebSocket subscribed to every address, stores the txs it is told
 * about, runs their triggers and broadcasts them. The next server is not that
 * process, so that handling a busy address's txs (or a slow trigger) never
 * holds up a page. What the two need from each other goes through Redis, here:
 * the server asks for new addresses to be synced and subscribed, and the
 * listener reports what it is subscribed to.
 */

// Which of the app's processes this is, as far as chronik is concerned.
// - listener: the one described above.
// - jobs: syncs what was missed while the app was down, then closes its client.
// - web: everything else (the next server and its build, one-off scripts).
//   Only queries chronik over HTTP: no WebSocket, no subscriptions.
// - test: jest; behaves like the listener minus the initial subscriptions.
export type ChronikProcessRole = 'listener' | 'jobs' | 'web' | 'test'

export const getChronikProcessRole = (): ChronikProcessRole => {
  if (process.env.NODE_ENV === 'test') return 'test'
  if (process.env.CHRONIK_LISTENER_ENV !== undefined) return 'listener'
  if (process.env.JOBS_ENV !== undefined) return 'jobs'
  return 'web'
}

// Not one of the queues the jobs process empties when it starts: a request
// made while the listener is restarting has to still be there when it is back.
export const ADDRESS_SYNC_QUEUE_NAME = 'addressSync'

export interface AddressSyncJobData {
  addressIds: string[]
}

let addressSyncQueue: Queue<AddressSyncJobData> | undefined

/**
 * Asks the chronik listener to sync these addresses' history and subscribe to
 * their new txs. Returns once the request is queued, not once it is done.
 */
export async function enqueueAddressSync (addressIds: string[]): Promise<void> {
  if (addressIds.length === 0) return
  if (addressSyncQueue === undefined) {
    addressSyncQueue = new Queue<AddressSyncJobData>(ADDRESS_SYNC_QUEUE_NAME, {
      connection: redisBullMQ as unknown as ConnectionOptions
    })
  }
  await addressSyncQueue.add(
    'syncAndSubscribeAddresses',
    { addressIds },
    {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: true,
      removeOnFail: 100
    }
  )
  // Nothing would ever pick the request up, and no payment would be noticed
  // either: say so where whoever is looking at the server's logs will see it.
  const lastReport = await fetchChronikListenerLastReport().catch(() => undefined)
  if (lastReport === undefined || Date.now() - lastReport > CHRONIK_LISTENER_STATUS_STALE_MS) {
    console.error(
      '[CHRONIK]: The chronik listener process ' +
      (lastReport === undefined ? 'has not reported' : `last reported ${Math.round((Date.now() - lastReport) / 1000)}s ago`) +
      `. Queued a sync for ${addressIds.length} addresses, but nothing is detecting payments until it runs (\`yarn initChronikListener\`).`
    )
  }
}

// Kept apart so that checking whether the listener is alive doesn't read the
// whole list of what it is subscribed to.
const LISTENER_LAST_REPORT_KEY = 'chronik:listenerLastReport'
const LISTENER_SUBSCRIPTIONS_KEY = 'chronik:listenerSubscriptions'

export interface ChronikListenerStatus {
  subscribedAddresses: SubbedAddressesLog
  // When the listener last reported (ms since epoch), and whether that is too
  // long ago for it to be running.
  updatedAt: number
  stale: boolean
}

/** Called by the listener, periodically: what it is subscribed to right now. */
export async function publishChronikListenerStatus (subscribedAddresses: SubbedAddressesLog): Promise<void> {
  await redis.set(LISTENER_SUBSCRIPTIONS_KEY, JSON.stringify(subscribedAddresses))
  await redis.set(LISTENER_LAST_REPORT_KEY, String(Date.now()))
}

/** When the listener last reported (ms since epoch), if it ever did. */
export async function fetchChronikListenerLastReport (): Promise<number | undefined> {
  const raw = await redis.get(LISTENER_LAST_REPORT_KEY)
  return raw === null ? undefined : Number(raw)
}

/** The listener's last report, or null if there is none. */
export async function fetchChronikListenerStatus (): Promise<ChronikListenerStatus | null> {
  const updatedAt = await fetchChronikListenerLastReport()
  const raw = await redis.get(LISTENER_SUBSCRIPTIONS_KEY)
  if (updatedAt === undefined || raw === null) return null
  return {
    subscribedAddresses: JSON.parse(raw),
    updatedAt,
    stale: Date.now() - updatedAt > CHRONIK_LISTENER_STATUS_STALE_MS
  }
}
