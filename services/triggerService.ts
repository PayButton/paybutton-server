import { PaybuttonTrigger, Prisma } from '@prisma/client'
import { RESPONSE_MESSAGES, NETWORK_TICKERS_FROM_ID, SUPPORTED_QUOTES_FROM_ID, TRIGGER_LOG_BATCH_SIZE, TRIGGER_POST_CONCURRENCY, TRIGGER_EMAIL_CONCURRENCY, N_OF_QUOTES, TRIGGER_PRICE_FALLBACK_MAX_DAYS, TRIGGER_POST_MAX_ATTEMPTS, TRIGGER_POST_RETRY_SCHEDULE_MS } from 'constants/index'
import prisma from 'prisma-local/clientInstance'
import { EMPTY_OP_RETURN, OpReturnData, parseTriggerPostData } from 'utils/validators'
import { BroadcastTxData, SimplifiedTransaction } from 'ws-service/types'
import { fetchPaybuttonById, fetchPaybuttonWithTriggers } from './paybuttonService'
import config from 'config'
import { MAIL_FROM, MAIL_HTML_REPLACER, MAIL_SUBJECT, getMailerTransporter } from 'constants/mail'
import { getTransactionValue } from './transactionService'
import { AllPrices, QuoteValues, fetchNearestPricesForNetworkAndTimestamp, fetchPricesForNetworkAndTimestamp, flattenTimestamp } from './priceService'
import { runAsyncInBatches, sortByAmountDesc } from 'utils/index'
import { BlockedWebhookDestinationError, WebhookTimeoutError, postToWebhook } from 'utils/webhookRequest'
import { UserTriggerCredits, canUserCreateTriggers, fetchUserProfileFromId, getTriggerCreditsDayStart, getUserTriggersLimit, refreshUsersTriggerCredits } from './userService'
import { TriggerPostRetryJobData, enqueueTriggerPostRetry } from 'jobs/triggerPostRetryQueue'
import { randomBytes } from 'crypto'

// Include Paybutton.owner user inline so we don't refetch per trigger
const triggerWithPaybuttonAndUserInclude = {
  paybutton: {
    include: {
      user: true,
      addresses: {
        select: {
          address: {
            select: {
              address: true
            }
          }
        }
      }
    }
  }
}

const triggerWithPaybuttonAndUser = Prisma.validator<Prisma.PaybuttonTriggerDefaultArgs>()({
  include: triggerWithPaybuttonAndUserInclude
})

type TriggerWithPaybuttonAndUser = Prisma.PaybuttonTriggerGetPayload<typeof triggerWithPaybuttonAndUser>

export interface DeletePaybuttonTriggerInput {
  userId: string
  triggerId: string
}

export interface UpdatePaybuttonTriggerInput {
  userId: string
  emails?: string
  isEmailTrigger: boolean
  postURL?: string
  postData?: string
  triggerId: string
}

export interface CreatePaybuttonTriggerInput {
  userId: string
  isEmailTrigger: boolean
  emails?: string
  postURL?: string
  postData?: string
}

export async function fetchTriggersForPaybutton (paybuttonId: string, userId: string): Promise<PaybuttonTrigger[]> {
  const paybutton = await fetchPaybuttonWithTriggers(paybuttonId)
  if (paybutton.providerUserId !== userId) {
    throw new Error(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400.message)
  }
  return paybutton.triggers.filter(t => t.deletedAt === null)
}

export interface FetchTriggerLogsInput {
  paybuttonId: string
  page: number
  pageSize: number
  orderBy: string
  orderDesc: boolean
  actionType: TriggerLogActionType
}

export const fetchTriggerLogsForPaybutton = async ({
  paybuttonId,
  page,
  pageSize,
  orderBy,
  orderDesc,
  actionType
}: FetchTriggerLogsInput): Promise<{ data: any[], totalCount: number }> => {
  const [data, totalCount] = await Promise.all([
    prisma.triggerLog.findMany({
      where: {
        trigger: {
          paybuttonId
        },
        actionType
      },
      orderBy: { [orderBy]: orderDesc ? 'desc' : 'asc' },
      skip: page * pageSize,
      take: pageSize
    }),
    prisma.triggerLog.count({
      where: {
        trigger: {
          paybuttonId
        },
        actionType
      }
    })
  ])

  return { data, totalCount }
}

// Deleting a disabled trigger is not allowed either: the owner could then
// create the same one again.
function assertTriggerNotDisabled (triggers: PaybuttonTrigger[], triggerId: string): void {
  if (triggers.find(t => t.id === triggerId)?.disabledAt != null) {
    throw new Error(RESPONSE_MESSAGES.TRIGGER_DISABLED_403.message)
  }
}

