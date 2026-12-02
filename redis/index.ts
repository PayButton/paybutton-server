import { AddressPaymentInfo } from 'services/addressService'
import { invalidatePaymentSummaries, refreshPaymentSummariesForTxs, TxSummaryRef } from 'services/paymentSummaryService'
import { TransactionsWithPaybuttonsAndPrices } from 'services/transactionService'
import { fetchUsersForAddress, fetchUsersForAddresses } from 'services/userService'
import { clearBalanceCache, getBalanceForAddress } from './balanceCache'
import { clearDashboardCache, getUserDashboardData } from './dashboardCache'
import { DashboardData } from './types'

interface PaybuttonChangeParams {
  userId: string
}

// A tx as far as the caches are concerned: where and when it is (or was).
type CachedTxRef = TxSummaryRef & { address: { address: string } }

const clearDashboardsForAddresses = async (addressStringList: string[]): Promise<void> => {
  const users = await fetchUsersForAddresses(addressStringList)
  await Promise.all(users.map(async u => await clearDashboardCache(u.id)))
}

/**
 * Runs every step even if an earlier one fails, then throws the first failure:
 * the DB (summaries) and Redis (caches) fail independently, and one being down
 * shouldn't leave the other stale as well.
 */
const runAllSteps = async (steps: Array<() => Promise<void>>): Promise<void> => {
  const errors: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    } catch (err) {
      errors.push(err)
    }
  }
  if (errors.length > 0) throw errors[0]
}

/*
 * What has to follow a change to txs or paybuttons so that dashboards and
 * balances reflect it. Payment summaries (in the DB) are brought up to date
 * before the dashboards built from them are dropped (from Redis).
 */
export const CacheSet = {
  // `previousTimestamp` is the timestamp the tx had before this change, if it
  // existed already: confirming a tx moves it from when it was first seen to
  // its block's time, and it must leave the bucket it was counted in. 'unknown'
  // if it existed but where isn't known; its address's summary is then rebuilt.
  txCreation: async (tx: TransactionsWithPaybuttonsAndPrices, previousTimestamp?: number | 'unknown'): Promise<void> => {
    if (previousTimestamp === 'unknown') {
      try {
        await invalidatePaymentSummaries({ addressIds: [tx.addressId] })
      } catch (err: any) {
        // Recorded for retry; not a reason to fail the handling of the tx.
        console.error(`[SUMMARY] Failed to mark payment summary of address ${tx.addressId} stale, will retry: ${String(err?.message ?? err)}`)
      }
    } else {
      await refreshPaymentSummariesForTxs([
        { addressId: tx.addressId, timestamp: tx.timestamp },
        ...(previousTimestamp !== undefined ? [{ addressId: tx.addressId, timestamp: previousTimestamp }] : [])
      ])
    }
    // Dropped rather than adjusted by the tx's amount: this also runs when a tx
    // that is already counted changes (every tx is seen in the mempool and again
    // in its block), and a balance computed meanwhile may or may not include it.
    await clearBalanceCache(tx.address.address)
    const users = await fetchUsersForAddress(tx.address.address)
    await Promise.all(
      users.map(async u => {
        await clearDashboardCache(u.id)
      })
    )
  },
  // `updatedAddressIds` are the addresses that had existing txs changed (as
  // opposed to created): where those txs were before is not known here, so
  // their summaries are rebuilt whole rather than refreshed around the txs.
  txsCreation: async (txs: TransactionsWithPaybuttonsAndPrices[], updatedAddressIds: string[] = []): Promise<void> => {
    const updated = new Set(updatedAddressIds)
    const differentAddresses = [...new Set(txs.map(tx => tx.address.address))]
    await runAllSteps([
      async () => {
        if (updated.size > 0) await invalidatePaymentSummaries({ addressIds: [...updated] })
      },
      async () => await refreshPaymentSummariesForTxs(txs.filter(tx => !updated.has(tx.addressId))),
      async () => await clearDashboardsForAddresses(differentAddresses),
      ...differentAddresses.map(addr => async () => await clearBalanceCache(addr))
    ])
  },
  txsDeletion: async (txs: CachedTxRef[]): Promise<void> => {
    const differentAddresses = [...new Set(txs.map(tx => tx.address.address))]
    await runAllSteps([
      async () => await refreshPaymentSummariesForTxs(txs),
      async () => await clearDashboardsForAddresses(differentAddresses),
      ...differentAddresses.map(addr => async () => await clearBalanceCache(addr))
    ])
  },
  // After txs of these addresses were created, changed or linked to prices in
  // bulk (syncs, price relinking) without the caches being told which: mark
  // their payment summaries stale, to be rebuilt from the DB, and drop their
  // balance and their users' dashboard caches.
  addressesSynced: async (addressStringList: string[]): Promise<void> => {
    if (addressStringList.length === 0) return
    await runAllSteps([
      async () => await invalidatePaymentSummaries({ addresses: addressStringList }),
      ...addressStringList.map(addressString => async () => await clearBalanceCache(addressString)),
      async () => await clearDashboardsForAddresses(addressStringList)
    ])
  },
  // Payment summaries are per address and a dashboard reads which buttons use
  // which addresses when it is built, so a button change only has to drop it.
  paybuttonCreation: async ({ userId }: PaybuttonChangeParams): Promise<void> => {
    await clearDashboardCache(userId)
  },
  paybuttonUpdate: async ({ userId }: PaybuttonChangeParams): Promise<void> => {
    await clearDashboardCache(userId)
  },
  paybuttonDeletion: async ({ userId }: PaybuttonChangeParams): Promise<void> => {
    await clearDashboardCache(userId)
  }
}

type MethodName = 'dashboardData' | 'addressBalance'

export class CacheGet {
  // In-flight calls keyed by method + arguments. Concurrent callers with the
  // same key share one promise instead of failing or duplicating the work.
  private static readonly pendingCalls = new Map<string, Promise<unknown>>()

  private static async executeCall<T>(
    key: string,
    methodName: MethodName,
    fn: () => Promise<T>,
    args: unknown[] = []
  ): Promise<T> {
    const callKey = JSON.stringify([methodName, key, ...args])
    const pending = this.pendingCalls.get(callKey)
    if (pending !== undefined) {
      return await (pending as Promise<T>)
    }

    const promise = (async () => {
      try {
        return await fn()
      } finally {
        this.pendingCalls.delete(callKey)
      }
    })()
    this.pendingCalls.set(callKey, promise)
    return await promise
  }

  static async dashboardData (userId: string, timezone: string, buttonIds?: string[]): Promise<DashboardData> {
    return await this.executeCall(userId, 'dashboardData', async () => {
      return await getUserDashboardData(userId, timezone, buttonIds)
    }, [timezone, buttonIds ?? []])
  }

  static async addressBalance (addressString: string): Promise<AddressPaymentInfo> {
    return await this.executeCall(addressString, 'addressBalance', async () => {
      return await getBalanceForAddress(addressString)
    })
  }
}
