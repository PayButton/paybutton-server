import { BlockInfo, ChronikClient, ConnectionStrategy, ScriptUtxo, Tx, WsConfig, WsEndpoint, WsMsgClient, WsSubScriptClient } from 'chronik-client'
import { encodeCashAddress, decodeCashAddress } from 'ecashaddrjs'
import { AddressWithTransaction, BlockchainInfo, TransactionDetails, ProcessedMessages, SubbedAddressesLog, SyncAndSubscriptionReturn, SubscriptionReturn, SimpleBlockInfo, UnconfirmedTxRecheckResult } from 'types/chronikTypes'
import { CHRONIK_MESSAGE_CACHE_DELAY, RESPONSE_MESSAGES, XEC_TIMESTAMP_THRESHOLD, XEC_NETWORK_ID, BCH_NETWORK_ID, BCH_TIMESTAMP_THRESHOLD, CHRONIK_FETCH_N_TXS_PER_PAGE, KeyValueT, NETWORK_IDS_FROM_SLUGS, SOCKET_MESSAGES, NETWORK_IDS, NETWORK_TICKERS, MainNetworkSlugsType, MAX_MEMPOOL_TXS_TO_PROCESS_AT_A_TIME, MAX_CONFIRMED_TXS_TO_PROCESS_AT_A_TIME, MEMPOOL_PROCESS_DELAY, CONFIRMED_TX_PROCESS_DELAY, CHRONIK_INITIALIZATION_DELAY, CHRONIK_SYNCING_WAIT_TIMEOUT_MS, LATENCY_TEST_CHECK_DELAY, INITIAL_ADDRESS_SYNC_FETCH_CONCURRENTLY, TX_EMIT_BATCH_SIZE, DB_COMMIT_BATCH_SIZE, MAX_TXS_PER_ADDRESS, TX_BATCH_POLLING_DELAY, SLOW_ADDRESS_SYNC_LOG_THRESHOLD, SLOWEST_ADDRESSES_TO_LOG, SYNC_PROBE_N_TXS, SYNC_PROBE_TIMESTAMP_MARGIN_SECONDS, CHRONIK_HTTP_MAX_TRIES, CHRONIK_HTTP_BASE_DELAY_MS, CHRONIK_WS_BASE_DELAY_MS, CHRONIK_WS_MAX_DELAY_MS, CHRONIK_HTTP_ATTEMPT_TIMEOUT_MS, CHRONIK_REQUEST_TIMEOUT_MS, CHRONIK_UNAVAILABLE_BACKOFF_MS } from 'constants/index'
import { productionAddresses } from 'prisma-local/seeds/addresses'
import prisma from 'prisma-local/clientInstance'
import {
  TransactionWithAddressAndPrices,
  createManyTransactions,
  createManyTransactionsForSync,
  filterRowsNeedingCreateMany,
  SyncPersistedTransaction,
  deleteTransactions,
  fetchUnconfirmedTransactions,
  markTransactionsOrphaned,
  upsertTransaction,
  getSimplifiedTransactions,
  getSimplifiedTrasaction,
  connectTransactionsToPricesForAddresses,
  connectTransactionsListToPrices,
  invalidateCachesForAddresses
} from './transactionService'
import { CacheSet } from 'redis/index'
import { rebuildPaymentSummaries } from './paymentSummaryService'
import {
  updateClientPaymentStatus,
  getClientPayment
} from './clientPaymentService'
import { Address, Prisma, ClientPaymentStatus } from '@prisma/client'
import xecaddr from 'xecaddrjs'
import { getAddressPrefix, satoshisToUnit, sortByAmountDesc } from 'utils/index'
import { fetchAddressesArray, fetchAllAddressesForNetworkId, getEarliestUnconfirmedTxTimestampForAddress, getLatestConfirmedTxTimestampForAddress, setSyncing, setSyncingBatch, updateLastSynced } from './addressService'
import * as ws from 'ws'
import { BroadcastTxData } from 'ws-service/types'
import config from 'config'
import { SyncProgressTracker } from 'redis/syncProgress'
import io, { Socket } from 'socket.io-client'
import moment from 'moment'
import { OpReturnData, parseError, parseOpReturnData } from 'utils/validators'
import { executeAddressTriggers, executeTriggersBatch } from './triggerService'
import { appendTxsToFile } from 'prisma-local/seeds/transactions'
import { PHASE_PRODUCTION_BUILD } from 'next/dist/shared/lib/constants'
import { AddressType } from 'ecashaddrjs/dist/types'
import { DecimalJsLike } from '@prisma/client/runtime/library'
import { TimeoutError, withTimeout } from 'utils/timeout'

// Thrown by chronik-client once every configured server failed to answer.
const ALL_CHRONIK_SERVERS_DOWN_MESSAGE = 'Error connecting to known Chronik instances'

export class ChronikUnavailableError extends Error {
  networkSlug: string

  constructor (networkSlug: string) {
    super(RESPONSE_MESSAGES.CHRONIK_UNAVAILABLE_503.message)
    this.name = 'ChronikUnavailableError'
    this.networkSlug = networkSlug
  }
}

// Whether `err` means chronik couldn't be reached at all (every server down,
// unresponsive, or the client not set up yet), as opposed to chronik answering
// with an error such as an unknown txid.
export function isChronikUnavailableError (err: unknown): boolean {
  return err instanceof ChronikUnavailableError ||
    err instanceof TimeoutError ||
    (err instanceof Error && err.message === ALL_CHRONIK_SERVERS_DOWN_MESSAGE)
}

const decoder = new TextDecoder()

/**
 * Whether a chronik error means the tx is unknown to the node: neither in a
 * block nor in the mempool. chronik-client reports it as
 * `Failed getting /tx/<txid>: 404: Transaction <txid> not found in the index`.
 * Matching on a bare `404` would also match txids that contain it.
 */
export function isChronikTxNotFoundError (err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return /not found in the index|(^|:\s)404:/.test(message)
}

export function getNullDataScriptData (outputScript: string): OpReturnData | null {
  if (outputScript.length < 2 || outputScript.length % 2 !== 0) {
    throw new Error(RESPONSE_MESSAGES.INVALID_OUTPUT_SCRIPT_LENGTH_500(outputScript.length).message)
  }
  const opReturnCode = '6a'
  const encodedProtocolPushData = '04' // '\x04'
  const encodedProtocol = '50415900' // 'PAY\x00'

  const prefixLen = (
    opReturnCode.length +
    encodedProtocolPushData.length +
    encodedProtocol.length +
    2 // version byte
  )

  const regexPattern = new RegExp(
    `${opReturnCode}${encodedProtocolPushData}${encodedProtocol}.{2}`,
    'i'
  )

  if (!regexPattern.test(outputScript.slice(0, prefixLen))) {
    return null
  }

  let dataStartIndex = prefixLen + 2

  if (outputScript.length < dataStartIndex) {
    return null
  }

  let dataPushDataHex = outputScript.slice(prefixLen, dataStartIndex)
  if (dataPushDataHex.toLowerCase() === '4c') {
    dataStartIndex = dataStartIndex + 2
    dataPushDataHex = outputScript.slice(prefixLen + 2, dataStartIndex)
  }
  const dataPushData = parseInt(dataPushDataHex, 16)
  if (outputScript.length < dataStartIndex + dataPushData * 2) {
    return null
  }

  const dataHexBuffer = Buffer.from(
    outputScript.slice(dataStartIndex, dataStartIndex + dataPushData * 2),
    'hex'
  )
  const dataString = decoder.decode(dataHexBuffer)

  const ret: OpReturnData = {
    rawMessage: dataString,
    message: parseOpReturnData(dataString),
    paymentId: ''
  }

  const paymentIdPushDataIndex = dataStartIndex + dataPushData * 2
  const paymentIdStartIndex = paymentIdPushDataIndex + 2
  const hasPaymentId = outputScript.length >= paymentIdStartIndex
  if (!hasPaymentId) {
    return ret
  }

  const paymentIdPushDataHex = outputScript.slice(paymentIdPushDataIndex, paymentIdStartIndex)
  const paymentIdPushData = parseInt(paymentIdPushDataHex, 16)
  let paymentIdString = ''
  if (outputScript.length < paymentIdStartIndex + paymentIdPushData * 2) {
    return ret
  }
  for (let i = 0; i < paymentIdPushData; i++) {
    const hexByte = outputScript.slice(paymentIdStartIndex + (i * 2), paymentIdStartIndex + (i * 2) + 2)
    // we don't decode the hex for the paymentId, since those are just random bytes.
    paymentIdString += hexByte
  }
  ret.paymentId = paymentIdString

  return ret
}

interface ChronikTxWithAddress { tx: Tx, address: Address }

type FetchBatchPhase = 'tx-drain' | 'drain-complete' | 'addresses-synced'

interface FetchedTxsBatch {
  phase: FetchBatchPhase
  chronikTxs: ChronikTxWithAddress[]
  addressesSynced: string[]
}

// WebSocket.readyState value for an open connection.
const WS_READY_STATE_OPEN = 1

export interface ChronikHealth {
  tipHeight: number
  wsConnected: boolean
  // Newest block height seen over the chronik WebSocket, null if not known yet.
  wsBlockHeight: number | null
}

export class ChronikBlockchainClient {
  chronik!: ChronikClient
  networkId!: number
  networkSlug!: string
  chronikWSEndpoint!: WsEndpoint
  confirmedTxsHashesFromLastBlock!: string[]
  wsEndpoint!: Socket
  CHRONIK_MSG_PREFIX!: string
  lastProcessedMessages!: ProcessedMessages
  initializing!: boolean
  mempoolTxsBeingProcessed!: number

  private latencyTestFinished: boolean
  // Bumped every time a new chronik WS endpoint is created, so callbacks and
  // retry loops belonging to a replaced endpoint can tell they are stale.
  private wsGeneration = 0
  private wsClosedOnPurpose = false
  // Whether a WS connection has been opened before, so later ones are reconnects.
  private wsHasConnected = false
  // Post-reconnect backfill in progress, and whether another reconnect asked for one meanwhile.
  private wsBackfillRun: Promise<void> | undefined
  private wsBackfillPending = false
  private confirmedTxsBeingProcessed = 0
  // Height of the newest block announced over the current WS connection, or the
  // chronik tip when the first health check after it connected ran. Comparing it
  // with chronik's tip shows whether block (and so tx) messages still arrive.
  private wsBlockHeight: number | undefined

  constructor (networkSlug: string) {
    this.latencyTestFinished = false
    void (async () => {
      if (process.env.WS_AUTH_KEY === '' || process.env.WS_AUTH_KEY === undefined) {
        throw new Error(RESPONSE_MESSAGES.MISSING_WS_AUTH_KEY_400.message)
      }

      this.initializing = true
      this.mempoolTxsBeingProcessed = 0
      this.networkSlug = networkSlug
      this.networkId = NETWORK_IDS_FROM_SLUGS[networkSlug]
      this.CHRONIK_MSG_PREFIX = `[CHRONIK — ${networkSlug}]`
      this.confirmedTxsHashesFromLastBlock = []
      this.lastProcessedMessages = { confirmed: {}, unconfirmed: {} }
      try {
        // Doesn't throw when the servers are down (it then keeps their order).
        this.chronik = await ChronikClient.useStrategy(
          ConnectionStrategy.ClosestFirst,
          config.networkBlockchainURLs[networkSlug]
        )
      } catch (err: any) {
        // Left unset, chronik calls fail as unavailable; without this the
        // startup waiting on the latency test would hang forever.
        console.error(`${this.CHRONIK_MSG_PREFIX}: Failed to set up the chronik client: ${err?.message as string}`)
      }
      this.latencyTestFinished = true
      if (this.chronik !== undefined) {
        this.openWs()
      }
      this.wsEndpoint = io(`${config.wsBaseURL}/broadcast`, {
        query: {
          key: process.env.WS_AUTH_KEY
        }
      })
    })()
  }