async function validateTriggerForPaybutton (paybuttonId: string, values: CreatePaybuttonTriggerInput | UpdatePaybuttonTriggerInput): Promise<void> {
  const postURL = values.postURL ?? ''
  const postData = values.postData ?? ''
  const isEmailTrigger = values.isEmailTrigger
  const emails = values.emails ?? ''
  const userId = values.userId
  const paybutton = await fetchPaybuttonWithTriggers(paybuttonId)

  if (paybutton.providerUserId !== userId) {
    throw new Error(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400.message)
  }

  // Update
  const isUpdate = 'triggerId' in values
  if (isUpdate) {
    if (!paybutton.triggers.map(t => t.id).includes(values.triggerId)) {
      throw new Error(RESPONSE_MESSAGES.INVALID_RESOURCE_UPDATE_400.message)
    }
    assertTriggerNotDisabled(paybutton.triggers, values.triggerId)
  }
  const owner = await prisma.userProfile.findUnique({ where: { id: userId }, select: { triggersDisabledAt: true } })
  if (owner?.triggersDisabledAt != null) {
    throw new Error(RESPONSE_MESSAGES.USER_TRIGGERS_DISABLED_403.message)
  }

  const paybuttonEmailTriggers = paybutton.triggers.filter(t => t.isEmailTrigger && t.deletedAt === null)
  const paybuttonPosterTriggers = paybutton.triggers.filter(t => !t.isEmailTrigger && t.deletedAt === null)

  if (
    !isUpdate &&
    (
      (isEmailTrigger && paybuttonEmailTriggers.length > 0) ||
      (!isEmailTrigger && paybuttonPosterTriggers.length > 0)
    )
  ) {
    throw new Error(RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_BUTTON_400.message)
  }
  const addressTriggers = (await fetchTriggersForPaybuttonAddresses(paybutton.id))
  const addressEmailTriggers = addressTriggers.filter(t => t.isEmailTrigger && t.deletedAt === null)
  const addressPosterTriggers = addressTriggers.filter(t => !t.isEmailTrigger && t.deletedAt === null)

  if (
    !isUpdate &&
    (
      (isEmailTrigger && addressEmailTriggers.length > 0) ||
      (!isEmailTrigger && addressPosterTriggers.length > 0)
    )
  ) {
    throw new Error(RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_BUTTON_ADDRESSES_400.message)
  }

  if (isEmailTrigger) {
    if (emails === '') {
      throw new Error(RESPONSE_MESSAGES.MISSING_EMAIL_FOR_TRIGGER_400.message)
    }
  } else if (postURL === '' || postData === '') {
    throw new Error(RESPONSE_MESSAGES.POST_URL_AND_DATA_MUST_BE_SET_TOGETHER_400.message)
  }

  if (!isUpdate && !canUserCreateTriggers(await fetchUserProfileFromId(userId))) {
    throw new Error(RESPONSE_MESSAGES.NEW_ACCOUNT_TRIGGERS_403.message)
  }
}

export async function createTrigger (paybuttonId: string, values: CreatePaybuttonTriggerInput): Promise<PaybuttonTrigger> {
  const postURL = values.postURL ?? ''
  const postData = values.postData ?? ''
  const emails = values.emails ?? ''
  const isEmailTrigger = values.isEmailTrigger

  await validateTriggerForPaybutton(paybuttonId, values)
  return await prisma.$transaction(async (tx) => {
    // Locks the user, so that simultaneous requests can't exceed the limits
    await tx.$queryRaw`SELECT id FROM UserProfile WHERE id = ${values.userId} FOR UPDATE`
    // validateTriggerForPaybutton checked this before the lock, when a
    // simultaneous request may not have created its trigger yet
    const sameTypeTrigger = await tx.paybuttonTrigger.findFirst({
      where: {
        deletedAt: null,
        isEmailTrigger,
        paybutton: {
          providerUserId: values.userId,
          addresses: { some: { address: { paybuttons: { some: { paybuttonId } } } } }
        }
      },
      select: { paybuttonId: true }
    })
    if (sameTypeTrigger !== null) {
      throw new Error(sameTypeTrigger.paybuttonId === paybuttonId
        ? RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_BUTTON_400.message
        : RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_BUTTON_ADDRESSES_400.message)
    }
    const user = await tx.userProfile.findUniqueOrThrow({ where: { id: values.userId }, select: { proUntil: true } })
    const limit = getUserTriggersLimit(user)
    if (Number.isFinite(limit)) {
      const count = await tx.paybuttonTrigger.count({
        where: { deletedAt: null, paybutton: { providerUserId: values.userId } }
      })
      if (count >= limit) throw new Error(RESPONSE_MESSAGES.LIMIT_TRIGGERS_PER_ACCOUNT_400.message)
    }
    return await tx.paybuttonTrigger.create({
      data: {
        paybuttonId,
        emails,
        postURL,
        postData,
        isEmailTrigger
      }
    })
  })
}

export async function deleteTrigger (paybuttonId: string, values: DeletePaybuttonTriggerInput): Promise<PaybuttonTrigger> {
  const paybutton = await fetchPaybuttonWithTriggers(paybuttonId)
  if (paybutton.providerUserId !== values.userId) {
    throw new Error(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400.message)
  }
  if (!paybutton.triggers.map(t => t.id).includes(values.triggerId)) {
    throw new Error(RESPONSE_MESSAGES.INVALID_RESOURCE_UPDATE_400.message)
  }
  assertTriggerNotDisabled(paybutton.triggers, values.triggerId)
  return await prisma.paybuttonTrigger.update({
    where: {
      id: values.triggerId
    },
    data: {
      deletedAt: new Date()
    }
  })
}

