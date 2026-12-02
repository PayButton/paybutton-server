import { Prisma } from '@prisma/client'
import prisma from 'prisma-local/clientInstance'
import { redis } from 'redis/clientInstance'
import {
  CAD_QUOTE_ID,
  N_OF_QUOTES,
  PAYMENT_SUMMARY_BUCKET_SECONDS,
  PAYMENT_SUMMARY_INSERT_BATCH_SIZE,
  PAYMENT_SUMMARY_AGED_REBUILD_RETRY_MS,
  PAYMENT_SUMMARY_AGED_REBUILD_SPREAD_MS,
  PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE,
  PAYMENT_SUMMARY_MAX_AGE_MS,
  PAYMENT_SUMMARY_MAX_BUCKETS_PER_REFRESH,
  PAYMENT_SUMMARY_REBUILD_CONCURRENCY,
  PAYMENT_SUMMARY_REBUILD_FAILURE_BACKOFF_MS,
  PAYMENT_SUMMARY_REBUILD_REPEAT_DELAY,
  PAYMENT_SUMMARY_REBUILD_WINDOW_TXS,
  PAYMENT_SUMMARY_STALE_PAGE_SIZE,
  PAYMENT_SUMMARY_WRITE_MAX_TRIES,
  PAYMENT_SUMMARY_WRITE_MAX_WAIT,
  PAYMENT_SUMMARY_WRITE_TIMEOUT,
  USD_QUOTE_ID
} from 'constants/index'

/*
 * AddressPaymentSummary holds each address's payments pre-aggregated in
 * 15-minute buckets, so a dashboard is one query over a few thousand rows
 * instead of a pass over the address's whole tx history.
 *
 * It only ever holds what the Transaction table says: a range of buckets is
 * refreshed by recomputing it from the txs and replacing its rows, never by
 * adding to it, so repeating a refresh (or refreshing too much) is harmless.
 * - A tx created, moved or deleted one at a time refreshes its buckets.
 * - Bulk changes (syncs, price relinking) mark the address stale instead, and
 *   stale addresses are rebuilt whole: by the jobs process periodically, and
 *   when a dashboard needs one.
 * - Marking an address stale is what everything else falls back on, so one that
 *   fails is remembered (in Redis) and retried by the jobs process.
 * - Whatever all of that still misses is caught by age: a summary not rebuilt
 *   for a week becomes due for a rebuild anyway (by the jobs process, over the
 *   following day or so; when it is due, not a deadline).
 */

export const getPaymentSummaryBucketStart = (timestamp: number): number =>
  timestamp - (timestamp % PAYMENT_SUMMARY_BUCKET_SECONDS)

interface AggregatedBucketRow {
  bucketStart: bigint | number
  usdPriceId: bigint | number
  cadPriceId: bigint | number
  paymentCount: bigint | number
  amount: Prisma.Decimal
  lastPayment: bigint | number
}

const isRetryableWriteError = (err: any): boolean => {
  const text = `${String(err?.code ?? '')} ${String(err?.meta?.code ?? '')} ${String(err?.message ?? '')}`
  // Deadlocks and lock wait timeouts (MySQL 1213 / 1205), however Prisma reports
  // them, and not getting a connection in time to start the transaction (P2028).
  return /P2034|P2028|1213|1205|deadlock|lock wait timeout/i.test(text)
}

async function withWriteRetries<T> (fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (err: any) {
      if (attempt >= PAYMENT_SUMMARY_WRITE_MAX_TRIES || !isRetryableWriteError(err)) throw err
      await new Promise(resolve => setTimeout(resolve, 100 * attempt))
    }
  }
}

/**
 * Recomputes the address's summary rows for the buckets in [from, to) from its
 * txs and replaces them. `from` and `to` must be bucket starts; `to` undefined
 * means no upper bound.
 */
