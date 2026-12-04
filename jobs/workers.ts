import { Worker } from 'bullmq'
import { redisBullMQ } from 'redis/clientInstance'
import { DEFAULT_WORKER_LOCK_DURATION, NETWORK_SLUGS_FROM_IDS, TRIGGER_POST_RETRY_CONCURRENCY, UNCONFIRMED_TX_CHECK_MAX_PER_RUN, UNCONFIRMED_TX_CHECK_MIN_AGE_SECONDS, UNCONFIRMED_TX_STALE_WARNING_AGE_SECONDS } from 'constants/index'
import { clearBalanceCache } from 'redis/balanceCache'
import { clearDashboardCache } from 'redis/dashboardCache'
import { SyncProgressTracker } from 'redis/syncProgress'
import { fetchAllAddresses } from 'services/addressService'
import { cleanupExpiredClientPayments } from 'services/clientPaymentService'
import { multiBlockchainClient } from 'services/chronikService'
import { invalidatePaymentSummaries, rebuildAgedPaymentSummaries, rebuildStalePaymentSummaries } from 'services/paymentSummaryService'
import { connectAllTransactionsToPrices, fetchUnconfirmedTransactionsToRecheck } from 'services/transactionService'
import { fetchAllUsers, fetchUsersForAddresses } from 'services/userService'
import { retryTriggerPost } from 'services/triggerService'
import { TriggerPostRetryJobData } from './triggerPostRetryQueue'

import * as priceService from 'services/priceService'

const ADDRESS_INVALIDATION_BATCH_SIZE = 100

/**
 * After a bulk blockchain sync: mark the payment summaries of the addresses
 * whose txs changed stale (the summaries worker rebuilds them from the DB) and
 * drop their balance caches and their users' dashboard caches. Everything else
 * stays as it is.
 * Addresses whose txs were newly linked to prices are invalidated separately by
 * connectAllTransactionsToPrices. If the changed set is unknown (the sync failed
 * part-way), falls back to invalidating everything.
 */
export async function invalidateCachesAfterBlockchainSync (changedAddresses: string[] | undefined): Promise<void> {
  const invalidateAll = changedAddresses === undefined
  const addresses = invalidateAll
    ? (await fetchAllAddresses()).map(a => a.address)
    : [...new Set(changedAddresses)]
  console.log(
    invalidateAll
      ? `[CACHE]: Invalidating caches for all ${addresses.length} addresses after blockchain sync (changed addresses unknown)...`
      : `[CACHE]: Invalidating caches for ${addresses.length} addresses changed by blockchain sync...`
  )
  let summaryFailures = 0
  try {
    await invalidatePaymentSummaries(invalidateAll ? 'all' : { addresses })
  } catch {
    summaryFailures = addresses.length
  }
  let balanceCacheFailures = 0
  for (let i = 0; i < addresses.length; i += ADDRESS_INVALIDATION_BATCH_SIZE) {
    const batch = addresses.slice(i, i + ADDRESS_INVALIDATION_BATCH_SIZE)
    await Promise.all(
      batch.map(async (a) => {
        try {
          await clearBalanceCache(a)
        } catch {
          balanceCacheFailures += 1
        }
      })
    )
  }
  const users = invalidateAll ? await fetchAllUsers() : await fetchUsersForAddresses(addresses)
  let dashboardCacheFailures = 0
  await Promise.all(
    users.map(async (u) => {
      try {
        await clearDashboardCache(u.id)
      } catch {
        dashboardCacheFailures += 1
      }
    })
  )
  const totalFailures =
    summaryFailures + balanceCacheFailures + dashboardCacheFailures
  if (totalFailures > 0) {
    console.warn(
      `[CACHE]: Cache invalidation completed with ${totalFailures} failure(s) ` +
      `(payment summary: ${summaryFailures}, balance: ${balanceCacheFailures}, ` +
      `dashboard: ${dashboardCacheFailures}). DB sync already succeeded.`
    )
  }
  console.log(
    `[CACHE]: Invalidated payment summaries and balance caches for ${addresses.length} addresses ` +
    `and dashboard caches for ${users.length} users.`
  )
}