function isEmptyUpdateParams (values: UpdatePaybuttonTriggerInput): boolean {
  return (
    (values.postURL === '' || values.postURL === undefined) &&
    (values.postData === '' || values.postData === undefined) &&
    (values.emails === '' || values.emails === undefined)
  )
}

export async function updateTrigger (paybuttonId: string, values: UpdatePaybuttonTriggerInput): Promise<PaybuttonTrigger> {
  if (isEmptyUpdateParams(values)) {
    return await deleteTrigger(paybuttonId, { userId: values.userId, triggerId: values.triggerId })
  }
  await validateTriggerForPaybutton(paybuttonId, values)
  return await prisma.paybuttonTrigger.update({
    data: {
      postURL: values.postURL ?? '',
      postData: values.postData ?? '',
      emails: values.emails ?? ''
    },
    where: {
      id: values.triggerId
    }
  })
}

export async function fetchTriggersForPaybuttonAddresses (paybuttonId: string): Promise<PaybuttonTrigger[]> {
  const paybutton = await fetchPaybuttonById(paybuttonId)
  const addressStringList = paybutton.addresses.map((conn) => conn.address.address)
  const userId = paybutton.providerUserId
  return await prisma.paybuttonTrigger.findMany({
    where: {
      paybutton: {
        addresses: {
          some: {
            address: {
              address: {
                in: addressStringList
              }
            }
          }
        },
        providerUserId: userId
      },
      deletedAt: null
    }
  })
}

export type TriggerLogActionType = 'SendEmail' | 'PostData'

export interface PostDataTriggerLogError {
  errorName: string
  errorMessage: string
  errorStack: string
  triggerPostData: string
  triggerPostURL: string
}

export interface PostDataTriggerLog {
  postedData: string
  postedURL: string
  responseData: string
}

export interface EmailTriggerLogError {
  errorName: string
  errorMessage: string
  errorStack: string
  triggerEmail: string
}

export interface EmailTriggerLog {
  email: string
  responseData: string
}

export async function executeAddressTriggers (
  broadcastTxData: BroadcastTxData,
  networkId: number
): Promise<void> {
  if (process.env.DONT_EXECUTE_TRIGGERS === 'true') {
    console.log(`DONT_EXECUTE_TRIGGERS in env, skipping execution for broadcast ${broadcastTxData.address}`)
    return
  }
  await executeTriggersBatch([broadcastTxData], networkId)
}

export interface PostDataParameters {
  amount: Prisma.Decimal
  currency: string
  timestamp: number
  txId: string
  buttonName: string
  address: string
  opReturn: OpReturnData
  inputAddresses?: Array<{address: string, amount: Prisma.Decimal}>
  outputAddresses?: Array<{address: string, amount: Prisma.Decimal}>
  value: string
}

async function fetchTriggersGroupedByAddress (addresses: string[]): Promise<Map<string, TriggerWithPaybuttonAndUser[]>> {
  if (addresses.length === 0) return new Map()

  const triggers = await prisma.paybuttonTrigger.findMany({
    where: {
      paybutton: {
        addresses: {
          some: {
            address: {
              address: {
                in: addresses
              }
            }
          }
        },
        user: {
          triggersDisabledAt: null
        }
      },
      deletedAt: null,
      disabledAt: null
    },
    include: triggerWithPaybuttonAndUserInclude
  })

  const triggersByAddress = new Map<string, TriggerWithPaybuttonAndUser[]>()
  for (const t of triggers as TriggerWithPaybuttonAndUser[]) {
    for (const conn of t.paybutton.addresses) {
      const addr = conn.address.address
      const arr = triggersByAddress.get(addr) ?? []
      arr.push(t)
      triggersByAddress.set(addr, arr)
    }
  }
  return triggersByAddress
}

const VALUE_POST_VARIABLE = '<value>'

// That day's prices, or, if they are missing (e.g. a tx right after midnight,
// before the new day's price is available), those of the nearest day with
// prices. The fallback is only used to fill <value>; the tx itself is linked to
// its own day's prices later on, when they are available.
async function fetchDayPricesForTrigger (networkId: number, day: number): Promise<AllPrices> {
  try {
    return await fetchPricesForNetworkAndTimestamp(networkId, day, prisma, true)
  } catch (err: any) {
    const prices = await fetchNearestPricesForNetworkAndTimestamp(networkId, day, TRIGGER_PRICE_FALLBACK_MAX_DAYS, prisma)
      .catch((fallbackErr: any) => {
        console.error(
          `[TRIGGER]: no prices for network ${networkId} on ${new Date(day * 1000).toISOString().slice(0, 10)} ` +
          `nor within ${TRIGGER_PRICE_FALLBACK_MAX_DAYS} days of it: ${fallbackErr?.message as string}`
        )
        throw err
      })
    console.warn(
      `[TRIGGER]: no prices for network ${networkId} on ${new Date(day * 1000).toISOString().slice(0, 10)} ` +
      `(${err?.message as string}), using those of ${new Date(prices.usd.timestamp * 1000).toISOString().slice(0, 10)} instead`
    )
    return prices
  }
}

