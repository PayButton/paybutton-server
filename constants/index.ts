export const SUPPORTED_ADDRESS_PATTERN = /((q|p)[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{41}|(Q|P)[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{41})/

export interface ResponseMessage {
  statusCode: number
  message: string
}
export const TX_PAGE_SIZE_LIMIT = 2000
export const ADDRESS_TX_PAGE_SIZE_LIMIT = 500
// Above this many addresses, a page of txs in timestamp order is read with one
// query over all of them instead of one index range per address (see
// fetchTxIdPageByTimestamp).
export const TX_PAGE_MERGE_MAX_ADDRESSES = 200
export const RESPONSE_MESSAGES = {
  SUCCESSFULLY_SYNCED_200: { statusCode: 200, message: 'Successfully synced.' },
  STARTED_SYNC_200: { statusCode: 200, message: 'Sync started.' },
  NOT_FOUND_404: { statusCode: 404, message: 'Not found.' },
  INVALID_INPUT_400: { statusCode: 400, message: 'Invalid input.' },
  USER_ID_NOT_PROVIDED_400: { statusCode: 400, message: "'userId' not provided." },
  WALLET_ID_NOT_PROVIDED_400: { statusCode: 400, message: "'walletId' not provided." },
  MULTIPLE_USER_IDS_PROVIDED_400: { statusCode: 400, message: "Multiple 'userId' provided." },
  NAME_NOT_PROVIDED_400: { statusCode: 400, message: "'name' not provided." },
  PAYBUTTON_NAME_ALREADY_EXISTS_400: { statusCode: 400, message: 'Button name already exists.' },
  IFP_ADDRESS_NOT_SUPPORTED_400: { statusCode: 400, message: 'Please choose a different address.' },
  WALLET_NAME_ALREADY_EXISTS_400: { statusCode: 400, message: 'Wallet name already exists.' },
  TRANSACTION_ALREADY_EXISTS_FOR_ADDRESS_400: { statusCode: 400, message: 'Transaction already exists for address.' },
  ADDRESSES_NOT_PROVIDED_400: { statusCode: 400, message: "'addresses' not provided." },
  BUTTON_IDS_NOT_PROVIDED_400: { statusCode: 400, message: 'Paybuttons were not provided.' },
  ADDRESS_IDS_NOT_PROVIDED_400: { statusCode: 400, message: 'Addresses were not provided.' },
  TRANSACTION_ID_NOT_PROVIDED_400: { statusCode: 400, message: "'transactionId' not provided." },
  INVALID_NETWORK_SLUG_400: { statusCode: 400, message: 'Invalid network slug.' },
  INVALID_NETWORK_ID_400: { statusCode: 400, message: 'Invalid network id.' },
  INVALID_NETWORK_TICKER_400: { statusCode: 400, message: 'Invalid network ticker.' },
  INVALID_BUTTON_DATA_400: { statusCode: 400, message: "'buttonData' is not valid JSON." },
  INVALID_DATA_JSON_400: { statusCode: 400, message: 'Data is not valid JSON.' },
  PAYBUTTON_ALREADY_BELONGS_TO_WALLET_400: { statusCode: 400, message: 'One or more buttons already belong to another wallet.' },
  WALLET_CREATION_FAILED_400: { statusCode: 400, message: 'Wallet creation failed.' },
  ADDRESS_ALREADY_BELONGS_TO_WALLET_400: { statusCode: 400, message: 'One or more button addresses already belong to another wallet.' },
  ADDRESS_NOT_PROVIDED_400: { statusCode: 400, message: "'address' not provided." },
  INVALID_ADDRESS_400: { statusCode: 400, message: 'Invalid address.' },
  NO_ADDRESS_FOUND_404: { statusCode: 404, message: 'No address found.' },
  NO_TRANSACTION_FOUND_404: { statusCode: 404, message: 'No transaction found.' },
  NO_BUTTON_FOUND_404: { statusCode: 404, message: 'No button found.' },
  NO_WALLET_FOUND_404: { statusCode: 404, message: 'No wallet found.' },
  NO_WALLET_FOUND_FOR_USER_ADDRESS_404: { statusCode: 404, message: 'No wallet found for user address.' },
  NO_USER_PROFILE_FOUND_ON_WALLET_404: { statusCode: 404, message: 'No user profile found for wallet.' },
  NO_USER_PROFILE_FOUND_ON_PAYBUTTON_404: { statusCode: 404, message: 'No user profile found for paybutton.' },
  MULTIPLE_ADDRESSES_FOUND_400: { statusCode: 400, message: 'Multiple addresses found.' },
  RESOURCE_DOES_NOT_BELONG_TO_USER_400: { statusCode: 400, message: 'Resource does not belong to user.' },
  INVALID_RESOURCE_UPDATE_400: { statusCode: 400, message: 'Invalid attempt of updating resource.' },
  MISSING_PRICE_API_URL_400: { statusCode: 400, message: 'Missing PRICE_API_URL environment variable.' },
  MISSING_PRICE_API_TOKEN_400: { statusCode: 400, message: 'Missing PRICE_API_TOKEN environment variable.' },
  FAILED_TO_FETCH_PRICE_FROM_API_500: (day: string, ticker: string) => { return { statusCode: 500, message: `Failed to fetch ${ticker} price for day ${day}` } },
  MISSING_WS_AUTH_KEY_400: { statusCode: 400, message: 'Missing WS_AUTH_KEY environment variable' },
  MISSING_PRICE_FOR_TRANSACTION_400: { statusCode: 400, message: 'Missing price for transaction.' },
  INVALID_PRICES_AMOUNT_FOR_TX_ON_CSV_CREATION_500: (pricesLenght: number) => {
    return {
      statusCode: 500,
      message: `Got wrong number of prices for transactions group in CSV creation. Expected 1, got ${pricesLenght}.`
    }
  },
  INVALID_PRICE_STATE_400: { statusCode: 400, message: 'Missing expected quote price for transaction.' },
  COULD_NOT_GET_BLOCK_INFO_500: { statusCode: 500, message: "Couldn't get block info." },
  CHRONIK_UNAVAILABLE_503: { statusCode: 503, message: 'Blockchain indexer is unavailable, try again later.' },
  NETWORK_SLUG_NOT_PROVIDED_400: { statusCode: 400, message: "'networkSlug' not provided." },
  QUOTE_SLUG_NOT_PROVIDED_400: { statusCode: 400, message: "'quoteSlug' not provided." },
  NO_CURRENT_PRICES_FOUND_404: { statusCode: 404, message: 'Current prices not found.' },
  NO_PRICES_FOUND_404: (networkId: number, timestamp: number) => { return { statusCode: 404, message: `Prices not found for ${NETWORK_TICKERS_FROM_ID[networkId]} at timestamp ${timestamp}.` } },
  INVALID_QUOTE_SLUG_400: { statusCode: 400, message: 'Invalid quote slug.' },
  INVALID_TICKER_400: { statusCode: 400, message: 'Invalid ticker.' },
  MISSING_BLOCKCHAIN_CLIENT_400: { statusCode: 400, message: 'There is no blockchain client chosen for this network.' },
  MISSING_BLOCKCHAIN_CLIENT_URL_400: (networkSlug: string) => { return { statusCode: 400, message: `Missing client URL for network ${networkSlug}` } },
  NO_BLOCKCHAIN_CLIENT_INSTANTIATED_400: { statusCode: 400, message: 'Blockchain client was not instantiated.' },
  DEFAULT_WALLET_CANNOT_BE_DELETED_400: { statusCode: 400, message: 'A default wallet cannot be deleted.' },
  NO_USER_PROFILE_FOUND_404: { statusCode: 404, message: 'User profile not found.' },
  NO_USER_FOUND_404: { statusCode: 404, message: 'User not found.' },
  CACHED_PAYMENT_NOT_FOUND_404: { statusCode: 404, message: 'Cached payment not found.' },
  NO_CONTEXT_TO_INFER_USER_ADRESS_WALLET_400: { statusCode: 400, message: 'Trying to update the wallet for a user address without contex.' },
  NO_ADDRESS_FOUND_FOR_TRANSACTION_404: { statusCode: 404, message: 'No address found for transaction.' },
  FAILED_TO_UPSERT_TRANSACTION_500: { statusCode: 500, message: 'Failed to upsert transaction.' },
  BROADCAST_EMPTY_TX_400: { statusCode: 400, message: 'Could not broadcast empty transaction list.' },
  UNAUTHORIZED_403: { statusCode: 403, message: 'Unauthorized.' },
  COULD_NOT_BROADCAST_TX_TO_WS_SERVER_500: { statusCode: 500, message: 'Could not broadcast upcoming transaction to WS server.' },
  INVALID_PASSWORD_FORM_400: { statusCode: 400, message: 'Password form is invalid.' },
  INVALID_TIMEZONE_FORM_400: { statusCode: 400, message: 'Timezone form is invalid.' },
  INVALID_CSV_ROW_COLLAPSING_400: { statusCode: 400, message: 'CSV row collapsing value is invalid.' },
  WEAK_NEW_PASSWORD_400: { statusCode: 400, message: 'The new password must contain at least 8 characters, including a letter and a number.' },
  WRONG_PASSWORD_400: { statusCode: 400, message: 'Wrong password.' },
  INVALID_URL_400: { statusCode: 400, message: 'Invalid URL.' },
  INVALID_WEBSITE_URL_400: { statusCode: 400, message: 'Invalid website URL.' },
  POST_URL_AND_DATA_MUST_BE_SET_TOGETHER_400: { statusCode: 400, message: 'URL and post data must both be set.' },
  NEW_ACCOUNT_TRIGGERS_403: { statusCode: 403, message: 'New accounts can add payment triggers 24 hours after signing up, or right away with Pro.' },
  MISSING_EMAIL_FOR_TRIGGER_400: { statusCode: 400, message: 'Missing email for the trigger.' },
  LIMIT_TRIGGERS_PER_BUTTON_400: { statusCode: 400, message: 'This paybutton already has a trigger of this type.' },
  LIMIT_TRIGGERS_PER_BUTTON_ADDRESSES_400: { statusCode: 400, message: 'This paybutton addresses already have a trigger of this type from another paybutton.' },
  TRIGGER_DISABLED_403: { statusCode: 403, message: 'This trigger was disabled by an administrator.' },
  USER_TRIGGERS_DISABLED_403: { statusCode: 403, message: 'Payment triggers were disabled for this account by an administrator.' },
  ADMIN_CANT_CHANGE_OWN_ACCOUNT_400: { statusCode: 400, message: "You can't make this change to your own account." },
  ADMIN_ACCOUNT_PROTECTED_400: { statusCode: 400, message: 'Remove the admin role from this account first.' },
  USER_HAS_NO_SIGN_IN_400: { statusCode: 400, message: 'This account has no sign-in record.' },
  EMAIL_ALREADY_VERIFIED_400: { statusCode: 400, message: 'The email of this account is already verified.' },
  ACCOUNT_SUSPENDED_403: { statusCode: 403, message: 'This account is suspended.' },
  TRIGGERS_CHANGED_409: { statusCode: 409, message: 'The matching triggers changed. Review the list and try again.' },
  TOO_MANY_ACCOUNTS_FOUND_400: { statusCode: 400, message: 'Too many accounts match this search. Use a more specific one.' },
  COULD_NOT_EXECUTE_TRIGGER_500: { statusCode: 500, message: 'Failed to execute trigger for paybutton address.' },
  COULD_NOT_DOWNLOAD_FILE_500: { statusCode: 500, message: 'Failed to download file.' },
  INVALID_DATA_JSON_WITH_VARIABLES_400: (variables: string[]) => { return { statusCode: 400, message: `Data is not valid. Make sure that ${variables.join(', ')} are not inside quotes.` } },
  PAGE_SIZE_LIMIT_EXCEEDED_400: { statusCode: 400, message: `Page size limit should be at most ${TX_PAGE_SIZE_LIMIT}.` },
  ADDRESS_PAGE_SIZE_LIMIT_EXCEEDED_400: { statusCode: 400, message: `Page size limit should be at most ${ADDRESS_TX_PAGE_SIZE_LIMIT}.` },
  PAGE_SIZE_AND_PAGE_SHOULD_BE_NUMBERS_400: { statusCode: 400, message: 'pageSize and page parameters should be valid integers.' },
  INVALID_OUTPUT_SCRIPT_LENGTH_500: (l: number) => { return { statusCode: 500, message: `Invalid outputScript length ${l}` } },
  FAILED_TO_PARSE_TX_OP_RETURN_500: { statusCode: 500, message: 'Failed to parse OP_RETURN data in Tx.' },
  PAYBUTTON_ID_NOT_PROVIDED_400: { statusCode: 400, message: 'Paybutton id not provided' },
  METHOD_NOT_ALLOWED_405: { statusCode: 405, message: 'Method not allowed.' },
  USER_HAS_NO_ORGANIZATION_400: { statusCode: 400, message: 'User does not belong to an organization.' },
  USER_ALREADY_HAS_ORGANIZATION_400: { statusCode: 400, message: 'User already belongs to an organization.' },
  USER_HAS_ALREADY_USED_INVITE_400: { statusCode: 400, message: 'You have already used this invite.' },
  INVALID_INVITE_400: { statusCode: 400, message: 'Invalid invite.' },
  INVITATION_TOKEN_NOT_PROVIDED_400: { statusCode: 400, message: "'token' not provided." },
  ORGANIZATION_NAME_NOT_PROVIDED_400: { statusCode: 400, message: "'organizationName' not provided." },
  MISSING_PARAMS_TO_UPDATE_ORGANIZATION_400: { statusCode: 400, message: 'Missing params to update organization.' },
  INVITE_EXPIRED_400: { statusCode: 400, message: 'Invite expired.' },
  INVALID_EMAIL_400: { statusCode: 400, message: 'Invalid email.' },
  USER_OUT_OF_EMAIL_CREDITS_400: { statusCode: 400, message: 'User out of email credits.' },
  USER_OUT_OF_POST_CREDITS_400: { statusCode: 400, message: 'User out of post credits.' },
  NO_INVOICE_FOUND_404: { statusCode: 404, message: 'No invoice found.' }
}

export const SOCKET_MESSAGES = {
  INCOMING_TXS: 'incoming-txs',
  TXS_BROADCAST: 'txs-broadcast',
  GET_ALTPAYMENT_RATE: 'get-altpayment-rate',
  SEND_ALTPAYMENT_RATE: 'send-altpayment-rate',
  SEND_ALTPAYMENT_COINS_INFO: 'send-altpayment-coins-info',
  CREATE_ALTPAYMENT_QUOTE: 'create-altpayment-quote',
  SHIFT_CREATED: 'shift-created',
  ERROR_WHEN_CREATING_QUOTE: 'quote-creation-error',
  ERROR_WHEN_CREATING_SHIFT: 'shift-creation-error'
}

export type KeyValueT<T> = Record<string, T>

export const NETWORK_SLUGS: KeyValueT<string> = {
  ecash: 'ecash',
  bitcoincash: 'bitcoincash',
  ectest: 'ectest',
  bchtest: 'bchtest',
  bchreg: 'bchreg'
}

export const NETWORK_IDS_FROM_SLUGS: KeyValueT<number> = {
  ecash: 1,
  bitcoincash: 2
}

export const NETWORK_SLUGS_FROM_IDS: Record<number, string> = {
  1: 'ecash',
  2: 'bitcoincash'
}

// Delay to check if latency test has finished, when the app starts.
export const LATENCY_TEST_CHECK_DELAY = 200

// Wait time (in ms) to see if there are new unsynced addresses
export const SYNC_NEW_ADDRESSES_DELAY = 10000

export const XEC_NETWORK_ID = 1
export const BCH_NETWORK_ID = 2

export const USD_QUOTE_ID = 1
export const CAD_QUOTE_ID = 2
export const N_OF_QUOTES = 2 // USD and CAD for now
export type SupportedQuotesType = 'usd' | 'cad'
export const DEFAULT_QUOTE_SLUG = 'usd' as SupportedQuotesType

export const SUPPORTED_QUOTES = [ // avoids hitting the DB every time for data that won't change
  'usd' as SupportedQuotesType,
  'cad' as SupportedQuotesType
]
export const SUPPORTED_QUOTES_FROM_ID: KeyValueT<SupportedQuotesType> = {
  1: 'usd',
  2: 'cad'
}
export const HUMAN_READABLE_DATE_FORMAT = 'YYYY-MM-DD'

export const PRICE_API_DATE_FORMAT = 'YYYY-MM-DD'
export const PRICE_API_TIMEOUT = 40 * 1000 // 40 seconds
export const PRICE_API_MAX_RETRIES = 1
// When backfilling missing price days, up to this many days are fetched one by one;
// more than this uses a single bulk request instead.
export const PRICE_BACKFILL_PER_DAY_FETCH_LIMIT = 5
// When a payment trigger needs the value of a tx whose day has no price (e.g.
// right after midnight, before that day's price is available), the price of the
// nearest day with one is used instead, if it is at most this many days away.
export const TRIGGER_PRICE_FALLBACK_MAX_DAYS = 3

export const SYNC_TXS_JOBS_MAX_RETRIES = 3
export const SYNC_TXS_JOBS_RETRY_DELAY = 2000

export const BCH_TIMESTAMP_THRESHOLD = 1501588800 // 2017 Aug 1, 12PM
export const XEC_TIMESTAMP_THRESHOLD = 1605398400 // 2020 Nov 15, 12AM

export const DEFAULT_WORKER_LOCK_DURATION = 120000
// Wait time (in ms) between sync of current prices
export const CURRENT_PRICE_REPEAT_DELAY = 60000

export const NETWORK_TICKERS: KeyValueT<string> = {
  ecash: 'XEC',
  bitcoincash: 'BCH'
}

export type NetworkTickersType = 'XEC' | 'BCH'
export type MainNetworkSlugsType = 'ecash' | 'bitcoincash'
export type NetworkSlugsType = 'ecash' | 'bitcoincash' | 'ectest' | 'bchtest'

export const NETWORK_TICKERS_FROM_ID: KeyValueT<string> = {
  1: 'XEC',
  2: 'BCH'
}

export const NETWORK_IDS: KeyValueT<number> = { XEC: 1, BCH: 2 }
export const QUOTE_IDS: KeyValueT<number> = { USD: 1, CAD: 2 }

export type BLOCKCHAIN_CLIENT_OPTIONS = 'chronik'

export const UPSERT_TRANSACTION_PRICES_ON_DB_TIMEOUT = 15000
export const DEFAULT_TX_PAGE_SIZE = 100

// Width of the buckets address payments are pre-aggregated in (see
// paymentSummaryService). 15 minutes because every timezone's UTC offset is a
// multiple of it, so buckets never straddle a day boundary of any timezone.
export const PAYMENT_SUMMARY_BUCKET_SECONDS = 15 * 60
// Txs of an address summarized per DB transaction when rebuilding its summary.
export const PAYMENT_SUMMARY_REBUILD_WINDOW_TXS = 50000
// Summary rows written per INSERT.
export const PAYMENT_SUMMARY_INSERT_BATCH_SIZE = 5000
// Addresses marked stale per statement.
export const PAYMENT_SUMMARY_INVALIDATION_BATCH_SIZE = 1000
// A batch of txs touching more buckets of one address than this marks the
// address stale (to be rebuilt whole) instead of refreshing each bucket.
export const PAYMENT_SUMMARY_MAX_BUCKETS_PER_REFRESH = 20
// Stale addresses fetched per query by the periodic rebuild.
export const PAYMENT_SUMMARY_STALE_PAGE_SIZE = 500
export const PAYMENT_SUMMARY_WRITE_TIMEOUT = 5 * 60 * 1000
// How long a summary write waits for a DB connection from the pool.
export const PAYMENT_SUMMARY_WRITE_MAX_WAIT = 15 * 1000
// Summary rebuilds running at once in a process. Each holds a DB connection
// while it runs, and after a deploy every dashboard load may ask for some.
export const PAYMENT_SUMMARY_REBUILD_CONCURRENCY = 2
// Tries per summary write that hits a deadlock or lock wait timeout.
export const PAYMENT_SUMMARY_WRITE_MAX_TRIES = 3
// After an address's summary rebuild fails, further requests for it in the same
// process are skipped for this long instead of retrying on every dashboard poll.
export const PAYMENT_SUMMARY_REBUILD_FAILURE_BACKOFF_MS = 10 * 60 * 1000
// How often the jobs process rebuilds stale payment summaries.
export const PAYMENT_SUMMARY_REBUILD_REPEAT_DELAY = 5 * 60 * 1000
// A summary not rebuilt for this long becomes due for a rebuild even though
// nothing marked it stale. Everything that keeps a summary current can fail to
// (a lost stale mark, a race between two writers), and this is what eventually
// corrects it. It is when the rebuild is due, not a deadline for it.
export const PAYMENT_SUMMARY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// Summaries that reach that age together (all of them, a week after the first
// run) are rebuilt over this long rather than in one go.
export const PAYMENT_SUMMARY_AGED_REBUILD_SPREAD_MS = 24 * 60 * 60 * 1000
// How long one of those is left alone after its rebuild fails, so that the ones
// that keep failing don't take the place of the others in every pass.
export const PAYMENT_SUMMARY_AGED_REBUILD_RETRY_MS = 24 * 60 * 60 * 1000
// A cached dashboard is dropped when one of its user's addresses gets a tx. The
// TTL covers what doesn't: the day rolling over, today's prices changing and
// stale summaries being rebuilt.
export const DASHBOARD_CACHE_TTL_SECONDS = 60

export const PRIMARY_XEC_COLOR = '#0074C2'
export const SECONDARY_XEC_COLOR = '#FFFFFF'
export const TERTIARY_XEC_COLOR = '#231f20'
export const PRIMARY_BCH_COLOR = '#4bc846'
export const SECONDARY_BCH_COLOR = '#FFFFFF'
export const TERTIARY_BCH_COLOR = '#231f20'

export const BLOCKED_ADDRESSES: string[] = []

export const NO_LAYOUT_ROUTES = [
  '/',
  '/signin',
  '/signup',
  '/reset-password',
  '/auth/reset-password',
  '/verify'
]

export const COOKIE_NAMES = {
  DASHBOARD_FILTER: 'dashboardFilter'
}

export const DEFAULT_EMPTY_TABLE_MESSAGE = 'No rows to show.'

export const CHRONIK_MESSAGE_CACHE_DELAY = 3000

export const TRIGGER_POST_VARIABLES = [
  '<address>',
  '<amount>',
  '<buttonName>',
  '<currency>',
  '<opReturn>',
  '<signature>',
  '<timestamp>',
  '<txId>',
  '<inputAddresses>',
  '<outputAddresses>',
  '<value>'
]

export const PAYBUTTON_TRANSACTIONS_FILE_HEADERS = {
  date: 'Date',
  amount: 'Amount',
  value: 'Value',
  rate: 'Rate',
  transactionId: 'Transaction Id',
  address: 'Address',
  notes: 'Notes'
}

export const DEFAULT_PAYBUTTON_CSV_FILE_DELIMITER = ','
export const MAX_RECORDS_PER_FILE = 10000
export const DEFAULT_CSV_COLLAPSE_THRESHOLD = 1
export const DEFAULT_MULTI_VALUES_LINE_LABEL = 'Multiple'

export const DECIMALS: Record<string, number> = {
  BCH: 8,
  XEC: 2,
  FIAT: 2
}

export const EMAIL_REGEX: RegExp = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/

export const XEC_TX_EXPLORER_URL = 'https://explorer.e.cash/tx/'
export const BCH_TX_EXPLORER_URL = 'https://blockchair.com/bitcoin-cash/transaction/'

export const MAX_MEMPOOL_TXS_TO_PROCESS_AT_A_TIME = 2
export const MAX_CONFIRMED_TXS_TO_PROCESS_AT_A_TIME = 20
export const CHRONIK_INITIALIZATION_DELAY = 2000
// Longest a mempool tx handler waits at startup for its addresses' `syncing` flag
// to clear. The flag can be left set by a sync that died, so never wait forever.
export const CHRONIK_SYNCING_WAIT_TIMEOUT_MS = 120000
export const MEMPOOL_PROCESS_DELAY = 100
export const CONFIRMED_TX_PROCESS_DELAY = 100

export const CHRONIK_WS_MAX_DELAY_MS = 60000
export const CHRONIK_WS_BASE_DELAY_MS = 5000

// Number of tries before failing a chronik HTTP call (min 1)
export const CHRONIK_HTTP_MAX_TRIES = 3
// Initial delay between retries in milliseconds. This is multiplied by 2 for each retry.
export const CHRONIK_HTTP_BASE_DELAY_MS = 1000
// Longest a single chronik HTTP attempt may take. chronik-client sets no timeout
// of its own, so an unresponsive (rather than refusing) server would hang forever.
export const CHRONIK_HTTP_ATTEMPT_TIMEOUT_MS = 30000
// Total time budget for chronik calls made while answering a web request
// (balance, tx details, network status), retries included.
export const CHRONIK_REQUEST_TIMEOUT_MS = 10000
// After a web request finds a network's chronik unavailable, further web requests
// for that network fail right away for this long instead of each waiting out the timeout.
export const CHRONIK_UNAVAILABLE_BACKOFF_MS = 30000

/* WIP RENAME ALL THOSE */
// When fetching some address transactions, number of transactions to fetch at a time.
// On chronik, the max allowed is 200
export const CHRONIK_FETCH_N_TXS_PER_PAGE = 200

export const INITIAL_ADDRESS_SYNC_FETCH_CONCURRENTLY = 16
export const TX_EMIT_BATCH_SIZE = 200 // for our generator, not chronik
export const DB_COMMIT_BATCH_SIZE = 200 // tamanho dos lotes para commit no DB
// Before fetching full pages for an address, the sync fetches this many of its
// newest txs to see whether the full fetch would change anything.
export const SYNC_PROBE_N_TXS = 10
// Block timestamps are not strictly increasing, so the probe only counts as
// reaching past the last sync once it is this many seconds older than it.
// A block can only be timestamped this far before an earlier one if a miner's
// clock is about as far off, so this is far more than ever seen in practice.
export const SYNC_PROBE_TIMESTAMP_MARGIN_SECONDS = 24 * 60 * 60
// Addresses whose startup sync takes longer than this are logged with timings.
export const SLOW_ADDRESS_SYNC_LOG_THRESHOLD = 30_000
// How many of the slowest addresses to list at the end of a startup sync.
export const SLOWEST_ADDRESSES_TO_LOG = 10
export const TX_BATCH_POLLING_DELAY = 500 // delay (ms) between polling for new batches of txs to commit to the DB

// Makes throwaway accounts less useful for sending unwanted requests and emails
export const NEW_ACCOUNT_TRIGGER_DELAY_MS = 24 * 60 * 60 * 1000

export const TRIGGER_POST_CONCURRENCY = 100
export const TRIGGER_EMAIL_CONCURRENCY = 100

export const TRIGGER_LOG_BATCH_SIZE = 200

// Email and post trigger credits are a daily allowance, refilled to the user's
// daily limit on the first use of each UTC day. An unlimited ("Inf") limit is
// stored as this value, the largest the credits columns can hold.
export const MAX_TRIGGER_CREDITS = 2_147_483_647

// Payment trigger POST requests that fail for a reason that may be temporary
// (network error, timeout, 408, 425, 429 or 5xx) are retried this long after the
// first attempt, one retry per entry. Retries don't use credits.
export const TRIGGER_POST_RETRY_SCHEDULE_MS = [
  5 * 1000,
  10 * 1000,
  30 * 1000,
  60 * 1000,
  5 * 60 * 1000,
  10 * 60 * 1000,
  30 * 60 * 1000,
  60 * 60 * 1000
]
export const TRIGGER_POST_MAX_ATTEMPTS = TRIGGER_POST_RETRY_SCHEDULE_MS.length + 1
export const TRIGGER_POST_RETRY_QUEUE_NAME = 'triggerPostRetries'
export const TRIGGER_POST_RETRY_CONCURRENCY = 20

export const PRICES_CONNECTION_BATCH_SIZE = 1_000
// interactive $transaction timeout in ms (for batched delete + createMany of prices)
export const PRICES_CONNECTION_TIMEOUT = 30_000
// Txs whose price links are replaced per DB transaction (2 links per tx). Small
// chunks keep each transaction well under PRICES_CONNECTION_TIMEOUT and mean a
// failure only loses that chunk, not the whole run.
export const PRICES_CONNECTION_TX_CHUNK_SIZE = 500
// Unpriced txs loaded into memory per page by connectAllTransactionsToPrices.
export const UNPRICED_TXS_PAGE_SIZE = 5_000
// How often the jobs process retries linking prices for txs that still have none.
export const PRICE_LINKING_REPEAT_DELAY = 60 * 60 * 1000
// Wait before retrying a sync insert whose DB transaction timed out.
export const SYNC_INSERT_RETRY_DELAY = 2_000

export const CLIENT_PAYMENT_EXPIRATION_TIME = (7) * (24 * 60 * 60 * 1000) // (number of days) * (24 * 60 * 60 * 1000)

// Enough for eCash IFP when created
export const MAX_TXS_PER_ADDRESS = 250000

// Will look for this many days before to check if there are gaps in prices
export const N_DAYS_LOOK_FOR_PRICE_GAPS = 30

// Interval for verifying unconfirmed transactions (30 minutes)
export const UNCONFIRMED_TX_CHECK_INTERVAL = 30 * 60 * 1000
// Unconfirmed txs seen more recently than this are left to the chronik
// websocket handlers, which normally confirm them with the next block.
export const UNCONFIRMED_TX_CHECK_MIN_AGE_SECONDS = 30 * 60
// At most this many unconfirmed txs (oldest first) are looked up on chronik per
// run, one at a time, so a large backlog is worked through over several runs
// instead of firing thousands of requests at once.
export const UNCONFIRMED_TX_CHECK_MAX_PER_RUN = 500
// Txs still in the mempool after this long are logged as a warning: they should
// have been either confirmed or dropped by then.
export const UNCONFIRMED_TX_STALE_WARNING_AGE_SECONDS = 24 * 60 * 60
