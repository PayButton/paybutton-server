import { Worker, ConnectionOptions } from 'bullmq'
import {
  ADDRESS_SYNC_WORKER_CONCURRENCY,
  CHRONIK_LISTENER_STATUS_INTERVAL_MS,
  DEFAULT_WORKER_LOCK_DURATION
} from 'constants/index'
import prisma from 'prisma-local/clientInstance'
import { redisBullMQ } from 'redis/clientInstance'
import {
  ADDRESS_SYNC_QUEUE_NAME,
  AddressSyncJobData,
  getChronikProcessRole,
  publishChronikListenerStatus
} from 'services/chronikListenerService'
import { multiBlockchainClient } from 'services/chronikService'

/*
 * The chronik listener: the one process subscribed to every address on the
 * chronik WebSocket. It stores the txs chronik reports, runs their triggers
 * and broadcasts them (all of which happens in chronikService, on messages),
 * and syncs and subscribes the addresses the next server asks for.
 */

const publishStatus = async (): Promise<void> => {
  try {
    await publishChronikListenerStatus(multiBlockchainClient.getAllSubscribedAddresses())
  } catch (err: any) {
    console.error(`[CHRONIK LISTENER]: Failed to report status: ${String(err?.message ?? err)}`)
  }
}

// chronikService handles each WebSocket message without anyone awaiting it, so
// a failure in one (chronik not answering, the DB refusing a write) surfaces
// here. In a bare node process an unhandled rejection is fatal, and this
// process restarting means dropping the WebSocket and missing txs meanwhile:
// log it and keep listening, as the next server did when this ran inside it.
process.on('unhandledRejection', (reason: any) => {
  console.error(`[CHRONIK LISTENER]: Unhandled rejection: ${String(reason?.stack ?? reason)}`)
})

const main = async (): Promise<void> => {
  if (getChronikProcessRole() !== 'listener') {
    // Without it this process would open no WebSocket and notice nothing.
    throw new Error('The chronik listener must be started with CHRONIK_LISTENER_ENV set (`yarn initChronikListener`).')
  }

  // Resolves once every address in the database is subscribed.
  await multiBlockchainClient.waitForStart()
  await publishStatus()
  setInterval(() => { void publishStatus() }, CHRONIK_LISTENER_STATUS_INTERVAL_MS)
  console.log('[CHRONIK LISTENER]: Subscribed to the addresses in the database, listening for txs.')

  const worker = new Worker<AddressSyncJobData>(
    ADDRESS_SYNC_QUEUE_NAME,
    async (job) => {
      const addresses = await prisma.address.findMany({ where: { id: { in: job.data.addressIds } } })
      console.log(`[CHRONIK LISTENER]: job ${job.id as string}: syncing and subscribing ${addresses.length} addresses...`)
      const result = await multiBlockchainClient.syncAndSubscribeAddresses(addresses)
      await publishStatus()
      const failed = Object.keys(result.failedAddressesWithErrors)
      if (failed.length > 0) {
        // Subscribed either way (that comes first), so new txs are noticed; the
        // retry is for the history.
        throw new Error(`Failed to sync ${failed.length}/${addresses.length} addresses: ${failed.join(', ')}`)
      }
    },
    {
      connection: redisBullMQ as unknown as ConnectionOptions,
      concurrency: ADDRESS_SYNC_WORKER_CONCURRENCY,
      lockDuration: DEFAULT_WORKER_LOCK_DURATION
    }
  )
  worker.on('failed', (job, err) => {
    console.error(`[CHRONIK LISTENER]: job ${job?.id as string}: syncing and subscribing addresses FAILED — ${err.message}`)
  })

  const shutdown = (): void => {
    void (async () => {
      console.log('[CHRONIK LISTENER]: Shutting down...')
      await worker.close().catch(() => {})
      await multiBlockchainClient.destroy()
      process.exit(0)
    })()
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

main().catch((err: any) => {
  console.error(`[CHRONIK LISTENER]: Failed to start: ${String(err?.stack ?? err)}`)
  process.exit(1)
})