// Txs persisted by the bulk sync path have no prices linked yet (that happens
// after the sync finishes), and txs from a day without prices have none at all,
// so fall back to looking up that day's prices (or the nearest ones).
async function resolveTransactionValues (
  tx: SimplifiedTransaction,
  networkId: number,
  pricesByDay: Map<number, Promise<AllPrices>>
): Promise<QuoteValues> {
  if (tx.prices?.length === N_OF_QUOTES) {
    return getTransactionValue(tx)
  }
  const day = flattenTimestamp(tx.timestamp)
  let dayPrices = pricesByDay.get(day)
  if (dayPrices === undefined) {
    dayPrices = fetchDayPricesForTrigger(networkId, day)
    pricesByDay.set(day, dayPrices)
  }
  const { usd, cad } = await dayPrices
  return {
    usd: usd.value.times(tx.amount),
    cad: cad.value.times(tx.amount)
  }
}

function buildPostParams (
  trigger: TriggerWithPaybuttonAndUser,
  tx: SimplifiedTransaction,
  currency: string,
  valueStr: string,
  address: string
): PostDataParameters {
  return {
    amount: tx.amount,
    currency,
    txId: tx.hash,
    buttonName: trigger.paybutton.name,
    address,
    timestamp: tx.timestamp,
    opReturn: (tx.paymentId !== '' || tx.message !== '')
      ? { paymentId: tx.paymentId, message: tx.message, rawMessage: tx.rawMessage }
      : EMPTY_OP_RETURN,
    // Largest contributor first. Inputs stored before they were sorted on
    // insert come back from the DB in input order, so sort them here too.
    inputAddresses: sortByAmountDesc(tx.inputAddresses ?? []),
    outputAddresses: tx.outputAddresses,
    value: valueStr
  }
}

// Whether a failed POST may succeed if retried later: no response (network
// error, timeout), or a response saying to try again later. Other 4xx responses
// mean the request itself is wrong, so retrying it is pointless.
export function isRetryablePostError (err: any): boolean {
  // Checked first: axios marks errors thrown by the DNS lookup as its own
  if (err instanceof BlockedWebhookDestinationError) return false
  if (err instanceof WebhookTimeoutError) return true
  if (err?.isAxiosError !== true) return false
  const status: number | undefined = err.response?.status
  if (status === undefined) return true
  return status === 408 || status === 425 || status === 429 || status >= 500
}

function postErrorLogData (err: any, postedData: unknown, postURL: string): PostDataTriggerLogError {
  return { errorName: err.name, errorMessage: err.message, errorStack: err.stack, triggerPostData: postedData as string, triggerPostURL: postURL }
}

// Enqueues the given retries, unless they're past the last attempt. Failing to
// enqueue a retry is logged, never thrown.
export async function scheduleTriggerPostRetries (retries: TriggerPostRetryJobData[]): Promise<void> {
  for (const retry of retries) {
    if (retry.attempt > TRIGGER_POST_MAX_ATTEMPTS) {
      console.warn(`[TRIGGER RETRY]: giving up on trigger ${retry.triggerId} after ${retry.attempt - 1} attempts`)
      continue
    }
    const runAt = retry.firstAttemptAt + TRIGGER_POST_RETRY_SCHEDULE_MS[retry.attempt - 2]
    try {
      await enqueueTriggerPostRetry(retry, Math.max(0, runAt - Date.now()))
    } catch (err: any) {
      console.error(`[TRIGGER RETRY]: could not schedule attempt ${retry.attempt} of trigger ${retry.triggerId}: ${err?.message as string}`)
    }
  }
}

/**
 * Makes one retry of a failed payment trigger POST request, posting exactly what
 * the first attempt posted, logs it with its attempt number and, if it failed
 * for a reason that may be temporary, schedules the next one.
 * Retries don't use credits. A retry of a trigger that was deleted, disabled or
 * whose URL or data changed since the first attempt is dropped.
 */
