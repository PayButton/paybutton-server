import { CLIENT_PAYMENT_EXPIRATION_TIME, CURRENT_PRICE_REPEAT_DELAY, PAYMENT_SUMMARY_REBUILD_REPEAT_DELAY, PRICE_LINKING_REPEAT_DELAY, TRIGGER_POST_RETRY_QUEUE_NAME, UNCONFIRMED_TX_CHECK_INTERVAL } from 'constants/index'
import { Queue } from 'bullmq'
import { redisBullMQ } from 'redis/clientInstance'
import EventEmitter from 'events'
import { syncCurrentPricesWorker, syncBlockchainAndPricesWorker, cleanupClientPaymentsWorker, linkUnpricedTransactionsWorker, rebuildPaymentSummariesWorker, triggerPostRetriesWorker, verifyUnconfirmedTransactionsWorker } from './workers'
import { log, setLogService } from 'utils/logger'

setLogService('jobs')

EventEmitter.defaultMaxListeners = 20

const main = async (): Promise<void> => {
  log.info('process.start', 'Jobs process starting', { pid: process.pid })
  // --- force fresh start ---
  const pricesQueue = new Queue('pricesSync', { connection: redisBullMQ })
  const blockchainQueue = new Queue('blockchainSync', { connection: redisBullMQ })
  const cleanupQueue = new Queue('clientPaymentCleanup', { connection: redisBullMQ })
  const priceLinkingQueue = new Queue('priceLinking', { connection: redisBullMQ })
  const paymentSummariesQueue = new Queue('paymentSummaries', { connection: redisBullMQ })
  const unconfirmedTxQueue = new Queue('unconfirmedTxVerification', { connection: redisBullMQ })

  await pricesQueue.obliterate({ force: true })
  await blockchainQueue.obliterate({ force: true })
  await cleanupQueue.obliterate({ force: true })
  await priceLinkingQueue.obliterate({ force: true })
  await paymentSummariesQueue.obliterate({ force: true })
  await unconfirmedTxQueue.obliterate({ force: true })

  // Not obliterated: pending retries of failed payment triggers must survive restarts.
  await triggerPostRetriesWorker(TRIGGER_POST_RETRY_QUEUE_NAME)

  // Start blockchain sync first; current prices job starts only after it completes
  await blockchainQueue.add('syncBlockchainAndPrices',
    {},
    {
      jobId: 'syncBlockchainAndPrices',
      removeOnComplete: true,
      removeOnFail: true
    }
  )
  void await syncBlockchainAndPricesWorker(blockchainQueue.name, async () => {
    await pricesQueue.add('syncCurrentPrices',
      {},
      {
        jobId: 'syncCurrentPrices',
        removeOnFail: false,
        repeat: {
          every: CURRENT_PRICE_REPEAT_DELAY
        }
      }
    )
    await syncCurrentPricesWorker(pricesQueue.name)
    console.log('Current prices sync job started after blockchain sync completion.')
  })

  await cleanupQueue.add(
    'cleanupClientPayments',
    {},
    {
      jobId: 'cleanupClientPayments',
      removeOnComplete: true,
      removeOnFail: true,
      repeat: {
        every: CLIENT_PAYMENT_EXPIRATION_TIME
      }
    }
  )

  await cleanupClientPaymentsWorker(cleanupQueue.name)

  // Runs right away and then periodically, independent of the blockchain sync,
  // so unpriced txs get linked even if that sync is interrupted before its end.
  await priceLinkingQueue.add(
    'linkUnpricedTransactions',
    {},
    {
      jobId: 'linkUnpricedTransactions',
      removeOnComplete: true,
      removeOnFail: true,
      repeat: {
        every: PRICE_LINKING_REPEAT_DELAY,
        immediately: true
      }
    }
  )
  await linkUnpricedTransactionsWorker(priceLinkingQueue.name)

  // Runs right away and then periodically, independent of the blockchain sync:
  // dashboards flag their data as still being calculated while an address's
  // summary is stale, and a long sync shouldn't keep them waiting.
  await paymentSummariesQueue.add(
    'rebuildStalePaymentSummaries',
    {},
    {
      jobId: 'rebuildStalePaymentSummaries',
      removeOnComplete: true,
      removeOnFail: true,
      repeat: {
        every: PAYMENT_SUMMARY_REBUILD_REPEAT_DELAY,
        immediately: true
      }
    }
  )
  await rebuildPaymentSummariesWorker(paymentSummariesQueue.name)

  await unconfirmedTxQueue.add(
    'verifyUnconfirmedTransactions',
    {},
    {
      jobId: 'verifyUnconfirmedTransactions',
      removeOnComplete: true,
      removeOnFail: true,
      repeat: {
        every: UNCONFIRMED_TX_CHECK_INTERVAL
      }
    }
  )

  await verifyUnconfirmedTransactionsWorker(unconfirmedTxQueue.name)
}

void main()