  private getLastSyncTs (addr: Address): number {
    return (addr.lastSynced != null) ? Math.floor(new Date(addr.lastSynced).getTime() / 1000) : 0
  }

  public async waitForLatencyTest (): Promise<void> {
    while (true) {
      if (this.latencyTestFinished) {
        return
      }
      await new Promise(resolve => setTimeout(resolve, LATENCY_TEST_CHECK_DELAY))
    }
  }

  private isCurrentWs (generation: number): boolean {
    return !this.wsClosedOnPurpose && generation === this.wsGeneration
  }

  // Creates a fresh chronik WS endpoint (carrying over the given address
  // subscriptions) and keeps trying to connect it until it opens or is replaced.
  private openWs (addresses: string[] = []): void {
    const generation = ++this.wsGeneration
    const endpoint = this.chronik.ws(this.getWsConfig(generation))
    endpoint.subscribeToBlocks()
    for (const addr of addresses) {
      endpoint.subscribeToAddress(addr)
    }
    this.chronikWSEndpoint = endpoint
    void this.connectWsWithRetry(endpoint, generation)
  }

  private async connectWsWithRetry (endpoint: WsEndpoint, generation: number, baseDelay = CHRONIK_WS_BASE_DELAY_MS): Promise<void> {
    // Never give up: without this socket no new payments are detected and no triggers run.
    for (let attempt = 1; this.isCurrentWs(generation); attempt++) {
      try {
        await endpoint.waitForOpen()
        if (!this.isCurrentWs(generation)) return
        console.log(`${this.CHRONIK_MSG_PREFIX}: WebSocket connected.`)
        // Also after a first connection that only worked after failing (chronik
        // was down at startup): txs from the outage were missed the same way.
        if (this.wsHasConnected || attempt > 1) {
          void this.backfillAfterReconnect()
        }
        this.wsHasConnected = true
        // Blocks announced while it was down never arrive, so start counting afresh.
        this.wsBlockHeight = undefined
        return
      } catch (err: any) {
        const delay = Math.min(baseDelay * Math.pow(2, Math.min(attempt - 1, 16)), CHRONIK_WS_MAX_DELAY_MS)
        console.error(`${this.CHRONIK_MSG_PREFIX}: WebSocket connection attempt ${attempt} failed: ${err.message as string}. Retrying in ${delay / 1000}s...`)
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }
  }

  // Txs that hit the mempool or a block while the WS was down never produce a WS
  // message, so their payments, triggers and client payment statuses would be
  // missed until the next restart. After each reconnect, sync the subscribed
  // addresses to catch them.
  // Runs one at a time; reconnects during a run schedule a single follow-up run.
  public async backfillAfterReconnect (): Promise<void> {
    if (this.wsBackfillRun !== undefined) {
      this.wsBackfillPending = true
      return
    }
    this.wsBackfillRun = (async () => {
      do {
        this.wsBackfillPending = false
        const subscribed = this.getSubscribedAddresses()
        if (subscribed.length === 0) continue
        try {
          const addresses = await fetchAddressesArray(subscribed)
          console.log(`${this.CHRONIK_MSG_PREFIX}: Syncing ${addresses.length} subscribed addresses for txs missed while the WebSocket was down...`)
          const { failedAddressesWithErrors, successfulAddressesWithCount } = await this.syncAddresses(addresses, true, true)
          const missed = Object.values(successfulAddressesWithCount).reduce((p, c) => p + c, 0)
          const failed = Object.keys(failedAddressesWithErrors).length
          console.log(`${this.CHRONIK_MSG_PREFIX}: Post-reconnect sync found ${missed} missed txs (${failed} addresses failed).`)
        } catch (err: any) {
          console.error(`${this.CHRONIK_MSG_PREFIX}: Post-reconnect sync failed: ${err.message as string}`)
        }
      } while (this.wsBackfillPending)
    })()
    try {
      await this.wsBackfillRun
    } finally {
      this.wsBackfillRun = undefined
    }
  }

  private async handleWsEnded (generation: number): Promise<void> {
    if (!this.isCurrentWs(generation)) return
    console.log(`${this.CHRONIK_MSG_PREFIX}: Reconnecting chronik WebSocket in ${CHRONIK_WS_BASE_DELAY_MS / 1000}s...`)
    await new Promise(resolve => setTimeout(resolve, CHRONIK_WS_BASE_DELAY_MS))
    if (!this.isCurrentWs(generation)) return
    this.openWs(this.getSubscribedAddresses())
  }

  public closeWs (): void {
    this.wsClosedOnPurpose = true
    this.chronikWSEndpoint?.close()
  }

  public getUrls (): string[] {
    // The client only exists once the startup latency test finished.
    if (this.chronik === undefined) {
      return config.networkBlockchainURLs[this.networkSlug] ?? []
    }
    return this.chronik.proxyInterface().getEndpointArray().map(e => e.url)
  }

  public isWsConnected (): boolean {
    return this.chronikWSEndpoint?.ws?.readyState === WS_READY_STATE_OPEN
  }

  // One chronik round trip, without retries, so it stays cheap and bounded.
  public async getHealth (timeoutMs: number): Promise<ChronikHealth> {
    if (this.chronik === undefined) {
      throw new Error('chronik client not initialized yet')
    }
    const info = await withTimeout(this.chronik.blockchainInfo(), timeoutMs, `${this.networkSlug} blockchainInfo`)
    const wsConnected = this.isWsConnected()
    if (wsConnected && this.wsBlockHeight === undefined) {
      this.wsBlockHeight = info.tipHeight
    }
    return {
      tipHeight: info.tipHeight,
      wsConnected,
      wsBlockHeight: this.wsBlockHeight ?? null
    }
  }

  public setInitialized (): void {
    this.initializing = false
  }

  private clearOldMessages (): void {
    const now = moment().unix()

    for (const key of Object.keys(this.lastProcessedMessages.unconfirmed)) {
      const ageDiffMs = (now - Number(this.lastProcessedMessages.unconfirmed[key])) * 1000
      if (ageDiffMs > CHRONIK_MESSAGE_CACHE_DELAY) {
        const { [key]: _, ...rest } = this.lastProcessedMessages.unconfirmed
        this.lastProcessedMessages.unconfirmed = rest
      }
    }

    for (const key of Object.keys(this.lastProcessedMessages.confirmed)) {
      const ageDiffMs = (now - Number(this.lastProcessedMessages.confirmed[key])) * 1000
      if (ageDiffMs > CHRONIK_MESSAGE_CACHE_DELAY) {
        const { [key]: _, ...rest } = this.lastProcessedMessages.confirmed
        this.lastProcessedMessages.confirmed = rest
      }
    }
  }

  public getSubscribedAddresses (): string[] {
    if (this.chronikWSEndpoint === undefined) return []
    const ret = this.chronikWSEndpoint.subs.scripts.map((script: WsSubScriptClient) => fromHash160(this.networkSlug, script.scriptType as AddressType, script.payload))
    return [...new Set(ret)]
  }

  private isAlreadyBeingProcessed (txid: string, confirmed: boolean): boolean {
    this.clearOldMessages()
    if (confirmed) {
      const lt = this.lastProcessedMessages.confirmed[txid]
      if (lt === undefined) {
        this.lastProcessedMessages.confirmed[txid] = moment().unix()
        return false
      }
      return true
    } else {
      const lt = this.lastProcessedMessages.unconfirmed[txid]
      if (lt === undefined) {
        this.lastProcessedMessages.unconfirmed[txid] = moment().unix()
        return false
      }
      return true
    }
  }

  private validateNetwork (networkSlug: string): void {
    if (NETWORK_IDS_FROM_SLUGS[networkSlug] !== this.networkId) { throw new Error(RESPONSE_MESSAGES.INVALID_NETWORK_SLUG_400.message) }
  }

  private async chronikCallWithRetry<T> (
    label: string,
    fn: () => Promise<T>,
    tries = CHRONIK_HTTP_MAX_TRIES,
    delayMs = CHRONIK_HTTP_BASE_DELAY_MS
  ): Promise<T> {
    if (this.chronik === undefined) {
      throw new ChronikUnavailableError(this.networkSlug)
    }
    // chronik-client's HTTP calls have no timeout, so bound each attempt here.
    const attempt = async (): Promise<T> => await withTimeout(fn(), CHRONIK_HTTP_ATTEMPT_TIMEOUT_MS, `${this.networkSlug} ${label}`)
    for (let i = 0; i < tries - 1; i++) {
      try {
        return await attempt()
      } catch (e: unknown) {
        const delay = delayMs * Math.pow(2, i)
        const errMsg = e instanceof Error ? e.message : String(e)
        console.warn(
          `${this.CHRONIK_MSG_PREFIX}: ${label} failed (${errMsg}), ` +
          `attempt ${i + 1}/${tries}, retrying in ${(delay / 1000).toFixed(1)}s...`
        )
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }

    return await attempt()
  }

  async getBlockchainInfo (networkSlug: string): Promise<BlockchainInfo> {
    this.validateNetwork(networkSlug)
    const blockchainInfo = await this.chronikCallWithRetry(
      'blockchainInfo',
      async () => await this.chronik.blockchainInfo()
    )
    return { height: blockchainInfo.tipHeight, hash: blockchainInfo.tipHash }
  }

  async getBlockInfo (networkSlug: string, height: number): Promise<SimpleBlockInfo> {
    this.validateNetwork(networkSlug)
    const blockInfo: BlockInfo = (await this.chronikCallWithRetry(
      `block ${height}`,
      async () => await this.chronik.block(height)
    )).blockInfo
    return { hash: blockInfo.hash, height: blockInfo.height, timestamp: blockInfo.timestamp }
  }

  private txThesholdFilter (address: Address) {
    return (t: Tx, _index: number, _array: Tx[]): boolean => {
      return (
        t.block === undefined ||
        (t.block?.timestamp >= XEC_TIMESTAMP_THRESHOLD && address.networkId === XEC_NETWORK_ID) ||
        (t.block?.timestamp >= BCH_TIMESTAMP_THRESHOLD && address.networkId === BCH_NETWORK_ID)
      )
    }
  }

  private getTransactionAmountAndData (transaction: Tx, addressString: string): {amount: Prisma.Decimal, opReturn: string} {
    let totalOutput = 0n
    let totalInput = 0n
    const addressFormat = xecaddr.detectAddressFormat(addressString)
    const script = toHash160(addressString).hash160
    let opReturn = ''

    for (const output of transaction.outputs) {
      if (output.outputScript.includes(script)) {
        totalOutput += output.sats
      }
      if (opReturn === '') {
        const nullScriptData = getNullDataScriptData(output.outputScript)
        if (nullScriptData !== null) {
          opReturn = JSON.stringify(
            nullScriptData
          )
        }
      }
    }

    for (const input of transaction.inputs) {
      if (input?.outputScript?.includes(script) === true) {
        totalInput += input.sats
      }
    }

    const satoshis = totalOutput - totalInput
    const amount = satoshisToUnit(satoshis, addressFormat)

    return {
      amount,
      opReturn
    }
  }

  private getTransactionFromChronikTransaction (transaction: Tx, address: Address): Prisma.TransactionUncheckedCreateInput {
    const { amount, opReturn } = this.getTransactionAmountAndData(transaction, address.address)
    const inputAddresses = this.getSortedInputAddresses(transaction)

    return {
      hash: transaction.txid,
      amount,
      timestamp: transaction.block !== undefined ? transaction.block.timestamp : transaction.timeFirstSeen,
      addressId: address.id,
      confirmed: transaction.block !== undefined,
      isPayment: amount > 0,
      opReturn,
      inputs: {
        create: inputAddresses
      }
    }
  }

  public async getPaginatedTxs (addressString: string, page: number, pageSize: number): Promise<Tx[]> {
    const { type, hash160 } = toHash160(addressString)
    const txsPage = await this.chronikCallWithRetry(
      `script history ${addressString} page ${page}`,
      async () => await this.chronik.script(type, hash160).history(page, pageSize)
    )

    // If there are too many txs, this might be too expensive to sync. Raise an
    // error to skip this address.
    if (txsPage.numTxs > MAX_TXS_PER_ADDRESS) {
      throw new Error(`Address ${addressString} has too many txs to sync (${txsPage.numTxs} > ${MAX_TXS_PER_ADDRESS}).`)
    }

    return txsPage.txs
  }

  /**
   * Whether fetching an address in full would change nothing, judging by its
   * newest txs (`newestTxs`, a first history page of SYNC_PROBE_N_TXS).
   * The full fetch only stores unconfirmed txs and those not older than the
   * last sync. A probe reaching SYNC_PROBE_TIMESTAMP_MARGIN_SECONDS past the
   * last sync is taken to hold all of them (not a guarantee: block timestamps
   * can go backwards, see the constant), and the fetch is then pointless if
   * each is stored as chronik reports it.
   * Anything else (probe too short, tx missing or different) gets the full fetch.
   */
  private async wouldFullFetchChangeNothing (address: Address, newestTxs: Tx[], lastSyncedTimestampSeconds: number): Promise<boolean> {
    const timestampOf = (tx: Tx): number => Number(tx.block?.timestamp ?? tx.timeFirstSeen)
    const holdsWholeHistory = newestTxs.length < SYNC_PROBE_N_TXS
    if (!holdsWholeHistory) {
      const oldest = newestTxs[newestTxs.length - 1]
      if (oldest.block === undefined || oldest.block.timestamp >= lastSyncedTimestampSeconds - SYNC_PROBE_TIMESTAMP_MARGIN_SECONDS) {
        return false
      }
    }
    const txsFetchWouldStore = newestTxs
      .filter(this.txThesholdFilter(address))
      .filter(t => t.block === undefined || t.block.timestamp >= lastSyncedTimestampSeconds)
    if (txsFetchWouldStore.length === 0) return true
    const stored = await prisma.transaction.findMany({
      where: { addressId: address.id, hash: { in: txsFetchWouldStore.map(t => t.txid) } },
      select: { hash: true, confirmed: true, orphaned: true, timestamp: true }
    })
    const storedByHash = new Map(stored.map(t => [t.hash, t]))
    return txsFetchWouldStore.every(tx => {
      const row = storedByHash.get(tx.txid)
      return row !== undefined && !row.orphaned && row.confirmed === (tx.block !== undefined) && row.timestamp === timestampOf(tx)
    })
  }

  private logSyncTimings (
    logPrefix: string,
    startedAt: number,
    timings: Array<{ address: string, ms: number, chronikMs: number, pages: number, newTxs: number }>
  ): void {
    const totalPages = timings.reduce((sum, t) => sum + t.pages, 0)
    const totalChronikMs = timings.reduce((sum, t) => sum + t.chronikMs, 0)
    const withNewTxs = timings.filter(t => t.newTxs > 0).length
    console.log(
      `${logPrefix} <<< Fetched ${timings.length} addresses in ${((Date.now() - startedAt) / 1000).toFixed(1)}s: ` +
      `${withNewTxs} with new txs, ${totalPages} chronik pages, ${(totalChronikMs / 1000).toFixed(1)}s total chronik time.`
    )
    const slowest = [...timings].sort((a, b) => b.ms - a.ms).slice(0, SLOWEST_ADDRESSES_TO_LOG)
    for (const t of slowest) {
      console.log(
        `${logPrefix} slowest: ${t.address} ${(t.ms / 1000).toFixed(1)}s, ${t.pages} pages, ${t.newTxs} new txs ` +
        `(chronik ${(t.chronikMs / 1000).toFixed(1)}s).`
      )
    }
  }

  /*
   * For each address, fetch pages in parallel (“burst”),
   * then use the burst’s newest/oldest timestamps to decide whether to continue.
   * Yields happen only in the generator body (after each slice finishes, and at final flush).
  */
  private async * fetchLatestTxsForAddresses (
    addresses: Address[],
    probeFirst = false
  ): AsyncGenerator<FetchedTxsBatch> {
    const logPrefix = `${this.CHRONIK_MSG_PREFIX}[PARALLEL FETCHING]`

    const totalCount = addresses.length
    console.log(
      `${logPrefix} >>> Will fetch latest txs for ${totalCount} addresses ` +
      `(addressConcurrency=${INITIAL_ADDRESS_SYNC_FETCH_CONCURRENTLY}, pageConcurrency=1).`
    )

    const chronikTxs: ChronikTxWithAddress[] = []
    const completedAddresses: string[] = []
    // Per-address timings, to find what makes a startup sync slow. "waited" is
    // time not spent fetching from chronik: mostly paused while batches are
    // committed to the DB.
    const fetchStartedAt = Date.now()
    const addressTimings: Array<{ address: string, ms: number, chronikMs: number, pages: number, newTxs: number }> = []

    let producersPaused = false
    const producerPauseWaiters: Array<() => void> = []

    const waitWhilePaused = async (): Promise<void> => {
      // producersPaused is cleared by resumeProducers during drain cycles
      // eslint-disable-next-line no-unmodified-loop-condition
      while (producersPaused) {
        await new Promise<void>(resolve => {
          producerPauseWaiters.push(resolve)
        })
      }
    }

    const resumeProducers = (): void => {
      producersPaused = false
      const waiters = producerPauseWaiters.splice(0)
      for (const resolve of waiters) {
        resolve()
      }
    }

    async function * runDrainCycle (): AsyncGenerator<FetchedTxsBatch> {
      producersPaused = true

      while (chronikTxs.length >= TX_EMIT_BATCH_SIZE) {
        const chronikTxsSlice = chronikTxs.splice(0, TX_EMIT_BATCH_SIZE)
        yield {
          phase: 'tx-drain',
          chronikTxs: chronikTxsSlice,
          addressesSynced: []
        }
      }

      if (chronikTxs.length > 0) {
        const remaining = chronikTxs.splice(0)
        yield {
          phase: 'tx-drain',
          chronikTxs: remaining,
          addressesSynced: []
        }
      }

      yield {
        phase: 'drain-complete',
        chronikTxs: [],
        addressesSynced: []
      }

      // Consumer processes drain-complete before this runs (for await next())
      producersPaused = false
      resumeProducers()
    }

    // Worker pool: maintain exactly INITIAL_ADDRESS_SYNC_FETCH_CONCURRENTLY active workers
    const activeWorkers = new Set<Promise<void>>()
    let nextAddressIndex = 0

    // Function to process a single address
    const processAddress = async (address: Address, addressIndex: number): Promise<void> => {
      const addrLogPrefix = `${logPrefix} > ${address.address}: (${addressIndex + 1}/${totalCount})`
      const lastSyncedTimestampSeconds = this.getLastSyncTs(address)
      const txThresholdFilter = this.txThesholdFilter(address)

      let nextBurstBasePageIndex = 0
      let hasReachedStoppingCondition = false
      let newTxs = 0
      const addressStartedAt = Date.now()
      let chronikMs = 0
      let pagesFetched = 0

      try {
        // Most addresses have nothing new on a restart, and a full page costs
        // chronik (and the wire) far more than is needed to find that out.
        if (probeFirst && lastSyncedTimestampSeconds > 0) {
          const probeStartedAt = Date.now()
          let newestTxs: Tx[] | undefined
          try {
            newestTxs = await this.getPaginatedTxs(address.address, 0, SYNC_PROBE_N_TXS)
            pagesFetched++
          } catch (err: any) {
            // The full fetch below reports the failure if it persists.
          } finally {
            chronikMs += Date.now() - probeStartedAt
          }
          if (newestTxs !== undefined) {
            try {
              hasReachedStoppingCondition = await this.wouldFullFetchChangeNothing(address, newestTxs, lastSyncedTimestampSeconds)
            } catch (err: any) {
              console.warn(`${addrLogPrefix} couldn't check for stored txs, fetching its txs: ${err.message as string}`)
            }
          }
        }

        while (!hasReachedStoppingCondition) {
          await waitWhilePaused()

          const pageIndex = nextBurstBasePageIndex
          let pageTxs: Tx[] = []

          const pageStartedAt = Date.now()
          try {
            pageTxs = await this.getPaginatedTxs(address.address, pageIndex, CHRONIK_FETCH_N_TXS_PER_PAGE)
            pagesFetched++
          } catch (err: any) {
            console.warn(`${addrLogPrefix} page=${pageIndex} failed: ${err.message as string}`)
            pageTxs = []
          } finally {
            chronikMs += Date.now() - pageStartedAt
          }

          if (pageIndex === 0 && pageTxs.length > 0 && lastSyncedTimestampSeconds === 0) {
            console.log(`${addrLogPrefix} never synced (no lastSynced), fetching its full history.`)
          }

          if (pageIndex === 0 && pageTxs.length === 0) {
            console.log(`${addrLogPrefix} EMPTY ADDRESS`)
            break
          }

          if (pageTxs.length < CHRONIK_FETCH_N_TXS_PER_PAGE) {
            hasReachedStoppingCondition = true
          }

          const newestTs = Number(pageTxs[0].block?.timestamp ?? pageTxs[0].timeFirstSeen)

          if (newestTs < lastSyncedTimestampSeconds) {
            console.log(`${addrLogPrefix} NO NEW TXS`)
            break
          }

          const oldestTs = Number(pageTxs[pageTxs.length - 1].block?.timestamp ?? pageTxs[pageTxs.length - 1].timeFirstSeen)

          pageTxs = pageTxs
            .filter(txThresholdFilter)
            .filter(t => t.block === undefined || t.block.timestamp >= lastSyncedTimestampSeconds)

          const newTxsInThisPage = pageTxs.length
          if (newTxsInThisPage > 0) {
            chronikTxs.push(...pageTxs.map(tx => ({ tx, address })))
            pageTxs = []
          }

          if (oldestTs < lastSyncedTimestampSeconds) {
            hasReachedStoppingCondition = true
          }

          nextBurstBasePageIndex += 1
          if (newTxsInThisPage === 0 && oldestTs < lastSyncedTimestampSeconds) {
            hasReachedStoppingCondition = true
          }
          newTxs += newTxsInThisPage
        }
      } catch (err: any) {
        console.error(`${logPrefix}: address job failed: ${err.message as string}`)
      } finally {
        const ms = Date.now() - addressStartedAt
        addressTimings.push({ address: address.address, ms, chronikMs, pages: pagesFetched, newTxs })
        if (newTxs > 0 || ms > SLOW_ADDRESS_SYNC_LOG_THRESHOLD) {
          console.log(
            `${addrLogPrefix} ${newTxs} new txs, ${pagesFetched} pages in ${(ms / 1000).toFixed(1)}s ` +
            `(chronik ${(chronikMs / 1000).toFixed(1)}s, waited ${((ms - chronikMs) / 1000).toFixed(1)}s).`
          )
        }
        completedAddresses.push(address.address)
      }
    }

    // Start next worker from the queue
    const startNextWorker = (): void => {
      if (nextAddressIndex >= totalCount) {
        // No more addresses
        return
      }

      const currentIndex = nextAddressIndex
      nextAddressIndex++

      const workerPromise = processAddress(addresses[currentIndex], currentIndex).finally(() => {
        activeWorkers.delete(workerPromise)
        // Immediately start next worker if queue has more
        startNextWorker()
      })
      activeWorkers.add(workerPromise)
    }

    // Start initial batch of workers
    const initialBatchSize = Math.min(INITIAL_ADDRESS_SYNC_FETCH_CONCURRENTLY, totalCount)
    for (let i = 0; i < initialBatchSize; i++) {
      startNextWorker()
    }

    // Poll and yield batches while workers are active
    while (activeWorkers.size > 0 || chronikTxs.length > 0) {
      if (chronikTxs.length >= TX_EMIT_BATCH_SIZE) {
        yield * runDrainCycle()
        continue
      }

      // If no active workers, yield any remaining transactions (even if < batch size)
      if (activeWorkers.size === 0 && chronikTxs.length > 0) {
        const remaining = chronikTxs.splice(0)
        yield {
          phase: 'tx-drain',
          chronikTxs: remaining,
          addressesSynced: []
        }
      }

      // Yield completed addresses if any (not during an active drain pause)
      if (completedAddresses.length > 0 && !producersPaused) {
        const completed = completedAddresses.splice(0)
        yield {
          phase: 'addresses-synced',
          chronikTxs: [],
          addressesSynced: completed
        }
      }

      // If no active workers and no more transactions, break
      if (activeWorkers.size === 0 && chronikTxs.length === 0) {
        break
      }

      // Wait a bit for more transactions or worker completion
      await Promise.race([
        Promise.all(Array.from(activeWorkers)).then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), TX_BATCH_POLLING_DELAY))
      ])
    }

