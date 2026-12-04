import prisma from 'prisma-local/clientInstance'
import { redis } from 'redis/clientInstance'
import config from 'config'
import { multiBlockchainClient } from 'services/chronikService'
import { MainNetworkSlugsType } from 'constants/index'
import { TimeoutError, withTimeout } from 'utils/timeout'

// Each dependency gets at most this long to answer before it is reported as down.
export const HEALTH_CHECK_TIMEOUT_MS = 3000
// Results are reused for this long, so frequent polling (or many pollers) costs
// at most one round of checks per window.
export const HEALTH_CACHE_MS = 10000
// The WS may lag chronik's tip by one block while a block message is in flight.
// Falling further behind means block (and tx) messages stopped arriving.
export const MAX_WS_BLOCKS_BEHIND = 1

const HEALTH_NETWORKS: MainNetworkSlugsType[] = ['ecash', 'bitcoincash']

// Error descriptions are fixed strings: raw errors can carry hostnames,
// credentials in connection strings, or other internals.
export type HealthCheckError = 'timeout' | 'unavailable'

export interface HealthCheck {
  ok: boolean
  latencyMs: number
  error?: HealthCheckError
}

export interface NetworkHealth {
  ok: boolean
  maintenance: boolean
  chronik?: HealthCheck & { tipHeight?: number }
  websocket?: { ok: boolean }
  ingestion?: { ok: boolean, blocksBehind: number | null }
}

export interface HealthReport {
  status: 'ok' | 'down'
  checkedAt: number
  checks: {
    database: HealthCheck
    redis: HealthCheck
    networks: Record<string, NetworkHealth>
  }
}

async function timedCheck<T> (label: string, fn: () => Promise<T>): Promise<{ check: HealthCheck, value?: T }> {
  const start = Date.now()
  try {
    const value = await withTimeout(fn(), HEALTH_CHECK_TIMEOUT_MS, label)
    return { check: { ok: true, latencyMs: Date.now() - start }, value }
  } catch (err: any) {
    console.error(`[HEALTH] ${label} check failed: ${err?.message as string}`)
    return {
      check: {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof TimeoutError ? 'timeout' : 'unavailable'
      }
    }
  }
}

async function checkDatabase (): Promise<HealthCheck> {
  return (await timedCheck('database', async () => await prisma.$queryRaw`SELECT 1`)).check
}

async function checkRedis (): Promise<HealthCheck> {
  return (await timedCheck('redis', async () => await redis.ping())).check
}

async function checkNetwork (networkSlug: MainNetworkSlugsType): Promise<NetworkHealth> {
  if (config.networksUnderMaintenance[networkSlug]) {
    return { ok: true, maintenance: true }
  }
  const { check, value } = await timedCheck(
    `${networkSlug} chronik`,
    async () => await multiBlockchainClient.getChronikHealth(networkSlug, HEALTH_CHECK_TIMEOUT_MS)
  )
  if (value === undefined) {
    return { ok: false, maintenance: false, chronik: check }
  }
  const blocksBehind = value.wsBlockHeight === null ? null : Math.max(0, value.tipHeight - value.wsBlockHeight)
  const ingestionOk = value.wsConnected && blocksBehind !== null && blocksBehind <= MAX_WS_BLOCKS_BEHIND
  return {
    ok: check.ok && value.wsConnected && ingestionOk,
    maintenance: false,
    chronik: { ...check, tipHeight: value.tipHeight },
    websocket: { ok: value.wsConnected },
    ingestion: { ok: ingestionOk, blocksBehind }
  }
}

export async function runHealthChecks (): Promise<HealthReport> {
  const [database, redisCheck, networkResults] = await Promise.all([
    checkDatabase(),
    checkRedis(),
    Promise.all(HEALTH_NETWORKS.map(async (slug) => [slug, await checkNetwork(slug)] as const))
  ])
  const networks = Object.fromEntries(networkResults)
  const ok = database.ok && redisCheck.ok && Object.values(networks).every(n => n.ok)
  return {
    status: ok ? 'ok' : 'down',
    checkedAt: Date.now(),
    checks: {
      database,
      redis: redisCheck,
      networks
    }
  }
}

let cachedReport: HealthReport | undefined
let inFlight: Promise<HealthReport> | undefined

// Returns the last report while it is fresh; otherwise runs the checks once,
// sharing the run between concurrent callers.
export async function getHealthReport (): Promise<HealthReport> {
  if (cachedReport !== undefined && Date.now() - cachedReport.checkedAt < HEALTH_CACHE_MS) {
    return cachedReport
  }
  if (inFlight === undefined) {
    inFlight = (async () => {
      try {
        cachedReport = await runHealthChecks()
        return cachedReport
      } finally {
        inFlight = undefined
      }
    })()
  }
  return await inFlight
}

export function clearHealthCache (): void {
  cachedReport = undefined
}