export async function retryTriggerPost (retry: TriggerPostRetryJobData): Promise<void> {
  const trigger = await prisma.paybuttonTrigger.findUnique({
    where: { id: retry.triggerId },
    include: { paybutton: { select: { user: { select: { triggersDisabledAt: true } } } } }
  })
  if (
    trigger === null ||
    trigger.deletedAt !== null ||
    trigger.disabledAt != null ||
    trigger.paybutton.user.triggersDisabledAt != null ||
    trigger.postURL !== retry.postURL ||
    trigger.postData !== retry.postData
  ) {
    console.log(`[TRIGGER RETRY]: trigger ${retry.triggerId} was deleted, disabled or changed, dropping attempt ${retry.attempt}`)
    return
  }

  let data: PostDataTriggerLog | PostDataTriggerLogError
  let isError = false
  let retryable = false
  try {
    const resp = await postToWebhook(retry.postURL, retry.postedData, config.triggerPOSTTimeout)
    data = { postedData: retry.postedData as string, postedURL: retry.postURL, responseData: resp.data }
  } catch (err: any) {
    isError = true
    retryable = isRetryablePostError(err)
    data = postErrorLogData(err, retry.postedData, retry.postURL)
  }
  // Scheduled before logging, so failing to log doesn't cancel the remaining retries
  if (retryable) {
    await scheduleTriggerPostRetries([{ ...retry, attempt: retry.attempt + 1 }])
  }
  await prisma.triggerLog.create({
    data: { triggerId: retry.triggerId, isError, actionType: 'PostData', data: JSON.stringify(data), attempt: retry.attempt }
  })
}

function makePostTask (
  trigger: TriggerWithPaybuttonAndUser,
  tx: SimplifiedTransaction,
  currency: string,
  valueStr: string,
  logs: Prisma.TriggerLogCreateManyInput[],
  address: string,
  retries: TriggerPostRetryJobData[]
): () => Promise<boolean> {
  return async () => {
    const actionType: TriggerLogActionType = 'PostData'
    let accepted = false
    let isError = false
    let data!: PostDataTriggerLog | PostDataTriggerLogError
    let parsed: any = null
    const firstAttemptAt = Date.now()
    try {
      const params = buildPostParams(trigger, tx, currency, valueStr, address)
      parsed = parseTriggerPostData({ userId: trigger.paybutton.user.id, postData: trigger.postData, postDataParameters: params })
      const resp = await postToWebhook(trigger.postURL, parsed, config.triggerPOSTTimeout)
      // HTTP 2xx counts as accepted
      accepted = resp.status >= 200 && resp.status < 300
      data = { postedData: parsed, postedURL: trigger.postURL, responseData: resp.data }
    } catch (err: any) {
      isError = true
      data = postErrorLogData(err, parsed ?? trigger.postData, trigger.postURL)
      if (parsed !== null && isRetryablePostError(err)) {
        retries.push({
          retryId: randomBytes(16).toString('hex'),
          triggerId: trigger.id,
          postURL: trigger.postURL,
          postData: trigger.postData,
          postedData: parsed,
          attempt: 2,
          firstAttemptAt
        })
      }
    } finally {
      logs.push({ triggerId: trigger.id, isError, actionType, data: JSON.stringify(data) })
    }
    return accepted
  }
}

function makeEmailTask (
  trigger: TriggerWithPaybuttonAndUser,
  tx: SimplifiedTransaction,
  currency: string,
  logs: Prisma.TriggerLogCreateManyInput[]
): () => Promise<boolean> {
  return async () => {
    const actionType: TriggerLogActionType = 'SendEmail'
    let accepted = false
    let isError = false
    let data!: EmailTriggerLog | EmailTriggerLogError
    try {
      const mailOptions = {
        from: MAIL_FROM,
        to: trigger.emails,
        subject: MAIL_SUBJECT,
        html: MAIL_HTML_REPLACER({
          amount: tx.amount,
          currency,
          txId: tx.hash,
          buttonName: trigger.paybutton.name,
          address: tx.address ?? '',
          timestamp: tx.timestamp,
          opReturn: (tx.paymentId !== '' || tx.message !== '')
            ? { paymentId: tx.paymentId, message: tx.message, rawMessage: tx.rawMessage }
            : EMPTY_OP_RETURN
        })
      }
      const resp = await getMailerTransporter().sendMail(mailOptions)
      data = { email: trigger.emails, responseData: resp.response }
      accepted = Array.isArray(resp.accepted) && resp.accepted.includes(trigger.emails)
    } catch (err: any) {
      isError = true
      data = { errorName: err.name, errorMessage: err.message, errorStack: err.stack, triggerEmail: trigger.emails }
    } finally {
      logs.push({ triggerId: trigger.id, isError, actionType, data: JSON.stringify(data) })
    }
    return accepted
  }
}