export const syncCurrentPricesWorker = async (queueName: string): Promise<void> => {
  const worker = new Worker(
    queueName,
    async (job) => {
      console.log(`job ${job.id as string}: syncing current prices...`)
      await priceService.syncCurrentPrices()
    },
    {
      connection: redisBullMQ,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION
    }
  )
  worker.on('completed', job => {
    console.log('syncing of current prices finished')
  })

  worker.on('failed', (job, err) => {
    if (job !== undefined) {
      console.log('syncing of current prices FAILED')
      console.log(`error for initial syncing of current prices: ${err.message}`)
    }
  })
}

export const syncBlockchainAndPricesWorker = async (queueName: string, onComplete?: () => Promise<void> | void): Promise<void> => {
  const worker = new Worker(
    queueName,
    async (job) => {
      console.log(`job ${job.id as string}: syncing missed prices, transactions and connecting them...`)
      const progress = new SyncProgressTracker()
      await progress.start()
      try {
        await progress.startPhase('prices')
        await priceService.syncPastDaysNewerPrices()
        await progress.startPhase('transactions')
        const changedAddresses = await multiBlockchainClient.syncMissedTransactions(progress)
        await progress.startPhase('priceLinking')
        await connectAllTransactionsToPrices()
        await progress.startPhase('cacheInvalidation')
        await invalidateCachesAfterBlockchainSync(changedAddresses)
        await progress.finish('completed')
      } catch (err: any) {
        await progress.finish('failed', err?.message ?? String(err))
        throw err
      }
    },
    {
      connection: redisBullMQ,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION
    }
  )

  worker.on('completed', (job) => {
    // teardown
    void (async () => {
      console.log('Cleaning up MultiBlockchainClient global instance...')
      await multiBlockchainClient.destroy()
      console.log('Done.')
      console.log(`job ${job.id as string}: blockchain + prices sync finished`)
      await onComplete?.()
    })()
  })

  worker.on('failed', (job, err) => {
    void (async () => {
      if (job != null) {
        console.error(`job ${job.id as string}: FAILED — ${err.message}`)
      }
      await multiBlockchainClient.destroy()
    })()
  })
}

// Links txs that still have no prices (e.g. a failed per-batch link during sync,
// or a startup sync that was interrupted before finishing).
export const linkUnpricedTransactionsWorker = async (queueName: string): Promise<void> => {
  const worker = new Worker(
    queueName,
    async (job) => {
      console.log(`[PRICES] job ${job.id as string}: linking txs without prices...`)
      await connectAllTransactionsToPrices()
    },
    {
      connection: redisBullMQ,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION
    }
  )

  worker.on('failed', (job, err) => {
    console.error(`[PRICES] job ${job?.id as string}: linking txs without prices FAILED — ${err.message}`)
  })
}

// Rebuilds the payment summaries (what dashboards are built from) of addresses
// marked stale by a sync or by price linking, and of addresses that have none
// yet. The first run after the migration that added them builds all of them.
// Then, as a safety net, a few of those that haven't been rebuilt for a week.
export const rebuildPaymentSummariesWorker = async (queueName: string): Promise<void> => {
  const worker = new Worker(
    queueName,
    async () => {
      await rebuildStalePaymentSummaries()
      await rebuildAgedPaymentSummaries()
    },
    {
      connection: redisBullMQ,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION
    }
  )

  worker.on('failed', (job, err) => {
    console.error(`[SUMMARY] job ${job?.id as string}: rebuilding stale payment summaries FAILED — ${err.message}`)
  })
}

export const cleanupClientPaymentsWorker = async (queueName: string): Promise<void> => {
  const worker = new Worker(
    queueName,
    async (job) => {
      console.log(`[CLIENT_PAYMENT CLEANUP] job ${job.id as string}: running expired payment cleanup...`)
      await cleanupExpiredClientPayments()
      console.log('[CLIENT_PAYMENT CLEANUP] cleanup finished.')
    },
    {
      connection: redisBullMQ,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION
    }
  )

  worker.on('completed', job => {
    console.log(`[CLIENT_PAYMENT CLEANUP] job ${job.id as string}: completed successfully`)
  })

  worker.on('failed', (job, err) => {
    console.error(`[CLIENT_PAYMENT CLEANUP] job ${job?.id as string}: FAILED — ${err.message}`)
  })
}

