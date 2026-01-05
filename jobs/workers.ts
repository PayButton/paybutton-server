import { Worker } from 'bullmq'
import { redisBullMQ } from 'redis/clientInstance'
import { DEFAULT_WORKER_LOCK_DURATION, NETWORK_SLUGS_FROM_IDS } from 'constants/index'
import { clearBalanceCache } from 'redis/balanceCache'
import { clearDashboardCache } from 'redis/dashboardCache'
import { SyncProgressTracker } from 'redis/syncProgress'
import { fetchAllAddresses } from 'services/addressService'
import { cleanupExpiredClientPayments } from 'services/clientPaymentService'
import { multiBlockchainClient } from 'services/chronikService'
import { invalidatePaymentSummaries, rebuildAgedPaymentSummaries, rebuildStalePaymentSummaries } from 'services/paymentSummaryService'
import { connectAllTransactionsToPrices, fetchUnconfirmedNonOrphanedTransactions, markTransactionConfirmed, markTransactionsOrphaned } from 'services/transactionService'
import { fetchAllUsers, fetchUsersForAddresses } from 'services/userService'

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

export const verifyUnconfirmedTransactionsWorker = async (queueName: string): Promise<void> => {
  const worker = new Worker(
    queueName,
    async (job) => {
      console.log(`[UNCONFIRMED TX VERIFICATION] job ${job.id as string}: checking unconfirmed transactions...`)

      const unconfirmedTxs = await fetchUnconfirmedNonOrphanedTransactions()
      console.log(`[UNCONFIRMED TX VERIFICATION] Found ${unconfirmedTxs.length} unconfirmed transactions to verify`)

      let confirmedCount = 0
      let orphanedCount = 0
      const oneDayAgo = Math.floor(Date.now() / 1000) - (24 * 60 * 60)

      // Group transactions by hash to avoid duplicate chronik calls
      const txsByHash = new Map<string, typeof unconfirmedTxs>()
      for (const tx of unconfirmedTxs) {
        const existing = txsByHash.get(tx.hash) ?? []
        existing.push(tx)
        txsByHash.set(tx.hash, existing)
      }

      for (const [hash, txs] of txsByHash.entries()) {
        const networkId = txs[0].address.networkId
        const networkSlug = NETWORK_SLUGS_FROM_IDS[networkId]

        try {
          const txDetails = await multiBlockchainClient.getTransactionDetails(hash, networkSlug)

          // If tx has a block, it's confirmed
          if (txDetails.block?.height !== undefined && txDetails.block.height !== null) {
            const blockTimestamp = Number(txDetails.block.timestamp)
            await markTransactionConfirmed(hash, blockTimestamp)
            confirmedCount += txs.length
            console.log(`[UNCONFIRMED TX VERIFICATION] Marked tx ${hash} as confirmed`)
          } else {
            // Still unconfirmed - txs over a day old should always be either confirmed or orphaned
            const oldestTx = txs.reduce((oldest, tx) => tx.timestamp < oldest.timestamp ? tx : oldest, txs[0])
            if (oldestTx.timestamp < oneDayAgo) {
              console.warn(`[UNCONFIRMED TX VERIFICATION] WARNING: tx ${hash} is over 1 day old and still unconfirmed (address: ${oldestTx.address.address})`)
            }
          }
        } catch (err: any) {
          const errMsg = String(err?.message ?? err)
          const is404 = /not found in the index|404/.test(errMsg)

          if (is404) {
            // Transaction no longer exists on the network
            await markTransactionsOrphaned(hash)
            orphanedCount += txs.length
            console.log(`[UNCONFIRMED TX VERIFICATION] Marked tx ${hash} as orphaned (not found)`)
          } else {
            console.error(`[UNCONFIRMED TX VERIFICATION] Error checking tx ${hash}: ${errMsg}`)
          }
        }
      }

      console.log(`[UNCONFIRMED TX VERIFICATION] Finished: ${confirmedCount} confirmed, ${orphanedCount} orphaned`)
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