async function refreshRange (addressId: string, from: number, to?: number): Promise<void> {
  const txUpperBound = to === undefined ? Prisma.empty : Prisma.sql`AND t.\`timestamp\` < ${to}`
  await withWriteRetries(async () => await prisma.$transaction(
    async (tx) => {
      // Taking this row's lock first makes writes to an address's summary run
      // one at a time, in the web and the jobs process alike. The txs are read
      // only after it is held, so of two refreshes of the same bucket the one
      // that writes last has also read last, and can't put back older totals.
      await tx.$executeRaw`
        INSERT INTO \`AddressPaymentSummaryState\` (\`addressId\`, \`lockVersion\`)
        VALUES (${addressId}, 1)
        ON DUPLICATE KEY UPDATE \`lockVersion\` = \`lockVersion\` + 1`

      // A payment is an incoming tx linked to exactly one USD and one CAD price,
      // as on the payments page. Grouped by those prices rather than multiplied
      // by them, so totals follow a price that is still changing (today's is
      // updated every minute).
      const rows = await tx.$queryRaw<AggregatedBucketRow[]>`
        SELECT x.\`bucketStart\`, x.\`usdPriceId\`, x.\`cadPriceId\`,
               COUNT(*) AS \`paymentCount\`, SUM(x.\`amount\`) AS \`amount\`, MAX(x.\`timestamp\`) AS \`lastPayment\`
        FROM (
          SELECT t.\`id\`, t.\`timestamp\`, t.\`amount\`,
                 t.\`timestamp\` - (t.\`timestamp\` % ${PAYMENT_SUMMARY_BUCKET_SECONDS}) AS \`bucketStart\`,
                 MAX(CASE WHEN p.\`quoteId\` = ${USD_QUOTE_ID} THEN p.\`id\` END) AS \`usdPriceId\`,
                 MAX(CASE WHEN p.\`quoteId\` = ${CAD_QUOTE_ID} THEN p.\`id\` END) AS \`cadPriceId\`
          FROM \`Transaction\` t
          JOIN \`PricesOnTransactions\` pt ON pt.\`transactionId\` = t.\`id\`
          JOIN \`Price\` p ON p.\`id\` = pt.\`priceId\`
          WHERE t.\`addressId\` = ${addressId}
            AND t.\`amount\` > 0
            AND t.\`timestamp\` >= ${from}
            ${txUpperBound}
          GROUP BY t.\`id\`, t.\`timestamp\`, t.\`amount\`
          HAVING COUNT(*) = ${N_OF_QUOTES} AND \`usdPriceId\` IS NOT NULL AND \`cadPriceId\` IS NOT NULL
        ) x
        GROUP BY x.\`bucketStart\`, x.\`usdPriceId\`, x.\`cadPriceId\``

      await tx.addressPaymentSummary.deleteMany({
        where: {
          addressId,
          bucketStart: { gte: from, ...(to !== undefined ? { lt: to } : {}) }
        }
      })
      for (let i = 0; i < rows.length; i += PAYMENT_SUMMARY_INSERT_BATCH_SIZE) {
        await tx.addressPaymentSummary.createMany({
          data: rows.slice(i, i + PAYMENT_SUMMARY_INSERT_BATCH_SIZE).map(row => ({
            addressId,
            bucketStart: Number(row.bucketStart),
            usdPriceId: Number(row.usdPriceId),
            cadPriceId: Number(row.cadPriceId),
            paymentCount: Number(row.paymentCount),
            amount: row.amount,
            lastPayment: Number(row.lastPayment)
          }))
        })
      }
    },
    {
      maxWait: PAYMENT_SUMMARY_WRITE_MAX_WAIT,
      timeout: PAYMENT_SUMMARY_WRITE_TIMEOUT,
      // No gap locks: under the default REPEATABLE READ, replacing the rows of
      // two addresses that are neighbours in the primary key can deadlock.
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted
    }
  ))
}

/** Bucket starts merged into [from, to) ranges of adjacent buckets. */
const mergeBuckets = (bucketStarts: number[]): Array<[from: number, to: number]> => {
  const ranges: Array<[number, number]> = []
  for (const start of [...new Set(bucketStarts)].sort((a, b) => a - b)) {
    const last = ranges[ranges.length - 1]
    if (last !== undefined && last[1] === start) {
      last[1] = start + PAYMENT_SUMMARY_BUCKET_SECONDS
    } else {
      ranges.push([start, start + PAYMENT_SUMMARY_BUCKET_SECONDS])
    }
  }
  return ranges
}