    // Wait for all workers to finish (should already be done)
    if (activeWorkers.size > 0) {
      await Promise.all(Array.from(activeWorkers))
    }

    this.logSyncTimings(logPrefix, fetchStartedAt, addressTimings)

    // Final TX flush after all addresses processed
    if (chronikTxs.length >= TX_EMIT_BATCH_SIZE) {
      yield * runDrainCycle()
    } else if (chronikTxs.length > 0) {
      const remaining = chronikTxs.splice(0)
      yield {
        phase: 'tx-drain',
        chronikTxs: remaining,
        addressesSynced: []
      }
    }
  }

  public async * syncTransactionsForAddress (address: Address, fully = false, runTriggers = false): AsyncGenerator<TransactionWithAddressAndPrices[]> {
    const pageSize = CHRONIK_FETCH_N_TXS_PER_PAGE
    let page = 0
    const earliestUnconfirmedTxTimestamp = await getEarliestUnconfirmedTxTimestampForAddress(address.id)
    const latestTimestamp = earliestUnconfirmedTxTimestamp ?? await getLatestConfirmedTxTimestampForAddress(address.id) ?? 0
    let maxTimestamp = 0

    while (true) {
      let transactions = await this.getPaginatedTxs(address.address, page, pageSize)

      // filter out transactions that happened before a certain date set in constants/index,
      //   this date is understood as the beginning and we don't look past it
      transactions = transactions.filter(this.txThesholdFilter(address))

      if (transactions.length === 0) {
        break
      }
      const latestBlockTimestamp = Number(transactions[0].block?.timestamp)
      if (!fully && latestBlockTimestamp < latestTimestamp) break

      const confirmedTransactions = transactions.filter(t => t.block !== undefined)
      const unconfirmedTransactions = transactions.filter(t => t.block === undefined)

      page += 1

      const transactionsToPersist = [...confirmedTransactions, ...unconfirmedTransactions].map(tx => this.getTransactionFromChronikTransaction(tx, address))
      const persistedTransactions = await createManyTransactions(transactionsToPersist)
      if (persistedTransactions.length > 0) {
        // Track the max timestamp from persisted transactions
        for (const tx of persistedTransactions) {
          maxTimestamp = Math.max(maxTimestamp, tx.timestamp)
        }

        const simplifiedTransactions = getSimplifiedTransactions(persistedTransactions)

        console.log(`${this.CHRONIK_MSG_PREFIX}: added ${simplifiedTransactions.length} txs to ${address.address}`)

        const broadcastTxData: BroadcastTxData = {} as BroadcastTxData
        broadcastTxData.messageType = 'OldTx'
        broadcastTxData.address = address.address
        broadcastTxData.txs = simplifiedTransactions

        this.wsEndpoint.emit(SOCKET_MESSAGES.TXS_BROADCAST, broadcastTxData)
        if (runTriggers) {
          await executeAddressTriggers(broadcastTxData, this.networkId)
        }
      }

      yield persistedTransactions
    }
    await setSyncing(address.address, false)

    // Only update lastSynced if new value is greater than current (or if current is null)
    const currentAddress = await prisma.address.findUnique({
      where: { address: address.address },
      select: { lastSynced: true }
    })
    const currentLastSynced = currentAddress?.lastSynced ?? null
    const newDate = new Date(maxTimestamp * 1000)

    if ((currentLastSynced == null) || currentLastSynced < newDate) {
      await updateLastSynced(address.address, maxTimestamp)
    }
  }

  private async getUtxos (address: string): Promise<ScriptUtxo[]> {
    const { type, hash160 } = toHash160(address)
    const scriptsUtxos = await this.chronikCallWithRetry(
      `script utxos ${address}`,
      async () => await this.chronik.script(type, hash160).utxos()
    )
    return scriptsUtxos.utxos
  }

  public async getBalance (address: string): Promise<bigint> {
    const utxos = await this.getUtxos(address)
    return utxos.reduce((acc, utxo) => acc + utxo.sats, 0n)
  }

  async getTransactionDetails (hash: string): Promise<TransactionDetails> {
    const tx = await this.chronikCallWithRetry(
      `tx ${hash}`,
      async () => await this.chronik.tx(hash)
    )

    const details: TransactionDetails = {
      hash: tx.txid,
      version: tx.version,
      block: {
        hash: tx.block?.hash,
        height: tx.block?.height,
        timestamp: tx.block?.timestamp.toString()
      },
      inputs: [],
      outputs: []
    }
    for (const input of tx.inputs) {
      details.inputs.push({
        value: input.sats,
        address: outputScriptToAddress(this.networkSlug, input.outputScript)
      })
    }
    for (const output of tx.outputs) {
      details.outputs.push({
        value: output.sats,
        address: outputScriptToAddress(this.networkSlug, output.outputScript)
      })
    }
    return details
  }

  private getWsConfig (generation: number): WsConfig {
    return {
      // A handler failing (e.g. chronik going down mid-block) must not become an
      // unhandled rejection, which would kill the jobs process.
      onMessage: (msg: WsMsgClient) => {
        this.processWsMessage(msg).catch((err: any) => {
          console.error(`${this.CHRONIK_MSG_PREFIX}: Failed to process ${msg.type} WebSocket message: ${err?.message as string}`)
        })
      },
      onError: (e: ws.ErrorEvent) => { console.log(`${this.CHRONIK_MSG_PREFIX}: Chronik webSocket error, type: ${e.type} | message: ${e.message} | error: ${e.error as string}`) },
      onConnect: (_: ws.Event) => { console.log(`${this.CHRONIK_MSG_PREFIX}: Chronik webSocket connection (re)established.`) },
      // chronik-client's own reconnect is unreliable: a socket error marks the
      // endpoint as manually closed (so it never reconnects), and a failed failover
      // round is not retried. With autoReconnect off every close ends up in onEnd
      // (onReconnect is never called), and we reconnect from there ourselves.
      onEnd: (e: ws.Event) => {
        // The close code tells who ended it: 1006 means the connection dropped
        // without a close frame (network/NAT/firewall), while 1000/1001 or other
        // codes with a reason mean the server or a proxy closed it on purpose.
        const { code, reason, wasClean } = e as ws.CloseEvent
        console.log(`${this.CHRONIK_MSG_PREFIX}: Chronik WebSocket ended, type: ${e.type}, code: ${code}, reason: ${reason === '' ? '(none)' : reason}, clean: ${String(wasClean)}.`)
        void this.handleWsEnded(generation)
      },
      autoReconnect: false
    }
  }

  // One entry per input address with the total it contributed, sorted by that
  // amount DESC (ties keep input order); `index` is the position in that order.
  private getSortedInputAddresses (transaction: Tx): Array<{address: string, index: number, amount: Prisma.Decimal}> {
    const addressSatsMap = new Map<string, bigint>()
    transaction.inputs.forEach((inp) => {
      const address = outputScriptToAddress(this.networkSlug, inp.outputScript)
      if (address !== undefined && address !== '') {
        const currentValue = addressSatsMap.get(address) ?? 0n
        addressSatsMap.set(address, currentValue + inp.sats)
      }
    })
    const unitDivisor = this.networkId === XEC_NETWORK_ID
      ? 1e2
      : (this.networkId === BCH_NETWORK_ID ? 1e8 : 1)
    const totals = [...addressSatsMap.entries()].map(([address, sats]) => ({
      address,
      amount: new Prisma.Decimal(sats.toString()).dividedBy(unitDivisor)
    }))
    return sortByAmountDesc(totals).map(({ address, amount }, index) => ({ address, index, amount }))
  }

  private getSortedOutputAddresses (transaction: Tx): Array<{address: string, index: number, amount: Prisma.Decimal}> {
    const addressSatsMap = new Map<string, bigint>()
    transaction.outputs.forEach((out) => {
      const address = outputScriptToAddress(this.networkSlug, out.outputScript)
      if (address !== undefined && address !== '') {
        const currentValue = addressSatsMap.get(address) ?? 0n
        addressSatsMap.set(address, currentValue + out.sats)
      }
    })
    const unitDivisor = this.networkId === XEC_NETWORK_ID
      ? 1e2
      : (this.networkId === BCH_NETWORK_ID ? 1e8 : 1)
    const result: Array<{address: string, index: number, amount: Prisma.Decimal}> = []
    let index = 0
    for (const [address, sats] of addressSatsMap.entries()) {
      const decimal = new Prisma.Decimal(sats.toString())
      const amount = decimal.dividedBy(unitDivisor)
      result.push({ address, index, amount })
      index++
    }
    return result
  }

  // At startup, lets a running sync of the tx's addresses finish before the
  // mempool handler persists it. Both paths tolerate the other inserting first
  // (upsert / createMany skipDuplicates), so this is only an ordering nicety and
  // must never block for good: a sync that died leaves `syncing` set, and with
  // MAX_MEMPOOL_TXS_TO_PROCESS_AT_A_TIME handlers stuck here all mempool
  // processing would stall. Stop waiting once initialization ends or on timeout.
  public async waitForSyncing (txId: string, addressStringArray: string[]): Promise<void> {
    if (!this.initializing) return
    console.log(`${this.CHRONIK_MSG_PREFIX}: Waiting unblocking addresses for ${txId}`)
    const deadline = Date.now() + CHRONIK_SYNCING_WAIT_TIMEOUT_MS
    while (true) {
      const addresses = await fetchAddressesArray(addressStringArray)
      if (addresses.every(a => !a.syncing)) {
        console.log(`${this.CHRONIK_MSG_PREFIX}: Finished unblocking addresses for ${txId}`)
        return
      }
      if (!this.initializing) {
        console.log(`${this.CHRONIK_MSG_PREFIX}: Initialization finished, no longer waiting on addresses for ${txId}`)
        return
      }
      if (Date.now() >= deadline) {
        const stillSyncing = addresses.filter(a => a.syncing).map(a => a.address)
        console.warn(
          `${this.CHRONIK_MSG_PREFIX}: Gave up waiting after ${CHRONIK_SYNCING_WAIT_TIMEOUT_MS / 1000}s ` +
          `for addresses still marked syncing for ${txId}: ${stillSyncing.join(', ')}`
        )
        return
      }
      await new Promise(resolve => setTimeout(resolve, CHRONIK_INITIALIZATION_DELAY))
    }
  }

  private async handleUpdateClientPaymentStatus (
    txAmount: string | number | Prisma.Decimal | DecimalJsLike,
    opReturn: string | undefined, status: ClientPaymentStatus,
    txAddress: string): Promise<void> {
    const parsedOpReturn = parseOpReturnData(opReturn ?? '')
    const paymentId = parsedOpReturn.paymentId
    if (paymentId === undefined || paymentId === '') {
      return
    }
    const clientPayment = await getClientPayment(paymentId)
    if (clientPayment === null || clientPayment.status === 'CONFIRMED') {
      return
    }
    if (clientPayment.amount !== null) {
      if (Number(clientPayment.amount) === Number(txAmount) &&
        (clientPayment.addressString === txAddress)) {
        await updateClientPaymentStatus(paymentId, status)
      }
    } else {
      if (clientPayment.addressString === txAddress) {
        await updateClientPaymentStatus(paymentId, status)
      }
    }
  }

  private async fetchTxWithRetry (
    txid: string,
    tries = CHRONIK_HTTP_MAX_TRIES,
    delayMs = CHRONIK_HTTP_BASE_DELAY_MS
  ): Promise<Tx> {
    return await this.chronikCallWithRetry(
      `tx ${txid}`,
      async () => await this.chronik.tx(txid),
      tries,
      delayMs
    )
  }

  private async processWsMessage (msg: WsMsgClient): Promise<void> {
    if (msg.type === 'Tx') {
      // delete unconfirmed transaction from our database
      // if they were cancelled and not confirmed
      if (msg.msgType === 'TX_REMOVED_FROM_MEMPOOL') {
        console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.msgType}] ${msg.txid}`)
        const transactionsToDelete = await fetchUnconfirmedTransactions(msg.txid)
        try {
          await deleteTransactions(transactionsToDelete)
        } catch (err: any) {
          const parsedError = parseError(err)
          if (parsedError.message !== RESPONSE_MESSAGES.NO_TRANSACTION_FOUND_404.message) {
            throw err
          }
        }
      } else if (msg.msgType === 'TX_CONFIRMED') {
        if (this.isAlreadyBeingProcessed(msg.txid, true)) return

        while (this.confirmedTxsBeingProcessed >= MAX_CONFIRMED_TXS_TO_PROCESS_AT_A_TIME) {
          await new Promise(resolve => setTimeout(resolve, CONFIRMED_TX_PROCESS_DELAY))
        }

        this.confirmedTxsBeingProcessed += 1
        try {
          const transaction = await this.fetchTxWithRetry(msg.txid)
          const addressesWithTransactions = await this.getAddressesForTransaction(transaction)
          console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.msgType}] ${msg.txid}`)
          this.confirmedTxsHashesFromLastBlock = [...this.confirmedTxsHashesFromLastBlock, msg.txid]
          for (const addressWithTransaction of addressesWithTransactions) {
            const { amount, opReturn } = addressWithTransaction.transaction
            await this.handleUpdateClientPaymentStatus(amount, opReturn, 'CONFIRMED' as ClientPaymentStatus, addressWithTransaction.address.address)
          }
        } catch (e: any) {
          if (isChronikTxNotFoundError(e)) {
            console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.msgType}] tx ${msg.txid} not found in chronik, marking as orphaned`)
            await markTransactionsOrphaned(msg.txid)
          } else {
            console.error(`${this.CHRONIK_MSG_PREFIX}: confirmed tx handler failed for ${msg.txid}`, e)
            const { [msg.txid]: _, ...rest } = this.lastProcessedMessages.confirmed
            this.lastProcessedMessages.confirmed = rest
          }
        } finally {
          this.confirmedTxsBeingProcessed = Math.max(0, this.confirmedTxsBeingProcessed - 1)
        }
      } else if (msg.msgType === 'TX_ADDED_TO_MEMPOOL') {
        if (this.isAlreadyBeingProcessed(msg.txid, false)) return

        while (this.mempoolTxsBeingProcessed >= MAX_MEMPOOL_TXS_TO_PROCESS_AT_A_TIME) {
          await new Promise(resolve => setTimeout(resolve, MEMPOOL_PROCESS_DELAY))
        }

        this.mempoolTxsBeingProcessed += 1
        try {
          console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.msgType}] ${msg.txid}`)
          const transaction = await this.fetchTxWithRetry(msg.txid)
          const addressesWithTransactions = await this.getAddressesForTransaction(transaction)
          await this.waitForSyncing(msg.txid, addressesWithTransactions.map(obj => obj.address.address))

          for (const addressWithTransaction of addressesWithTransactions) {
            const { created, tx } = await upsertTransaction(addressWithTransaction.transaction)
            if (tx !== undefined) {
              const broadcastTxData = this.broadcastIncomingTx(addressWithTransaction.address.address, transaction, tx)
              if (created) { // only execute trigger for newly added txs
                await executeAddressTriggers(broadcastTxData, tx.address.networkId)
              }
              const { amount, opReturn } = addressWithTransaction.transaction
              await this.handleUpdateClientPaymentStatus(amount, opReturn, 'ADDED_TO_MEMPOOL' as ClientPaymentStatus, addressWithTransaction.address.address)
            }
          }
        } catch (e) {
          console.error(`${this.CHRONIK_MSG_PREFIX}: mempool handler failed for ${msg.txid}`, e)
        } finally {
          this.mempoolTxsBeingProcessed = Math.max(0, this.mempoolTxsBeingProcessed - 1)
        }
      }
    } else if (msg.type === 'Block') {
      console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.msgType}] Height: ${msg.blockHeight} Hash: ${msg.blockHash}`)
      this.wsBlockHeight = Math.max(this.wsBlockHeight ?? 0, msg.blockHeight)
      if (msg.msgType === 'BLK_FINALIZED') {
        console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.msgType}] Syncing ${this.confirmedTxsHashesFromLastBlock.length} txs on the block...`)
        while (this.initializing) {
          await new Promise(resolve => setTimeout(resolve, CHRONIK_INITIALIZATION_DELAY))
        }
        await this.syncBlockTransactions(msg.blockHash)
        console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.msgType}] Syncing done.`)
        const subsCount = this.chronikWSEndpoint.subs.scripts.length
        console.log(`${this.CHRONIK_MSG_PREFIX}: [INFO] *Currently Subscribed to ${subsCount} addresses*`)
        this.confirmedTxsHashesFromLastBlock = []
      }
    } else if (msg.type === 'Error') {
      console.log(`${this.CHRONIK_MSG_PREFIX}: [${msg.type}] ${JSON.stringify(msg.msg)}`)
    }
  }

  private broadcastIncomingTxFromSyncRow (
    addressString: string,
    chronikTx: Tx,
    createdTx: SyncPersistedTransaction,
    opReturn: string
  ): BroadcastTxData {
    const broadcastTxData: BroadcastTxData = {} as BroadcastTxData
    broadcastTxData.address = addressString
    broadcastTxData.messageType = 'NewTx'
    const inputAddresses = this.getSortedInputAddresses(chronikTx)
    const outputAddresses = this.getSortedOutputAddresses(chronikTx)
    const stubTx = {
      hash: createdTx.hash,
      amount: createdTx.amount,
      confirmed: createdTx.confirmed,
      opReturn,
      timestamp: createdTx.timestamp,
      address: { address: addressString },
      prices: [],
      inputs: []
    } as unknown as TransactionWithAddressAndPrices
    const newSimplifiedTransaction = getSimplifiedTrasaction(
      stubTx,
      inputAddresses,
      outputAddresses
    )
    broadcastTxData.txs = [newSimplifiedTransaction]
    try {
      this.wsEndpoint.emit(SOCKET_MESSAGES.TXS_BROADCAST, broadcastTxData)
    } catch (err: any) {
      console.error(RESPONSE_MESSAGES.COULD_NOT_BROADCAST_TX_TO_WS_SERVER_500.message, err.stack)
    }
    return broadcastTxData
  }

  private broadcastIncomingTx (addressString: string, chronikTx: Tx, createdTx: TransactionWithAddressAndPrices): BroadcastTxData {
    const broadcastTxData: BroadcastTxData = {} as BroadcastTxData
    broadcastTxData.address = addressString
    broadcastTxData.messageType = 'NewTx'
    const inputAddresses = this.getSortedInputAddresses(chronikTx)
    const outputAddresses = this.getSortedOutputAddresses(chronikTx)
    const newSimplifiedTransaction = getSimplifiedTrasaction(createdTx, inputAddresses, outputAddresses)
    broadcastTxData.txs = [newSimplifiedTransaction]
    try { // emit broadcast for both unconfirmed and confirmed txs
      this.wsEndpoint.emit(SOCKET_MESSAGES.TXS_BROADCAST, broadcastTxData)
    } catch (err: any) {
      console.error(RESPONSE_MESSAGES.COULD_NOT_BROADCAST_TX_TO_WS_SERVER_500.message, err.stack)
    }
    return broadcastTxData
  }

  private async getBlockTxsPage (
    blockHash: string,
    page: number,
    pageSize: number
  ): Promise<Tx[]> {
    const blockPage = await this.chronikCallWithRetry(
      `blockTxs ${blockHash} page ${page}`,
      async () => await this.chronik.blockTxs(blockHash, page, pageSize)
    )
    return blockPage.txs
  }

  private async syncBlockTransactions (blockHash: string): Promise<void> {
    let page = 0
    const pageSize = 200
    let blockPageTxs = await this.getBlockTxsPage(blockHash, page, pageSize)
    let blockTxsToSync: Tx[] = []
    const confirmedTxHashes = new Set(this.confirmedTxsHashesFromLastBlock)
    while (blockPageTxs.length > 0 && blockTxsToSync.length < confirmedTxHashes.size) {
      const thisBlockTxsToSync = blockPageTxs.filter(tx => confirmedTxHashes.has(tx.txid))
      blockTxsToSync = [...blockTxsToSync, ...thisBlockTxsToSync]
      page += 1
      blockPageTxs = await this.getBlockTxsPage(blockHash, page, pageSize)
    }
    for (const transaction of blockTxsToSync) {
      await this.persistChronikTransaction(transaction)
    }
  }

  /**
   * Upserts `transaction` for every address of ours it touches, through the same
   * path as the websocket handlers: prices, caches and payment summaries are
   * updated, the tx is broadcast, and triggers run for rows that are new.
   * Returns the addresses it was stored for.
   */
  private async persistChronikTransaction (transaction: Tx): Promise<AddressWithTransaction[]> {
    const addressesWithTransactions = await this.getAddressesForTransaction(transaction)

    for (const addressWithTransaction of addressesWithTransactions) {
      const { created, tx } = await upsertTransaction(addressWithTransaction.transaction)
      if (tx !== undefined) {
        const broadcastTxData = this.broadcastIncomingTx(addressWithTransaction.address.address, transaction, tx)
        if (created) { // only execute trigger for newly added txs
          await executeAddressTriggers(broadcastTxData, tx.address.networkId)
        }
      }
    }
    return addressesWithTransactions
  }

  /**
   * Looks up a tx stored as unconfirmed and brings it up to date, for when the
   * websocket missed its TX_CONFIRMED / TX_REMOVED_FROM_MEMPOOL (e.g. while
   * disconnected or restarting):
   * - in a block: stored as confirmed, at the block's timestamp, and the client
   *   payments it pays are marked as confirmed;
   * - unknown to chronik: marked as orphaned, as the TX_CONFIRMED handler does;
   * - still in the mempool: left as it is.
   * Other chronik errors are thrown.
   */
  public async recheckUnconfirmedTransaction (hash: string): Promise<UnconfirmedTxRecheckResult> {
    let transaction: Tx
    try {
      transaction = await this.fetchTxWithRetry(hash)
    } catch (err) {
      if (!isChronikTxNotFoundError(err)) throw err
      await markTransactionsOrphaned(hash)
      return 'orphaned'
    }
    if (transaction.block === undefined) {
      return 'unconfirmed'
    }
    const addressesWithTransactions = await this.persistChronikTransaction(transaction)
    for (const addressWithTransaction of addressesWithTransactions) {
      const { amount, opReturn } = addressWithTransaction.transaction
      await this.handleUpdateClientPaymentStatus(amount, opReturn, 'CONFIRMED' as ClientPaymentStatus, addressWithTransaction.address.address)
    }
    return 'confirmed'
  }

  private getRelatedAddressesForTransaction (transaction: Tx): string[] {
    const inputAddresses = transaction.inputs.map(inp => outputScriptToAddress(this.networkSlug, inp.outputScript))
    const outputAddresses = transaction.outputs.map(out => outputScriptToAddress(this.networkSlug, out.outputScript))
    return [...inputAddresses, ...outputAddresses].filter(a => a !== undefined)
  }

  private async getAddressesForTransaction (transaction: Tx): Promise<AddressWithTransaction[]> {
    const relatedAddresses = this.getRelatedAddressesForTransaction(transaction)
    const addressesFromStringArray = await fetchAddressesArray(relatedAddresses)
    const addressesWithTransactions: AddressWithTransaction[] = addressesFromStringArray.map(
      address => {
        return {
          address,
          transaction: this.getTransactionFromChronikTransaction(transaction, address)
        }
      }
    )
    const zero = new Prisma.Decimal(0)
    return addressesWithTransactions.filter(
      addressWithTransaction => !(zero.equals(addressWithTransaction.transaction.amount as Prisma.Decimal))
    )
  }

  public async subscribeAddresses (addresses: Address[]): Promise<SubscriptionReturn> {
    const failedAddressesWithErrors: KeyValueT<string> = {}
    const subscribedAddresses = this.getSubscribedAddresses()
    addresses = addresses
      .filter(addr => (
        addr.networkId === this.networkId &&
      !subscribedAddresses.includes(addr.address))
      )
    if (addresses.length === 0) return { failedAddressesWithErrors }

    await Promise.all(
      addresses.map(async (address) => {
        try {
          this.chronikWSEndpoint.subscribeToAddress(address.address)
        } catch (err: any) {
          failedAddressesWithErrors[address.address] = err.stack
        }
      })
    )
    return {
      failedAddressesWithErrors
    }
  }

  private async commitTransactionsBatch (
    commitTuples: Array<{ row: Prisma.TransactionUncheckedCreateInput, raw: Tx, addressString: string }>,
    productionAddressesIds: string[],
    runTriggers: boolean,
    reconcileClientPayments = false
  ): Promise<string[]> {
    const rows = commitTuples.map(p => p.row)
    const rowsToUpsert = await filterRowsNeedingCreateMany(rows)
    const syncResult = await createManyTransactionsForSync(rowsToUpsert)
    console.log(
      `${this.CHRONIK_MSG_PREFIX} committed — created=${syncResult.insertedCount}/` +
      `${commitTuples.length}`
    )

    // Addresses whose payment summary and cached balance are now stale.
    const addressStringById = new Map(commitTuples.map(t => [t.row.addressId, t.addressString]))
    const changedAddresses = [...new Set([
      ...syncResult.inserted.map(t => t.addressId),
      ...syncResult.updatedAddressIds
    ])]
      .map(id => addressStringById.get(id))
      .filter((a): a is string => a !== undefined)

    // Link prices batch by batch instead of only at the end of the sync job, so
    // an interrupted sync (restart, deploy) doesn't leave everything unpriced.
    // A failure here is not fatal: connectAllTransactionsToPrices retries later.
    let linkedAddresses: string[] = []
    if (syncResult.inserted.length > 0) {
      try {
        const linkedIds = new Set(await connectTransactionsListToPrices(
          syncResult.inserted.map(t => ({ ...t, address: { networkId: this.networkId } })),
          { skipUnlink: true }
        ))
        linkedAddresses = syncResult.inserted
          .filter(t => linkedIds.has(t.id))
          .map(t => addressStringById.get(t.addressId))
          .filter((a): a is string => a !== undefined)
      } catch (err: any) {
        console.error(`${this.CHRONIK_MSG_PREFIX}: Failed to link prices for ${syncResult.inserted.length} synced txs: ${err.message as string}`)
      }
    }

    // The bulk path doesn't update payment summaries, so mark those of addresses
    // with newly priced or updated txs stale (and drop their caches) now instead
    // of waiting for the end of the sync, which an interrupted sync never reaches
    // (and the next sync won't see these txs as changed again). Txs left unpriced
    // are invalidated by connectAllTransactionsToPrices once it links them.
    const updatedAddresses = syncResult.updatedAddressIds
      .map(id => addressStringById.get(id))
      .filter((a): a is string => a !== undefined)
    const addressesToInvalidate = [...new Set([...linkedAddresses, ...updatedAddresses])]
    if (addressesToInvalidate.length > 0) {
      await invalidateCachesForAddresses(addressesToInvalidate)
    }

    const createdForProd = syncResult.inserted.filter(t =>
      productionAddressesIds.includes(t.addressId)
    )
    if (createdForProd.length > 0) {
      await appendTxsToFile(createdForProd)
    }

    if (runTriggers && syncResult.inserted.length > 0) {
      const triggerBatch: BroadcastTxData[] = []
      for (const createdTx of syncResult.inserted) {
        const tuple = commitTuples.find(
          t => t.row.hash === createdTx.hash && t.row.addressId === createdTx.addressId
        )
        if (tuple == null) {
          continue
        }
        const opReturn = typeof tuple.row.opReturn === 'string' ? tuple.row.opReturn : ''
        const bd = this.broadcastIncomingTxFromSyncRow(
          tuple.addressString,
          tuple.raw,
          createdTx,
          opReturn
        )
        triggerBatch.push(bd)
      }
      if (triggerBatch.length > 0) {
        await executeTriggersBatch(triggerBatch, this.networkId)
      }
      triggerBatch.length = 0
    }

    if (reconcileClientPayments) {
      await this.reconcileClientPaymentsForBatch(commitTuples)
    }

    // Get the latest timestamp of all committed transactions (including pre-existent) for each address.
    // This is redundant under normal circumstances, but is more robust than only updating for the newly created transactions.
    const addressMaxTimestamp = new Map<string, number>()
    for (const { row, addressString } of commitTuples) {
      const currentMax = addressMaxTimestamp.get(addressString) ?? 0
      addressMaxTimestamp.set(addressString, Math.max(currentMax, row.timestamp))
    }

    // Fetch current lastSynced values for all addresses
    const addressesToUpdate = Array.from(addressMaxTimestamp.keys())
    const currentAddresses = await prisma.address.findMany({
      where: {
        address: { in: addressesToUpdate }
      },
      select: {
        address: true,
        lastSynced: true
      }
    })
    const currentLastSyncedMap = new Map<string, Date | null>(
      currentAddresses.map((a: { address: string, lastSynced: Date | null }) => [a.address, a.lastSynced])
    )

    // Update lastSynced for the processed addresses (only if new value is greater)
    for (const [addr, maxTs] of addressMaxTimestamp) {
      const currentLastSynced = currentLastSyncedMap.get(addr)
      const newDate = new Date(maxTs * 1000)

      // Only update if new value is greater than current (or if current is null)
      if ((currentLastSynced == null) || currentLastSynced < newDate) {
        try {
          await updateLastSynced(addr, maxTs)
        } catch (err: any) {
          console.error(`${this.CHRONIK_MSG_PREFIX}: Failed to update lastSynced for ${addr}: ${err.message as string}`)
        }
      }
    }
    return changedAddresses
  }

  // Applies the live WS handlers' client payment rules to synced txs, whose
  // messages were missed: a confirmed tx sets its client payment to CONFIRMED,
  // an unconfirmed one to ADDED_TO_MEMPOOL. Covers every tx in the batch, not
  // only new rows, so a tx first seen before a disconnect and confirmed during
  // it is reconciled too. A failure is logged and doesn't fail the batch.
  private async reconcileClientPaymentsForBatch (
    commitTuples: Array<{ row: Prisma.TransactionUncheckedCreateInput, addressString: string }>
  ): Promise<void> {
    const zero = new Prisma.Decimal(0)
    for (const { row, addressString } of commitTuples) {
      // Same filter as getAddressesForTransaction in the live handlers.
      if (zero.equals(row.amount as Prisma.Decimal)) continue
      const opReturn = typeof row.opReturn === 'string' ? row.opReturn : undefined
      const status: ClientPaymentStatus = row.confirmed === true ? 'CONFIRMED' : 'ADDED_TO_MEMPOOL'
      try {
        await this.handleUpdateClientPaymentStatus(row.amount, opReturn, status, addressString)
      } catch (err: any) {
        console.error(`${this.CHRONIK_MSG_PREFIX}: Failed to reconcile client payment for ${row.hash} (${addressString}): ${err.message as string}`)
      }
    }
  }

  // reconcileClientPayments: also update client payment statuses as the live WS
  // handlers would (used by the post-reconnect backfill).
  public async syncAddresses (addresses: Address[], runTriggers = false, reconcileClientPayments = false, progress?: SyncProgressTracker): Promise<SyncAndSubscriptionReturn> {
    const failedAddressesWithErrors: KeyValueT<string> = {}
    const successfulAddressesWithCount: KeyValueT<number> = {}
    const productionAddressesIds = productionAddresses.filter(a => a.networkId === this.networkId).map(a => a.id)

    progress?.startNetwork(this.networkSlug, addresses.length)
    if (addresses.length === 0) {
      progress?.finishNetwork(this.networkSlug)
      return { failedAddressesWithErrors, successfulAddressesWithCount, changedAddresses: [] }
    }

    console.log(`${this.CHRONIK_MSG_PREFIX} Syncing ${addresses.length} addresses...`)
    console.time(`${this.CHRONIK_MSG_PREFIX} syncAddresses`)
    await setSyncingBatch(addresses.map(a => a.address), true)
    // Addresses whose `syncing` flag this run has cleared; the rest are cleared in
    // the finally below so a failed sync doesn't leave them flagged indefinitely.
    const releasedAddresses = new Set<string>()

    const perAddrCount = new Map<string, number>()
    addresses.forEach(a => perAddrCount.set(a.id, 0))

    interface RowWithRaw { row: Prisma.TransactionUncheckedCreateInput, raw: Tx, addressString: string }
    let toCommit: RowWithRaw[] = []
    const changedAddresses = new Set<string>()
    // A commit that throws may have persisted some rows (inserts and update
    // groups commit separately, and follow-up work runs after both), so which
    // addresses changed is then unknown.
    let changedAddressesUnknown = false
    const commit = async (tuples: RowWithRaw[]): Promise<void> => {
      try {
        const changed = await this.commitTransactionsBatch(tuples, productionAddressesIds, runTriggers, reconcileClientPayments)
        changed.forEach(a => changedAddresses.add(a))
        progress?.txsCommitted(this.networkSlug, tuples.length)
      } catch (err) {
        changedAddressesUnknown = true
        throw err
      }
    }

    try {
      const pfx = `${this.CHRONIK_MSG_PREFIX}[PARALLEL FETCHING]`
      console.log(`${pfx} will fetch batches of ${INITIAL_ADDRESS_SYNC_FETCH_CONCURRENTLY} addresses from chronik`)

      // With reconcileClientPayments, txs that are already stored still have
      // their client payments updated, so fetching them is never pointless.
      for await (const batch of this.fetchLatestTxsForAddresses(addresses, !reconcileClientPayments)) {
        if (batch.phase === 'addresses-synced') {
          // marcador de slice => desmarca syncing
          await setSyncingBatch(batch.addressesSynced, false)
          batch.addressesSynced.forEach(a => releasedAddresses.add(a))
          progress?.addressesDone(this.networkSlug, batch.addressesSynced.length)
          continue
        }

        if (batch.phase === 'drain-complete') {
          if (toCommit.length > 0) {
            const remainder = toCommit.splice(0)
            await commit(remainder)
            remainder.length = 0
          }
          continue
        }

        if (batch.chronikTxs.length === 0) {
          continue
        }

        const involvedAddrIds = new Set(batch.chronikTxs.map(({ address }) => address.id))

        try {
          const tupleFromBatch: RowWithRaw[] = batch.chronikTxs.map(({ tx, address }) => {
            const row = this.getTransactionFromChronikTransaction(tx, address)
            return { row, raw: tx, addressString: address.address }
          })

          for (const { row } of tupleFromBatch) {
            perAddrCount.set(row.addressId, (perAddrCount.get(row.addressId) ?? 0) + 1)
          }

          toCommit.push(...tupleFromBatch)
          // Release memory
          tupleFromBatch.length = 0

          if (toCommit.length >= DB_COMMIT_BATCH_SIZE) {
            const commitPairs = toCommit.splice(0, DB_COMMIT_BATCH_SIZE)
            await commit(commitPairs)
            // Clear commitPairs
            commitPairs.length = 0
          }
        } catch (err: any) {
          console.error(`${this.CHRONIK_MSG_PREFIX}: ERROR in batch (scoped): ${err.message as string}`)
          // Only mark addresses that were actually in this batch
          for (const a of addresses) {
            if (involvedAddrIds.has(a.id)) {
              failedAddressesWithErrors[a.address] = err.stack ?? String(err)
            }
          }
          continue
        }
      }

      // final DB flush (se sobrou menos que DB_COMMIT_BATCH_SIZE)
      if (toCommit.length > 0) {
        await commit(toCommit)
        toCommit = []
      }

      // build success map
      addresses.forEach(a => {
        successfulAddressesWithCount[a.address] = perAddrCount.get(a.id) ?? 0
      })
    } catch (err: any) {
      console.error(`${this.CHRONIK_MSG_PREFIX}: FATAL ERROR in parallel sync: ${err.message as string}`)
      addresses.forEach(a => {
        if ((perAddrCount.get(a.id) ?? 0) === 0) {
          failedAddressesWithErrors[a.address] = err.stack ?? String(err)
        }
      })
    } finally {
      const unreleased = addresses.map(a => a.address).filter(a => !releasedAddresses.has(a))
      if (unreleased.length > 0) {
        try {
          await setSyncingBatch(unreleased, false)
        } catch (err: any) {
          console.error(`${this.CHRONIK_MSG_PREFIX}: Failed to clear syncing flag for ${unreleased.length} addresses: ${err.message as string}`)
        }
      }
    }

    progress?.addressesFailed(this.networkSlug, failedAddressesWithErrors)
    progress?.finishNetwork(this.networkSlug)

    const failed = Object.keys(failedAddressesWithErrors)
    const total = Object.values(successfulAddressesWithCount).reduce((p, c) => p + c, 0)
    console.log(`${this.CHRONIK_MSG_PREFIX} Finished syncing ${total} txs for ${addresses.length} addresses with ${failed.length} errors.`)
    console.timeEnd(`${this.CHRONIK_MSG_PREFIX} syncAddresses`)

    return {
      failedAddressesWithErrors,
      successfulAddressesWithCount,
      changedAddresses: changedAddressesUnknown ? undefined : [...changedAddresses]
    }
  }

  /**
   * Returns the addresses whose txs changed (new or updated), or undefined if
   * the sync failed in a way that leaves that unknown.
   */
  public async syncMissedTransactions (progress?: SyncProgressTracker): Promise<string[] | undefined> {
    // With chronik down, every address would only fail after its own retries,
    // holding up the jobs that wait for this sync. Skip it instead: the web
    // process syncs the subscribed addresses once its WebSocket gets through.
    try {
      await this.getBlockchainInfo(this.networkSlug)
    } catch (err: any) {
      console.error(`${this.CHRONIK_MSG_PREFIX}: chronik unreachable (${err.message as string}), skipping missed transactions sync.`)
      return []
    }
    const addresses = await fetchAllAddressesForNetworkId(this.networkId)
    try {
      const { failedAddressesWithErrors, successfulAddressesWithCount, changedAddresses } = await this.syncAddresses(addresses, true, false, progress)
      Object.keys(failedAddressesWithErrors).forEach((addr) => {
        console.error(`${this.CHRONIK_MSG_PREFIX}: When syncing missing addresses for address ${addr} encountered error: ${failedAddressesWithErrors[addr]}`)
      })
      console.log(`${this.CHRONIK_MSG_PREFIX}: Missed txs successfully synced per address:`)
      Object.keys(successfulAddressesWithCount).forEach((addr) => {
        if (successfulAddressesWithCount[addr] > 0) {
          console.log(`${this.CHRONIK_MSG_PREFIX}:> ${addr} — ${successfulAddressesWithCount[addr]}.`)
        }
      })
      return changedAddresses
    } catch (err: any) {
      console.error(`${this.CHRONIK_MSG_PREFIX}: ERROR: (skipping anyway) initial missing transactions sync failed: ${err.message as string} ${err.stack as string}`)
      return undefined
    }
  }

  public async subscribeInitialAddresses (): Promise<void> {
    const addresses = await fetchAllAddressesForNetworkId(this.networkId)
    try {
      await this.subscribeAddresses(addresses)
    } catch (err: any) {
      console.error(`${this.CHRONIK_MSG_PREFIX}: ERROR: (skipping anyway) initial chronik subscription failed: ${err.message as string} ${err.stack as string}`)
    }
  }

  public async getLastBlockTimestamp (): Promise<number> {
    const blockchainInfo = await this.getBlockchainInfo(this.networkSlug)
    const lastBlockInfo = await this.getBlockInfo(this.networkSlug, blockchainInfo.height)
    return lastBlockInfo.timestamp
  }
}

export function fromHash160 (networkSlug: string, type: AddressType, hash160: string): string {
  const buffer = Buffer.from(hash160, 'hex')

  // Because ecashaddrjs only accepts Uint8Array as input type, convert
  const hash160ArrayBuffer = new ArrayBuffer(buffer.length)
  const hash160Uint8Array = new Uint8Array(hash160ArrayBuffer)
  for (let i = 0; i < hash160Uint8Array.length; i += 1) {
    hash160Uint8Array[i] = buffer[i]
  }

  return encodeCashAddress(
    networkSlug,
    type,
    hash160Uint8Array
  )
}

export function toHash160 (address: string): {type: AddressType, hash160: string} {
  try {
    const { type, hash } = decodeCashAddress(address)
    return { type, hash160: hash }
  } catch (err) {
    console.log('[CHRONIK]: Error converting address to hash160')
    throw err
  }
}

// returns P2SH (type 76a914...88ac) or P2PKH (type a914...87) address
export function outputScriptToAddress (networkSlug: string, outputScript: string | undefined): string | undefined {
  if (outputScript === undefined) return undefined

  const typeTestSlice = outputScript.slice(0, 4)
  let addressType
  let hash160
  switch (typeTestSlice) {
    case '76a9':
      addressType = 'p2pkh'
      hash160 = outputScript.substring(
        outputScript.indexOf('76a914') + '76a914'.length,
        outputScript.lastIndexOf('88ac')
      )
      break
    case 'a914':
      addressType = 'p2sh'
      hash160 = outputScript.substring(
        outputScript.indexOf('a914') + 'a914'.length,
        outputScript.lastIndexOf('87')
      )
      break
    default:
      return undefined
  }

  if (hash160.length !== 40) return undefined

  return fromHash160(networkSlug, addressType as AddressType, hash160)
}

class MultiBlockchainClient {
  private clients!: Record<MainNetworkSlugsType, ChronikBlockchainClient>
  public initializing: boolean
  // Per network, until when web requests fail fast because chronik was just found unavailable.
  private readonly unavailableUntil: Partial<Record<string, number>> = {}

  constructor () {
    console.log('Initializing MultiBlockchainClient...')
    this.initializing = true
    void (async () => {
      const asyncOperations: Array<Promise<void>> = []
      this.clients = {
        ecash: this.instantiateChronikClient('ecash', asyncOperations),
        bitcoincash: this.instantiateChronikClient('bitcoincash', asyncOperations)
      }
      await Promise.all(asyncOperations)
      this.setInitialized()
      console.log('Finished initializing MultiBlockchainClient.')
    })()
  }

  public setInitialized (): void {
    this.initializing = false
    this.clients.ecash.setInitialized()
    this.clients.bitcoincash.setInitialized()
  }

  public async waitForStart (): Promise<void> {
    while (this.initializing) {
      await new Promise(resolve => setTimeout(resolve, LATENCY_TEST_CHECK_DELAY))
    }
  }

  public getUrls (): Record<MainNetworkSlugsType, string[]> {
    return {
      ecash: this.clients.ecash.getUrls(),
      bitcoincash: this.clients.bitcoincash.getUrls()
    }
  }

  private isRunningApp (): boolean {
    if (
      process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD &&
      process.env.NODE_ENV !== 'test' &&
      process.env.JOBS_ENV === undefined
    ) {
      return true
    }
    return false
  }

  private instantiateChronikClient (networkSlug: string, asyncOperations: Array<Promise<void>>): ChronikBlockchainClient {
    console.log(`[CHRONIK — ${networkSlug}] Instantiating client...`)
    const newClient = new ChronikBlockchainClient(networkSlug)

    // Subscribe addresses & Sync lost transactions on DB upon client initialization
    if (this.isRunningApp()) {
      asyncOperations.push(
        (async () => {
          await newClient.waitForLatencyTest()
          console.log(`[CHRONIK — ${networkSlug}] Subscribing addresses in database...`)
          await newClient.subscribeInitialAddresses()
        })()
      )
    } else if (process.env.NODE_ENV === 'test' || process.env.JOBS_ENV !== undefined) {
      asyncOperations.push(
        (async () => {
          await newClient.waitForLatencyTest()
        })()
      )
    }

    console.log(`Finished instantiating ${networkSlug} client.`)
    return newClient
  }

  public async getChronikHealth (networkSlug: string, timeoutMs: number): Promise<ChronikHealth> {
    const client = this.clients[networkSlug as MainNetworkSlugsType]
    if (client === undefined) {
      throw new Error(RESPONSE_MESSAGES.INVALID_NETWORK_SLUG_400.message)
    }
    return await client.getHealth(timeoutMs)
  }

  public getAllSubscribedAddresses (): SubbedAddressesLog {
    const ret = {} as any
    for (const key of Object.keys(this.clients)) {
      ret[key] = this.clients[key as MainNetworkSlugsType]?.getSubscribedAddresses()
    }
    return ret
  }

  public async subscribeAddresses (addresses: Address[]): Promise<void> {
    let failedAddressesWithErrors: KeyValueT<string> = {}
    await Promise.all(
      Object.keys(this.clients).map(async (networkSlug) => {
        const addressesOfNetwork = addresses.filter(
          (address) => address.networkId === NETWORK_IDS[NETWORK_TICKERS[networkSlug]]
        )
        const client = this.clients[networkSlug as MainNetworkSlugsType]
        try {
          const thisNetworkRes = await client.subscribeAddresses(addressesOfNetwork)
          failedAddressesWithErrors = { ...failedAddressesWithErrors, ...thisNetworkRes.failedAddressesWithErrors }
        } catch (err: any) {
          for (const a of addressesOfNetwork) failedAddressesWithErrors[a.address] = err.message
        }
      })
    )
    Object.keys(failedAddressesWithErrors).forEach((addr) => {
      console.error(`[CHRONIK]: When syncing missing addresses for address ${addr} encountered error: ${failedAddressesWithErrors[addr]}`)
    })
  }

  public async syncAddresses (addresses: Address[], runTriggers = false): Promise<SyncAndSubscriptionReturn> {
    let failedAddressesWithErrors: KeyValueT<string> = {}
    let successfulAddressesWithCount: KeyValueT<number> = {}
    let changedAddresses: string[] | undefined = []

    for (const networkSlug of Object.keys(this.clients)) {
      const thisNetworkAddresses = addresses.filter(a => a.networkId === NETWORK_IDS_FROM_SLUGS[networkSlug])
      let ret: SyncAndSubscriptionReturn
      try {
        ret = await this.clients[networkSlug as MainNetworkSlugsType].syncAddresses(thisNetworkAddresses, runTriggers)
      } catch (err: any) {
        // One network failing (e.g. its chronik being down) must not lose the other's results.
        console.error(`[CHRONIK — ${networkSlug}]: Failed to sync ${thisNetworkAddresses.length} addresses: ${err.message as string}`)
        ret = {
          failedAddressesWithErrors: Object.fromEntries(thisNetworkAddresses.map(a => [a.address, err.message])),
          successfulAddressesWithCount: {},
          changedAddresses: undefined
        }
      }
      failedAddressesWithErrors = { ...failedAddressesWithErrors, ...ret.failedAddressesWithErrors }
      successfulAddressesWithCount = { ...successfulAddressesWithCount, ...ret.successfulAddressesWithCount }
      // Unknown for one network means unknown overall.
      changedAddresses = (changedAddresses === undefined || ret.changedAddresses === undefined)
        ? undefined
        : [...changedAddresses, ...ret.changedAddresses]
    }
    return {
      failedAddressesWithErrors,
      successfulAddressesWithCount,
      changedAddresses
    }
  }

  // For chronik calls made while answering a web request: bounded by
  // CHRONIK_REQUEST_TIMEOUT_MS, and failing with ChronikUnavailableError (right
  // away, for a while after one) when the network's chronik can't be reached,
  // so requests get a prompt error instead of piling up behind a dead server.
  private async requestChronik<T> (networkSlug: string, label: string, fn: (client: ChronikBlockchainClient) => Promise<T>): Promise<T> {
    const client = this.clients[networkSlug as MainNetworkSlugsType]
    if (client === undefined) {
      throw new Error(RESPONSE_MESSAGES.INVALID_NETWORK_SLUG_400.message)
    }
    const until = this.unavailableUntil[networkSlug]
    if (until !== undefined && Date.now() < until) {
      throw new ChronikUnavailableError(networkSlug)
    }
    try {
      const ret = await withTimeout(fn(client), CHRONIK_REQUEST_TIMEOUT_MS, `${networkSlug} ${label}`)
      this.unavailableUntil[networkSlug] = undefined
      return ret
    } catch (err: any) {
      if (isChronikUnavailableError(err)) {
        console.error(`[CHRONIK — ${networkSlug}]: ${label} failed, chronik unavailable: ${err.message as string}`)
        this.unavailableUntil[networkSlug] = Date.now() + CHRONIK_UNAVAILABLE_BACKOFF_MS
        throw new ChronikUnavailableError(networkSlug)
      }
      throw err
    }
  }

  public async getTransactionDetails (hash: string, networkSlug: string): Promise<TransactionDetails> {
    return await this.requestChronik(networkSlug, `tx ${hash}`, async (c) => await c.getTransactionDetails(hash))
  }

  public async recheckUnconfirmedTransaction (hash: string, networkSlug: string): Promise<UnconfirmedTxRecheckResult> {
    await this.waitForStart()
    const client = this.clients[networkSlug as MainNetworkSlugsType]
    if (client === undefined) {
      throw new Error(`No chronik client for network ${networkSlug}`)
    }
    return await client.recheckUnconfirmedTransaction(hash)
  }

  public async getLastBlockTimestamp (networkSlug: string): Promise<number> {
    return await this.requestChronik(networkSlug, 'last block timestamp', async (c) => await c.getLastBlockTimestamp())
  }

  public async getBalance (address: string): Promise<bigint> {
    const networkSlug = getAddressPrefix(address)
    return await this.requestChronik(networkSlug, `balance ${address}`, async (c) => await c.getBalance(address))
  }

  /**
   * Returns the addresses whose txs changed during the sync, or undefined if
   * that is unknown for any network (callers should then assume all changed).
   */
  public async syncMissedTransactions (progress?: SyncProgressTracker): Promise<string[] | undefined> {
    await this.waitForStart()
    const bch = await this.clients.bitcoincash.syncMissedTransactions(progress)
    const xec = await this.clients.ecash.syncMissedTransactions(progress)
    if (bch === undefined || xec === undefined) return undefined
    return [...bch, ...xec]
  }

  // Callers fire this and forget it, so it never rejects: failures are logged
  // and reported per address.
  public async syncAndSubscribeAddresses (addresses: Address[]): Promise<SyncAndSubscriptionReturn> {
    try {
      await this.subscribeAddresses(addresses)
      const result = await this.syncAddresses(addresses)
      await this.finalizeOnDemandSync(addresses)
      return result
    } catch (err: any) {
      console.error(`[CHRONIK]: Failed to sync and subscribe ${addresses.length} addresses: ${err.message as string}`)
      return {
        failedAddressesWithErrors: Object.fromEntries(addresses.map(a => [a.address, err.message])),
        successfulAddressesWithCount: {},
        changedAddresses: undefined
      }
    }
  }

  // syncAddresses commits through the bulk path, which defers price linking and
  // cache updates to the sync job. On-demand syncs (new paybutton/address, client
  // payment) run outside that job, so link prices, mark payment summaries stale
  // and drop stale caches here — otherwise the synced txs stay unpriced and
  // missing from payments until the next restart, and a summary rebuilt mid-sync
  // stays partial.
  private async finalizeOnDemandSync (addresses: Address[]): Promise<void> {
    if (addresses.length === 0) return
    try {
      await connectTransactionsToPricesForAddresses(addresses.map(a => a.id))
    } catch (err: any) {
      console.error(`[CHRONIK]: Failed to link prices after syncing ${addresses.length} addresses: ${err.message as string}`)
    }
    try {
      await CacheSet.addressesSynced(addresses.map(a => a.address))
    } catch (err: any) {
      console.error(`[CHRONIK]: Failed to invalidate caches after syncing ${addresses.length} addresses: ${err.message as string}`)
    }
    // Now rather than on the jobs process's next pass, so the dashboard of
    // whoever just added these addresses isn't left flagged as incomplete.
    void rebuildPaymentSummaries(addresses.map(a => a.id))
  }

  public async destroy (): Promise<void> {
    await Promise.all(
      Object.values(this.clients).map(async (c) => {
        try {
          c.closeWs()
          c.wsEndpoint.close()
        } catch (err: any) {
          console.error(`Failed to close connections for client: ${err.message as string}`)
        }
      })
    )
  }
}

export interface NodeJsGlobalMultiBlockchainClient extends NodeJS.Global {
  multiBlockchainClient?: MultiBlockchainClient
}
declare const global: NodeJsGlobalMultiBlockchainClient

if (global.multiBlockchainClient === undefined) {
  global.multiBlockchainClient = new MultiBlockchainClient()
}

export const multiBlockchainClient: MultiBlockchainClient = global.multiBlockchainClient