async function persistLogsAndDecrements (
  logs: Prisma.TriggerLogCreateManyInput[],
  acceptedEmailPerUser: Record<string, number>,
  acceptedPostsPerUser: Record<string, number>
): Promise<void> {
  if (logs.length > 0) {
    for (let i = 0; i < logs.length; i += TRIGGER_LOG_BATCH_SIZE) {
      const slice = logs.slice(i, i + TRIGGER_LOG_BATCH_SIZE)
      await prisma.triggerLog.createMany({ data: slice })
    }
  }

  // 2) try credits in a separate transaction
  const userIds = Array.from(new Set([
    ...Object.keys(acceptedEmailPerUser),
    ...Object.keys(acceptedPostsPerUser)
  ]))
  if (userIds.length === 0) return

  try {
    await prisma.$transaction(async (tx) => {
      const balances = await tx.userProfile.findMany({
        where: { id: { in: userIds } },
        select: { id: true, emailCredits: true, postCredits: true }
      })
      const byId = new Map(balances.map(u => [u.id, u]))

      const updates: Array<Promise<unknown>> = []
      for (const id of userIds) {
        const row = byId.get(id)
        if (row == null) continue
        const requestedEmailCredits = acceptedEmailPerUser[id] ?? 0
        const requestedPostCredits = acceptedPostsPerUser[id] ?? 0

        // Clamp to [0, availableCredits]
        const emailCreditsToDecrement = Math.min(
          Math.max(requestedEmailCredits, 0),
          row.emailCredits ?? 0
        )

        const postCreditsToDecrement = Math.min(
          Math.max(requestedPostCredits, 0),
          row.postCredits ?? 0
        )
        if (emailCreditsToDecrement > 0 || postCreditsToDecrement > 0) {
          updates.push(tx.userProfile.update({
            where: { id },
            data: {
              ...(emailCreditsToDecrement > 0 ? { emailCredits: { decrement: emailCreditsToDecrement } } : {}),
              ...(postCreditsToDecrement > 0 ? { postCredits: { decrement: postCreditsToDecrement } } : {})
            }
          }))
        }
      }
      if (updates.length > 0) await Promise.all(updates)
    })
  } catch (e: any) {
    console.error(`[TRIGGER]: credit decrement tx failed: ${e?.message as string ?? e as string}`)
    // logs already written;
  }
}

interface TriggerTask {
  run: () => Promise<boolean> // resolves true if accepted
  trigger: TriggerWithPaybuttonAndUser
  actionType: 'PostData' | 'SendEmail'
}

async function runTasksUpToCredits (
  tasks: TriggerTask[],
  credits: number
): Promise<{ accepted: number, attempted: number }> {
  if (credits <= 0 || tasks.length === 0) return { accepted: 0, attempted: 0 }

  let accepted = 0
  let attempted = 0
  let idx = 0

  // Run until we've *attempted* up to credits (not only successful ones)
  while (attempted < credits && idx < tasks.length) {
    const remainingAllowed = credits - attempted
    const batch = tasks.slice(idx, idx + remainingAllowed)
    idx += batch.length
    attempted += batch.length

    const results = await Promise.all(batch.map(async t => await t.run()))
    for (const ok of results) if (ok) accepted += 1
  }

  return { accepted, attempted }
}

// Start of the credit period a batch is working with: the last refill it
// observed for the user, or the start of the day if there was none today.
function getCreditPeriodStart (resetAt: Date | null | undefined, dayStart: Date): Date {
  return resetAt != null && resetAt > dayStart ? resetAt : dayStart
}

function buildOutOfCreditsLog (
  triggerId: string,
  triggerType: 'PostData' | 'SendEmail'
): Prisma.TriggerLogCreateManyInput {
  const msg =
    triggerType === 'PostData'
      ? RESPONSE_MESSAGES.USER_OUT_OF_POST_CREDITS_400.message
      : RESPONSE_MESSAGES.USER_OUT_OF_EMAIL_CREDITS_400.message

  return {
    triggerId,
    isError: true,
    actionType: triggerType,
    data: JSON.stringify({
      errorName: triggerType === 'PostData' ? 'USER_OUT_OF_POST_CREDITS' : 'USER_OUT_OF_EMAIL_CREDITS',
      errorMessage: msg,
      errorStack: ''
    })
  }
}

interface OutOfCreditsLog {
  log: Prisma.TriggerLogCreateManyInput
  periodStart: Date
}

/**
 * Write at most one out-of-credits log per trigger per credit period.
 * The conditional update claims the period: it locks the trigger row, so of
 * several concurrent batches only one matches, and it never moves the marker
 * back to an older period. The log is created in the same transaction, so the
 * claim is released if the log can't be written.
 * Returns how many logs were written.
 */
async function persistOutOfCreditsLogs (outOfCreditsLogs: Map<string, OutOfCreditsLog>): Promise<number> {
  let written = 0
  for (const [triggerId, { log, periodStart }] of outOfCreditsLogs) {
    try {
      const claimed = await prisma.$transaction(async (tx) => {
        const { count } = await tx.paybuttonTrigger.updateMany({
          where: {
            id: triggerId,
            OR: [
              { outOfCreditsLoggedAt: null },
              { outOfCreditsLoggedAt: { lt: periodStart } }
            ]
          },
          data: { outOfCreditsLoggedAt: periodStart }
        })
        if (count === 0) return false
        await tx.triggerLog.createMany({ data: [log] })
        return true
      })
      if (claimed) written += 1
    } catch (e: any) {
      console.error(`[TRIGGER]: failed to log out-of-credits for trigger ${triggerId}: ${e?.message as string ?? e as string}`)
    }
  }
  return written
}