/**
 * Brings the address's summary up to date for txs at these timestamps: both the
 * current timestamp of each tx that was created or changed and, if it moved or
 * was deleted, the one it had before.
 */
export async function refreshPaymentSummaryForTimestamps (addressId: string, timestamps: number[]): Promise<void> {
  for (const [from, to] of mergeBuckets(timestamps.map(getPaymentSummaryBucketStart))) {
    await refreshRange(addressId, from, to)
  }
}

export interface TxSummaryRef {
  addressId: string
  timestamp: number
}

/**
 * Like refreshPaymentSummaryForTimestamps for txs of any number of addresses.
 * An address with txs in too many different buckets is marked stale instead, to
 * be rebuilt whole. Never throws: an address whose refresh fails is marked
 * stale, so tx handling isn't held up and the summary still gets corrected.
 */
export async function refreshPaymentSummariesForTxs (txs: TxSummaryRef[]): Promise<void> {
  const timestampsByAddressId = new Map<string, number[]>()
  for (const tx of txs) {
    timestampsByAddressId.set(tx.addressId, [...(timestampsByAddressId.get(tx.addressId) ?? []), tx.timestamp])
  }
  const toInvalidate: string[] = []
  for (const [addressId, timestamps] of timestampsByAddressId) {
    const buckets = new Set(timestamps.map(getPaymentSummaryBucketStart))
    if (buckets.size > PAYMENT_SUMMARY_MAX_BUCKETS_PER_REFRESH) {
      toInvalidate.push(addressId)
      continue
    }
    try {
      await refreshPaymentSummaryForTimestamps(addressId, timestamps)
    } catch (err: any) {
      console.error(`[SUMMARY] Failed to refresh payment summary of address ${addressId}, marking it stale: ${String(err?.message ?? err)}`)
      toInvalidate.push(addressId)
    }
  }
  if (toInvalidate.length === 0) return
  try {
    await invalidatePaymentSummaries({ addressIds: toInvalidate })
  } catch (err: any) {
    // Recorded for retry by invalidatePaymentSummaries.
    console.error(`[SUMMARY] Failed to mark ${toInvalidate.length} payment summaries stale, will retry: ${String(err?.message ?? err)}`)
  }
}

type AddressSelector = { addressIds: string[] } | { addresses: string[] } | 'all'

// Invalidations that failed, to be retried: 'all', 'id:<address id>' or
// 'address:<address string>'. In Redis because the failure can happen in the
// app process (or a script) while the retry runs in the jobs process, and
// because what usually makes one fail is the DB being unreachable.
const PENDING_INVALIDATIONS_KEY = 'paymentSummaries:pendingInvalidations'

const pendingMembersOf = (selector: AddressSelector): string[] => {
  if (selector === 'all') return ['all']
  return 'addressIds' in selector
    ? selector.addressIds.map(id => `id:${id}`)
    : selector.addresses.map(address => `address:${address}`)
}

async function recordPendingInvalidation (selector: AddressSelector): Promise<void> {
  const members = pendingMembersOf(selector)
  try {
    for (let i = 0; i < members.length; i += PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE) {
      await redis.sadd(PENDING_INVALIDATIONS_KEY, ...members.slice(i, i + PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE))
    }
  } catch (err: any) {
    console.error(`[SUMMARY] Failed to record ${members.length} payment summary invalidations for retry: ${String(err?.message ?? err)}`)
  }
}

/**
 * Marks the payment summaries of these addresses stale: their rows stay (and
 * keep being served) until rebuildAddressPaymentSummary replaces them. If it
 * fails, the invalidation is recorded for retryPendingPaymentSummaryInvalidations
 * before the error is thrown: a summary left marked as built would otherwise
 * never be looked at again.
 */
export async function invalidatePaymentSummaries (selector: AddressSelector): Promise<void> {
  try {
    await invalidatePaymentSummariesNow(selector)
  } catch (err) {
    await recordPendingInvalidation(selector)
    throw err
  }
}