// Retries failed payment trigger POST requests; see retryTriggerPost.
export const triggerPostRetriesWorker = async (queueName: string): Promise<void> => {
  const worker = new Worker<TriggerPostRetryJobData>(
    queueName,
    async (job) => {
      await retryTriggerPost(job.data)
    },
    {
      connection: redisBullMQ,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION,
      concurrency: TRIGGER_POST_RETRY_CONCURRENCY
    }
  )

  worker.on('failed', (job, err) => {
    console.error(`[TRIGGER RETRY] job ${job?.id as string}: FAILED — ${err.message}`)
  })
}

export interface UnconfirmedTxVerificationSummary {
  checked: number
  confirmed: number
  orphaned: number
  stillUnconfirmed: number
  failed: number
}

/**
 * Makes sure txs stored as unconfirmed eventually end up confirmed or
 * orphaned, in case the chronik websocket missed the message that would have
 * done it. Looks up the oldest ones on chronik, one at a time and at most
 * UNCONFIRMED_TX_CHECK_MAX_PER_RUN per run; ones seen too recently are left to
 * the websocket handlers. A failed lookup is logged and retried on the next run.
 */
export async function verifyUnconfirmedTransactions (): Promise<UnconfirmedTxVerificationSummary> {
  const now = Math.floor(Date.now() / 1000)
  const txs = await fetchUnconfirmedTransactionsToRecheck(
    now - UNCONFIRMED_TX_CHECK_MIN_AGE_SECONDS,
    UNCONFIRMED_TX_CHECK_MAX_PER_RUN
  )
  console.log(`[UNCONFIRMED TX VERIFICATION] Found ${txs.length} unconfirmed txs to verify`)

  const summary: UnconfirmedTxVerificationSummary = { checked: txs.length, confirmed: 0, orphaned: 0, stillUnconfirmed: 0, failed: 0 }
  const staleBefore = now - UNCONFIRMED_TX_STALE_WARNING_AGE_SECONDS
  for (const { hash, networkId, timestamp } of txs) {
    const networkSlug = NETWORK_SLUGS_FROM_IDS[networkId]
    try {
      const result = await multiBlockchainClient.recheckUnconfirmedTransaction(hash, networkSlug)
      if (result === 'confirmed') {
        summary.confirmed += 1
        console.log(`[UNCONFIRMED TX VERIFICATION] tx ${hash} was confirmed, updated it`)
      } else if (result === 'orphaned') {
        summary.orphaned += 1
        console.log(`[UNCONFIRMED TX VERIFICATION] tx ${hash} not found on ${networkSlug}, marked as orphaned`)
      } else {
        summary.stillUnconfirmed += 1
        if (timestamp < staleBefore) {
          console.warn(`[UNCONFIRMED TX VERIFICATION] WARNING: tx ${hash} on ${networkSlug} is over ${UNCONFIRMED_TX_STALE_WARNING_AGE_SECONDS / 3600}h old and still in the mempool`)
        }
      }
    } catch (err: any) {
      summary.failed += 1
      console.error(`[UNCONFIRMED TX VERIFICATION] Error checking tx ${hash} on ${networkSlug}: ${String(err?.message ?? err)}`)
    }
  }

  console.log(
    `[UNCONFIRMED TX VERIFICATION] Finished: ${summary.confirmed} confirmed, ${summary.orphaned} orphaned, ` +
    `${summary.stillUnconfirmed} still unconfirmed, ${summary.failed} failed`
  )
  return summary
}

export const verifyUnconfirmedTransactionsWorker = async (queueName: string): Promise<void> => {
  const worker = new Worker(
    queueName,
    async (job) => {
      console.log(`[UNCONFIRMED TX VERIFICATION] job ${job.id as string}: checking unconfirmed transactions...`)
      await verifyUnconfirmedTransactions()
    },
    {
      connection: redisBullMQ,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION
    }
  )

  worker.on('completed', job => {
    console.log(`[UNCONFIRMED TX VERIFICATION] job ${job.id as string}: completed successfully`)
  })

  worker.on('failed', (job, err) => {
    console.error(`[UNCONFIRMED TX VERIFICATION] job ${job?.id as string}: FAILED — ${err.message}`)
  })
}