export async function executeTriggersBatch (broadcasts: BroadcastTxData[], networkId: number): Promise<void> {
  if (process.env.DONT_EXECUTE_TRIGGERS === 'true') {
    console.log(`DONT_EXECUTE_TRIGGERS in env, skipping batch execution of ${broadcasts.length} triggers`)
    return
  }

  const txItems = broadcasts.flatMap(b => (b.txs ?? []).map(tx => ({ address: b.address, tx })))
  if (txItems.length === 0) return

  const currency = NETWORK_TICKERS_FROM_ID[networkId]
  const uniqueAddresses = [...new Set(txItems.map(i => i.address))]
  const triggersByAddress = await fetchTriggersGroupedByAddress(uniqueAddresses)

  // Per-user queues and credits
  const postTaskQueueByUser: Record<string, TriggerTask[]> = {}
  const emailTaskQueueByUser: Record<string, TriggerTask[]> = {}
  const userPostCredits: Record<string, number> = {}
  const userEmailCredits: Record<string, number> = {}

  const logs: Prisma.TriggerLogCreateManyInput[] = []
  const postRetries: TriggerPostRetryJobData[] = []

  // Credits are a daily allowance: refill them if this is the first use of the
  // day, and read the current balances (not the ones loaded with the triggers).
  const batchNow = new Date()
  const dayStart = getTriggerCreditsDayStart(batchNow)
  const triggerUserIds = [...new Set(
    [...triggersByAddress.values()].flat().map(t => t.paybutton.user.id)
  )]
  const currentCredits = new Map<string, UserTriggerCredits>()
  try {
    for (const c of await refreshUsersTriggerCredits(triggerUserIds, batchNow)) currentCredits.set(c.id, c)
  } catch (err: any) {
    console.error(`[TRIGGER ${currency}]: could not refresh trigger credits, using the loaded ones: ${err?.message as string}`)
  }

  const outOfCreditsLogs = new Map<string, OutOfCreditsLog>()
  const addOutOfCreditsLog = (trigger: TriggerWithPaybuttonAndUser, actionType: TriggerTask['actionType']): void => {
    if (outOfCreditsLogs.has(trigger.id)) return
    const user = trigger.paybutton.user
    const periodStart = getCreditPeriodStart(
      currentCredits.get(user.id)?.triggerCreditsResetAt ?? user.triggerCreditsResetAt,
      dayStart
    )
    // Skips the write in the common case; persistOutOfCreditsLogs rechecks it.
    if (trigger.outOfCreditsLoggedAt != null && trigger.outOfCreditsLoggedAt >= periodStart) return
    outOfCreditsLogs.set(trigger.id, { log: buildOutOfCreditsLog(trigger.id, actionType), periodStart })
  }

  // Build queues
  console.log(`[TRIGGER ${currency}]: preparing triggers for ${txItems.length} txs belonging to ${uniqueAddresses.length} addresses`)

  const pricesByDay = new Map<number, Promise<AllPrices>>()
  for (const { address, tx } of txItems) {
    const triggers = triggersByAddress.get(address) ?? []
    if (triggers.length === 0) continue

    // Only post triggers that use <value> and still have credits need prices;
    // a missing price must not block email triggers or post triggers that don't
    // send the value.
    let values: QuoteValues | undefined
    let valuesError: any
    const needsPrice = triggers.some(t => {
      if (t.isEmailTrigger || !t.postData.includes(VALUE_POST_VARIABLE)) return false
      const credits = currentCredits.get(t.paybutton.user.id)?.postCredits ?? t.paybutton.user.postCredits
      return credits > 0
    })
    if (needsPrice) {
      try {
        values = await resolveTransactionValues(tx, networkId, pricesByDay)
      } catch (err: any) {
        valuesError = err
        console.error(`[TRIGGER ${currency}]: could not get value of tx ${tx.hash}: ${err?.message as string}`)
      }
    }

    for (const trigger of triggers) {
      const user = trigger.paybutton.user
      if (trigger.isEmailTrigger) {
        const credits = currentCredits.get(user.id)?.emailCredits ?? user.emailCredits
        if (credits <= 0) {
          addOutOfCreditsLog(trigger, 'SendEmail')
          continue
        }
        userEmailCredits[user.id] ??= credits
        ;(emailTaskQueueByUser[user.id] ??= []).push({
          run: makeEmailTask(trigger, tx, currency, logs),
          trigger,
          actionType: 'SendEmail'
        })
      } else {
        const credits = currentCredits.get(user.id)?.postCredits ?? user.postCredits
        if (credits <= 0) {
          addOutOfCreditsLog(trigger, 'PostData')
          continue
        }
        let valueStr = ''
        if (trigger.postData.includes(VALUE_POST_VARIABLE)) {
          if (values === undefined) {
            logs.push({
              triggerId: trigger.id,
              isError: true,
              actionType: 'PostData',
              data: JSON.stringify({
                errorName: valuesError?.name ?? 'Error',
                errorMessage: `Could not get the value of tx ${tx.hash}: ${valuesError?.message as string}`,
                errorStack: valuesError?.stack ?? '',
                triggerPostData: trigger.postData,
                triggerPostURL: trigger.postURL
              })
            })
            continue
          }
          valueStr = values[SUPPORTED_QUOTES_FROM_ID[user.preferredCurrencyId]].toString()
        }
        userPostCredits[user.id] ??= credits
        ;(postTaskQueueByUser[user.id] ??= []).push({
          run: makePostTask(trigger, tx, currency, valueStr, logs, address, postRetries),
          trigger,
          actionType: 'PostData'
        })
      }
    }
  }

  const postTasksCount = Object.values(postTaskQueueByUser).map(tasks => tasks.length).reduce((a, b) => a + b, 0)
  const mailTasksCount = Object.values(emailTaskQueueByUser).map(tasks => tasks.length).reduce((a, b) => a + b, 0)
  console.log(
    `[TRIGGER ${currency}]: scheduling ${postTasksCount} post trigger and ${mailTasksCount} email trigger runners` +
    `for ${new Set([
      ...Object.keys(postTaskQueueByUser),
      ...Object.keys(emailTaskQueueByUser)
    ]).size} users`
  )
  const postUserRunners = Object.entries(postTaskQueueByUser).map(([userId, queue]) => async () => {
    const limit = userPostCredits[userId] ?? 0
    const { accepted, attempted } = await runTasksUpToCredits(queue, limit)
    return { userId, accepted, attempted, total: queue.length, limit }
  })

  const emailUserRunners = Object.entries(emailTaskQueueByUser).map(([userId, queue]) => async () => {
    const limit = userEmailCredits[userId] ?? 0
    const { accepted, attempted } = await runTasksUpToCredits(queue, limit)
    return { userId, accepted, attempted, total: queue.length, limit }
  })

  const postResults: Array<{ userId: string, accepted: number, attempted: number, total: number, limit: number }> = []
  const emailResults: Array<{ userId: string, accepted: number, attempted: number, total: number, limit: number }> = []

  if (postUserRunners.length > 0) {
    console.log(`[TRIGGER ${currency}]: executing ${postUserRunners.length} post tasks...`)
    await runAsyncInBatches(
      `${currency} POST TRIGGERS`,
      postUserRunners.map(run => async () => { postResults.push(await run()) }),
      TRIGGER_POST_CONCURRENCY
    )
  }
  if (emailUserRunners.length > 0) {
    console.log(`[TRIGGER ${currency}]: executing ${emailUserRunners.length} email tasks...`)
    await runAsyncInBatches(
      `${currency} EMAIL TRIGGERS`,
      emailUserRunners.map(run => async () => { emailResults.push(await run()) }),
      TRIGGER_EMAIL_CONCURRENCY
    )
  }

  for (const result of postResults) {
    const spent = result.attempted
    if (spent < result.total && spent >= result.limit) {
      if (result.accepted > result.limit) {
        console.warn(`[TRIGGER ${currency}]: accepted (${result.accepted}) exceeded limit (${result.limit}) for user ${result.userId}`)
      }
      const queue = postTaskQueueByUser[result.userId]!
      for (const task of queue.slice(result.attempted)) addOutOfCreditsLog(task.trigger, 'PostData')
    }
  }
  for (const result of emailResults) {
    const spent = result.attempted
    if (spent < result.total && spent >= result.limit) {
      if (result.accepted > result.limit) {
        console.warn(`[TRIGGER ${currency}]: accepted (${result.accepted}) exceeded limit (${result.limit}) for user ${result.userId}`)
      }
      const queue = emailTaskQueueByUser[result.userId]!
      for (const task of queue.slice(result.attempted)) addOutOfCreditsLog(task.trigger, 'SendEmail')
    }
  }

  // charge every attempted trigger, accepted or not
  const postsAttemptedByUser = Object.fromEntries(postResults.map(r => [r.userId, r.attempted]))
  const emailsAttemptedByUser = Object.fromEntries(emailResults.map(r => [r.userId, r.attempted]))

  await persistLogsAndDecrements(logs, emailsAttemptedByUser, postsAttemptedByUser)
  const outOfCreditsLogsWritten = await persistOutOfCreditsLogs(outOfCreditsLogs)

  if (postRetries.length > 0) {
    console.log(`[TRIGGER ${currency}]: scheduling retries for ${postRetries.length} failed post triggers`)
    await scheduleTriggerPostRetries(postRetries)
  }

  const totalPostsAttempted = Object.values(postsAttemptedByUser).reduce((a, b) => a + b, 0)
  const totalEmailsAttempted = Object.values(emailsAttemptedByUser).reduce((a, b) => a + b, 0)
  const chargedUsers = new Set([...Object.keys(postsAttemptedByUser), ...Object.keys(emailsAttemptedByUser)]).size

  console.log(
    `[TRIGGER ${currency}]: finished batch — wrote ${logs.length + outOfCreditsLogsWritten} logs, ` +
    `charged ${chargedUsers} users after executing ${totalPostsAttempted} post triggers ` +
    `and ${totalEmailsAttempted} email triggers`
  )
}