// Pending invalidations a retry pass has taken on and not yet applied. They
// are moved here rather than just removed from the pending set, so a pass that
// is cut short (the jobs process restarting) doesn't take them with it, and
// rather than left in the pending set, so one recorded again while the pass
// runs isn't removed along with the ones the pass covers.
const CLAIMED_INVALIDATIONS_KEY = 'paymentSummaries:claimedInvalidations'

const forEachBatch = async (members: string[], fn: (batch: string[]) => Promise<unknown>): Promise<void> => {
  for (let i = 0; i < members.length; i += PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE) {
    await fn(members.slice(i, i + PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE))
  }
}

/**
 * Retries the invalidations that failed, in any process. Never throws: what
 * fails again stays recorded for the next call. Returns how many it took on.
 */
export async function retryPendingPaymentSummaryInvalidations (): Promise<number> {
  let members: string[]
  try {
    const pending = await redis.smembers(PENDING_INVALIDATIONS_KEY)
    await forEachBatch(pending, async batch => {
      await redis.sadd(CLAIMED_INVALIDATIONS_KEY, ...batch)
      await redis.srem(PENDING_INVALIDATIONS_KEY, ...batch)
    })
    // Including what an earlier pass claimed and didn't get to apply.
    members = await redis.smembers(CLAIMED_INVALIDATIONS_KEY)
  } catch (err: any) {
    console.error(`[SUMMARY] Failed to read pending payment summary invalidations: ${String(err?.message ?? err)}`)
    return 0
  }
  if (members.length === 0) return 0
  const idMembers = members.filter(member => member.startsWith('id:'))
  const addressMembers = members.filter(member => member.startsWith('address:'))
  // Invalidating everything covers every other member.
  const groups: Array<[selector: AddressSelector, members: string[]]> = members.includes('all')
    ? [['all', members]]
    : [
        [{ addressIds: idMembers.map(member => member.slice('id:'.length)) }, idMembers],
        [{ addresses: addressMembers.map(member => member.slice('address:'.length)) }, addressMembers]
      ]
  let applied = 0
  for (const [selector, groupMembers] of groups) {
    if (groupMembers.length === 0) continue
    try {
      await invalidatePaymentSummariesNow(selector)
      await forEachBatch(groupMembers, async batch => await redis.srem(CLAIMED_INVALIDATIONS_KEY, ...batch))
      applied += groupMembers.length
    } catch (err: any) {
      // Left claimed, for the next pass.
      console.error(`[SUMMARY] Retrying ${groupMembers.length} payment summary invalidations failed again: ${String(err?.message ?? err)}`)
    }
  }
  console.log(`[SUMMARY] Applied ${applied}/${members.length} pending payment summary invalidations.`)
  return members.length
}

async function invalidatePaymentSummariesNow (selector: AddressSelector): Promise<void> {
  const invalidate = async (where: Prisma.Sql): Promise<void> => {
    // From Address rather than a list of values, so ids of addresses deleted
    // meanwhile are skipped instead of failing the whole statement.
    await withWriteRetries(async () => await prisma.$executeRaw`
      INSERT INTO \`AddressPaymentSummaryState\` (\`addressId\`, \`invalidations\`)
      SELECT a.\`id\`, 1 FROM \`Address\` a ${where} ORDER BY a.\`id\`
      ON DUPLICATE KEY UPDATE
        \`AddressPaymentSummaryState\`.\`invalidations\` = \`AddressPaymentSummaryState\`.\`invalidations\` + 1,
        \`AddressPaymentSummaryState\`.\`builtAt\` = NULL`)
  }
  if (selector === 'all') {
    await invalidate(Prisma.empty)
    return
  }
  const byId = 'addressIds' in selector
  const values = [...new Set(byId ? selector.addressIds : selector.addresses)]
  for (let i = 0; i < values.length; i += PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE) {
    const batch = Prisma.join(values.slice(i, i + PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE))
    await invalidate(byId ? Prisma.sql`WHERE a.\`id\` IN (${batch})` : Prisma.sql`WHERE a.\`address\` IN (${batch})`)
  }
}

/**
 * Rebuilds the address's whole payment summary from its txs, a window of txs
 * at a time so no single transaction holds its lock for long. Returns whether
 * the summary is now marked as built: false if it was invalidated again while
 * being rebuilt (it stays stale and is rebuilt again later).
 */
