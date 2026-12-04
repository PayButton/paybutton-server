import prisma from '../../prisma-local/clientInstance'
import { redis } from '../../redis/clientInstance'
import config from '../../config'
import { multiBlockchainClient } from '../../services/chronikService'
import { clearHealthCache, getHealthReport, runHealthChecks, HEALTH_CACHE_MS, HEALTH_CHECK_TIMEOUT_MS } from '../../services/healthService'
import healthHandler from '../../pages/api/health/index'

jest.mock('../../prisma-local/clientInstance', () => ({
  __esModule: true,
  default: { $queryRaw: jest.fn() }
}))

jest.mock('../../redis/clientInstance', () => ({
  redis: { ping: jest.fn() }
}))

jest.mock('../../config', () => ({
  __esModule: true,
  default: { networksUnderMaintenance: {} }
}))

jest.mock('../../services/chronikService', () => ({
  multiBlockchainClient: { getChronikHealth: jest.fn() }
}))

const queryRaw = prisma.$queryRaw as unknown as jest.Mock
const ping = redis.ping as unknown as jest.Mock
const getChronikHealth = multiBlockchainClient.getChronikHealth as unknown as jest.Mock
const networksUnderMaintenance = config.networksUnderMaintenance

const healthyChronik = { tipHeight: 100, wsConnected: true, wsBlockHeight: 100 }

const mockRes = (): any => {
  const res: any = {}
  res.status = jest.fn().mockReturnValue(res)
  res.json = jest.fn().mockReturnValue(res)
  res.setHeader = jest.fn()
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.useRealTimers()
  clearHealthCache()
  for (const k of Object.keys(networksUnderMaintenance)) networksUnderMaintenance[k] = false
  queryRaw.mockResolvedValue([{ 1: 1 }])
  ping.mockResolvedValue('PONG')
  getChronikHealth.mockResolvedValue(healthyChronik)
  jest.spyOn(console, 'error').mockImplementation(() => {})
})

describe('runHealthChecks', () => {
  it('is ok when every dependency answers and the WS is up to date', async () => {
    const report = await runHealthChecks()
    expect(report.status).toBe('ok')
    expect(report.checks.database.ok).toBe(true)
    expect(report.checks.redis.ok).toBe(true)
    expect(Object.keys(report.checks.networks).sort()).toEqual(['bitcoincash', 'ecash'])
    expect(report.checks.networks.ecash).toMatchObject({
      ok: true,
      maintenance: false,
      chronik: { ok: true, tipHeight: 100 },
      websocket: { ok: true },
      ingestion: { ok: true, blocksBehind: 0 }
    })
    expect(getChronikHealth).toHaveBeenCalledWith('ecash', HEALTH_CHECK_TIMEOUT_MS)
  })

  it('tolerates the WS being one block behind the tip', async () => {
    getChronikHealth.mockResolvedValue({ tipHeight: 101, wsConnected: true, wsBlockHeight: 100 })
    const report = await runHealthChecks()
    expect(report.status).toBe('ok')
    expect(report.checks.networks.ecash.ingestion).toEqual({ ok: true, blocksBehind: 1 })
  })

  it('is down when the database fails, without leaking the error', async () => {
    queryRaw.mockRejectedValue(new Error('Can\'t reach database server at `db:3306` with password hunter2'))
    const report = await runHealthChecks()
    expect(report.status).toBe('down')
    expect(report.checks.database).toMatchObject({ ok: false, error: 'unavailable' })
    expect(JSON.stringify(report)).not.toContain('hunter2')
    expect(JSON.stringify(report)).not.toContain('3306')
  })

  it('is down when redis does not answer in time', async () => {
    jest.useFakeTimers()
    ping.mockReturnValue(new Promise(() => {}))
    const p = runHealthChecks()
    await jest.advanceTimersByTimeAsync(HEALTH_CHECK_TIMEOUT_MS)
    const report = await p
    expect(report.status).toBe('down')
    expect(report.checks.redis).toMatchObject({ ok: false, error: 'timeout' })
  })

  it('is down when chronik is unreachable for a network', async () => {
    getChronikHealth.mockImplementation(async (slug: string) => {
      if (slug === 'bitcoincash') throw new Error('Error connecting to known Chronik instances')
      return healthyChronik
    })
    const report = await runHealthChecks()
    expect(report.status).toBe('down')
    expect(report.checks.networks.ecash.ok).toBe(true)
    expect(report.checks.networks.bitcoincash).toMatchObject({ ok: false, chronik: { ok: false, error: 'unavailable' } })
  })

  it('is down when the chronik WS is disconnected', async () => {
    getChronikHealth.mockResolvedValue({ tipHeight: 100, wsConnected: false, wsBlockHeight: null })
    const report = await runHealthChecks()
    expect(report.status).toBe('down')
    expect(report.checks.networks.ecash).toMatchObject({ ok: false, websocket: { ok: false }, ingestion: { ok: false, blocksBehind: null } })
  })

  it('is down when the WS stopped delivering blocks (connected but stale)', async () => {
    getChronikHealth.mockResolvedValue({ tipHeight: 105, wsConnected: true, wsBlockHeight: 100 })
    const report = await runHealthChecks()
    expect(report.status).toBe('down')
    expect(report.checks.networks.ecash).toMatchObject({ ok: false, websocket: { ok: true }, ingestion: { ok: false, blocksBehind: 5 } })
  })

  it('skips networks under maintenance and counts them as ok', async () => {
    networksUnderMaintenance.bitcoincash = true
    getChronikHealth.mockRejectedValue(new Error('down'))
    const report = await runHealthChecks()
    expect(report.checks.networks.bitcoincash).toEqual({ ok: true, maintenance: true })
    expect(getChronikHealth).not.toHaveBeenCalledWith('bitcoincash', expect.anything())
  })
})

describe('getHealthReport', () => {
  it('reuses a fresh report and re-checks once it is stale', async () => {
    jest.useFakeTimers()
    await getHealthReport()
    await getHealthReport()
    expect(queryRaw).toHaveBeenCalledTimes(1)

    jest.advanceTimersByTime(HEALTH_CACHE_MS)
    await getHealthReport()
    expect(queryRaw).toHaveBeenCalledTimes(2)
  })

  it('shares one run between concurrent callers', async () => {
    await Promise.all([getHealthReport(), getHealthReport(), getHealthReport()])
    expect(queryRaw).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/health', () => {
  it('answers 200 with the report when healthy', async () => {
    const res = mockRes()
    await healthHandler({ method: 'GET' } as any, res)
    expect(res.status).toHaveBeenCalledWith(200)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'ok' }))
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
  })

  it('answers 503 with the report when a check fails', async () => {
    queryRaw.mockRejectedValue(new Error('db down'))
    const res = mockRes()
    await healthHandler({ method: 'GET' } as any, res)
    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'down' }))
  })

  it('accepts HEAD', async () => {
    const res = mockRes()
    await healthHandler({ method: 'HEAD' } as any, res)
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it('rejects other methods', async () => {
    const res = mockRes()
    await healthHandler({ method: 'POST' } as any, res)
    expect(res.status).toHaveBeenCalledWith(405)
  })
})