export async function rebuildAddressPaymentSummary (addressId: string): Promise<boolean> {
  const state = await prisma.addressPaymentSummaryState.findUnique({
    where: { addressId },
    select: { invalidations: true }
  })
  const invalidations = state?.invalidations ?? 0

  // The windows cover every timestamp from 0 with no upper bound on the last
  // one, so rows of txs that no longer exist are removed as well.
  let from = 0
  while (true) {
    const boundaryTx = await prisma.transaction.findFirst({
      where: { addressId, timestamp: { gte: from } },
      orderBy: { timestamp: 'asc' },
      skip: PAYMENT_SUMMARY_REBUILD_WINDOW_TXS,
      select: { timestamp: true }
    })
    const to = boundaryTx === null
      ? undefined
      : Math.max(getPaymentSummaryBucketStart(boundaryTx.timestamp), from + PAYMENT_SUMMARY_BUCKET_SECONDS)
    await refreshRange(addressId, from, to)
    if (to === undefined) break
    from = to
  }

  const marked = await prisma.addressPaymentSummaryState.updateMany({
    where: { addressId, invalidations },
    data: { builtAt: new Date() }
  })
  return marked.count > 0
}

// Rebuilds running in this process, by address id, shared by concurrent callers
// (dashboard loads of the same user, the periodic job).
const rebuildsInFlight = new Map<string, Promise<boolean>>()
// When each address's last rebuild failed, so dashboard polling doesn't restart
// a rebuild that keeps failing every few seconds.
const rebuildFailedAt = new Map<string, number>()

let runningRebuilds = 0
const rebuildQueue: Array<() => void> = []

async function withRebuildSlot<T> (fn: () => Promise<T>): Promise<T> {
  if (runningRebuilds < PAYMENT_SUMMARY_REBUILD_CONCURRENCY) {
    runningRebuilds++
  } else {
    // Woken by a finishing rebuild, which hands its slot over.
    await new Promise<void>(resolve => rebuildQueue.push(resolve))
  }
  try {
    return await fn()
  } finally {
    const next = rebuildQueue.shift()
    if (next !== undefined) {
      next()
    } else {
      runningRebuilds--
    }
  }
}

const isRebuildBackedOff = (addressId: string): boolean => {
  const failedAt = rebuildFailedAt.get(addressId)
  return failedAt !== undefined && Date.now() - failedAt < PAYMENT_SUMMARY_REBUILD_FAILURE_BACKOFF_MS
}

/**
 * Rebuilds the payment summary of each of these addresses that is stale (or,
 * with `evenIfBuilt`, of each of them), one after the other. Never throws;
 * returns how many are now built.
 */
export async function rebuildPaymentSummaries (addressIds: string[], { evenIfBuilt = false } = {}): Promise<number> {
  // Set when running on a production dump, to keep full-history reads off a dev machine's DB.
  if (process.env.SKIP_CACHE_REBUILD !== undefined) return 0
  let built = 0
  for (const addressId of new Set(addressIds)) {
    let run = rebuildsInFlight.get(addressId)
    if (run === undefined) {
      if (isRebuildBackedOff(addressId)) continue
      run = (async () => {
        try {
          const result = await withRebuildSlot(async () => {
            if (!evenIfBuilt) {
              // Checked once it is this address's turn: another caller's rebuild
              // may have finished while this one was waiting.
              const stale = await fetchStalePaymentSummaryAddressIds([addressId])
              if (stale.length === 0) return true
            }
            return await rebuildAddressPaymentSummary(addressId)
          })
          rebuildFailedAt.delete(addressId)
          return result
        } catch (err: any) {
          rebuildFailedAt.set(addressId, Date.now())
          console.error(`[SUMMARY] Failed to rebuild payment summary of address ${addressId}: ${String(err?.message ?? err)}`)
          return false
        } finally {
          rebuildsInFlight.delete(addressId)
        }
      })()
      rebuildsInFlight.set(addressId, run)
    }
    if (await run) built++
  }
  return built
}

/** Of these addresses, the ids of those whose payment summary isn't built. */
export async function fetchStalePaymentSummaryAddressIds (addressIds: string[]): Promise<string[]> {
  if (addressIds.length === 0) return []
  const built = await prisma.addressPaymentSummaryState.findMany({
    where: { addressId: { in: addressIds }, builtAt: { not: null } },
    select: { addressId: true }
  })
  const builtIds = new Set(built.map(s => s.addressId))
  return addressIds.filter(id => !builtIds.has(id))
}

/**
 * Rebuilds every payment summary that is stale or was never built (after the
 * migration that added them, that is all of them), after retrying the
 * invalidations that failed earlier.
 */
export async function rebuildStalePaymentSummaries (): Promise<{ stale: number, built: number }> {
  if (process.env.SKIP_CACHE_REBUILD !== undefined) return { stale: 0, built: 0 }
  await retryPendingPaymentSummaryInvalidations()
  const startTime = Date.now()
  let stale = 0
  let built = 0
  let lastId: string | undefined
  while (true) {
    const page: Array<{ id: string }> = await prisma.address.findMany({
      where: {
        ...(lastId !== undefined ? { id: { gt: lastId } } : {}),
        OR: [
          { paymentSummaryState: null },
          { paymentSummaryState: { builtAt: null } }
        ]
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: PAYMENT_SUMMARY_STALE_PAGE_SIZE
    })
    if (page.length === 0) break
    lastId = page[page.length - 1].id
    stale += page.length
    built += await rebuildPaymentSummaries(page.map(a => a.id))
  }
  if (stale > 0) {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
    console.log(`[SUMMARY] Rebuilt ${built}/${stale} stale payment summaries in ${elapsed}s.`)
  }
  return { stale, built }
}

// When the rebuild of a summary that had reached its maximum age last failed.
// Those are oldest and would otherwise be picked again by every pass, leaving
// the ones after them waiting for as long as they keep failing.
const agedRebuildFailedAt = new Map<string, number>()

/**
 * Rebuilds the oldest of the payment summaries that haven't been rebuilt for
 * PAYMENT_SUMMARY_MAX_AGE_MS, though nothing marked them stale. They stay
 * marked as built meanwhile: they are presumably right, this is the safety net
 * for when they aren't. Each call (the jobs process makes one per rebuild pass)
 * takes only as many as spreads all the summaries over
 * PAYMENT_SUMMARY_AGED_REBUILD_SPREAD_MS, so the age is when a summary becomes
 * due, not a deadline. Returns how many it rebuilt.
 */
export async function rebuildAgedPaymentSummaries (): Promise<number> {
  if (process.env.SKIP_CACHE_REBUILD !== undefined) return 0
  const now = Date.now()
  for (const [addressId, failedAt] of agedRebuildFailedAt) {
    if (now - failedAt >= PAYMENT_SUMMARY_AGED_REBUILD_RETRY_MS) agedRebuildFailedAt.delete(addressId)
  }
  const total = await prisma.addressPaymentSummaryState.count()
  const perPass = Math.max(1, Math.ceil(total * PAYMENT_SUMMARY_REBUILD_REPEAT_DELAY / PAYMENT_SUMMARY_AGED_REBUILD_SPREAD_MS))
  const dueBefore = new Date(now - PAYMENT_SUMMARY_MAX_AGE_MS)
  const aged = await prisma.addressPaymentSummaryState.findMany({
    where: {
      builtAt: { lt: dueBefore },
      addressId: { notIn: [...agedRebuildFailedAt.keys()] }
    },
    orderBy: { builtAt: 'asc' },
    select: { addressId: true },
    take: perPass
  })
  const addressIds = aged.map(state => state.addressId)
  if (addressIds.length === 0) return 0
  const rebuilt = await rebuildPaymentSummaries(addressIds, { evenIfBuilt: true })
  if (rebuilt < addressIds.length) {
    // Whichever are still due weren't rebuilt.
    const stillDue = await prisma.addressPaymentSummaryState.findMany({
      where: { addressId: { in: addressIds }, builtAt: { lt: dueBefore } },
      select: { addressId: true }
    })
    stillDue.forEach(state => agedRebuildFailedAt.set(state.addressId, Date.now()))
  }
  console.log(`[SUMMARY] Rebuilt ${rebuilt}/${addressIds.length} payment summaries that had reached their maximum age.`)
  return rebuilt
}

/** The start of the oldest summary bucket of these addresses, if any has payments. */
export async function fetchOldestPaymentSummaryBucket (addressIds: string[]): Promise<number | undefined> {
  if (addressIds.length === 0) return undefined
  // Grouped by address so the DB reads one index entry per address instead of
  // scanning all their rows for a single minimum.
  const rows = await prisma.addressPaymentSummary.groupBy({
    by: ['addressId'],
    where: { addressId: { in: addressIds } },
    _min: { bucketStart: true }
  })
  let oldest: number | undefined
  for (const row of rows) {
    const bucketStart = row._min.bucketStart
    if (bucketStart !== null && (oldest === undefined || bucketStart < oldest)) oldest = bucketStart
  }
  return oldest
}

export interface PaymentSummaryTotals {
  addressId: string
  // Position in `dayStarts` of the day the payments belong to; undefined if
  // they are older than the first one.
  dayIndex?: number
  // Position in `monthStarts` of the month the payments belong to.
  monthIndex: number
  payments: number
  usd: Prisma.Decimal
  cad: Prisma.Decimal
  lastPayment: number
}

interface RawTotalsRow {
  addressId: string
  dayIndex: bigint | number | null
  monthIndex: bigint | number
  payments: Prisma.Decimal | bigint | number
  usd: Prisma.Decimal
  cad: Prisma.Decimal
  lastPayment: bigint | number
}

/**
 * Totals of these addresses' payments since monthStarts[0], per address and
 * per day and month they fall in. `dayStarts` and `monthStarts` are the unix
 * timestamps (ascending) at which each day and month starts for whoever is
 * asking, so the DB can group by days of any timezone; the last day and month
 * have no end.
 */
export async function fetchPaymentSummaryTotals (
  addressIds: string[],
  dayStarts: number[],
  monthStarts: number[]
): Promise<PaymentSummaryTotals[]> {
  if (addressIds.length === 0 || monthStarts.length === 0) return []
  // Newest first: the first start at or before the bucket is its day or month.
  const indexOf = (starts: number[]): Prisma.Sql => Prisma.sql`CASE ${Prisma.join(
    starts.map((start, index) => Prisma.sql`WHEN s.\`bucketStart\` >= ${start} THEN ${index}`).reverse(),
    ' '
  )} END`
  const dayIndex = dayStarts.length > 0 ? indexOf(dayStarts) : Prisma.sql`NULL`

  const rows = await prisma.$queryRaw<RawTotalsRow[]>`
    SELECT s.\`addressId\`,
           ${dayIndex} AS \`dayIndex\`,
           ${indexOf(monthStarts)} AS \`monthIndex\`,
           SUM(s.\`paymentCount\`) AS \`payments\`,
           SUM(s.\`amount\` * pu.\`value\`) AS \`usd\`,
           SUM(s.\`amount\` * pc.\`value\`) AS \`cad\`,
           MAX(s.\`lastPayment\`) AS \`lastPayment\`
    FROM \`AddressPaymentSummary\` s
    JOIN \`Price\` pu ON pu.\`id\` = s.\`usdPriceId\`
    JOIN \`Price\` pc ON pc.\`id\` = s.\`cadPriceId\`
    WHERE s.\`addressId\` IN (${Prisma.join(addressIds)})
      AND s.\`bucketStart\` >= ${monthStarts[0]}
      AND pu.\`value\` > 0
    GROUP BY s.\`addressId\`, \`dayIndex\`, \`monthIndex\``

  return rows.map(row => ({
    addressId: row.addressId,
    dayIndex: row.dayIndex === null ? undefined : Number(row.dayIndex),
    monthIndex: Number(row.monthIndex),
    payments: Number(row.payments),
    usd: new Prisma.Decimal(row.usd),
    cad: new Prisma.Decimal(row.cad),
    lastPayment: Number(row.lastPayment)
  }))
}
