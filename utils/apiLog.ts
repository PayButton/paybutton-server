import { contextFromRequest } from './requestContext'
import { log } from './logger'

interface ApiLogOptions {
  // Health checks are polled often; successful ones add noise without helping
  // an hourly scan notice outages.
  skipSuccessful?: boolean
}

const SECURITY_STATUSES = new Set([401, 403, 429])

const isSecurityPath = (path: string): boolean =>
  path.startsWith('/api/auth') || path.startsWith('/api/admin') || path.startsWith('/api/users')

export const withApiLog = <T extends (req: any, res: any) => any>(
  handler: T,
  options: ApiLogOptions = {}
): T => {
  const wrapped = async (req: any, res: any): Promise<void> => {
    const started = Date.now()
    const context = contextFromRequest(req)
    try {
      await handler(req, res)
    } catch (err: any) {
      log.error('http.handler_error', err?.message ?? 'API handler threw', {
        ...contextFromRequest(req),
        durationMs: Date.now() - started,
        error: err?.message ?? String(err)
      })
      throw err
    }

    const status = typeof res?.statusCode === 'number' ? res.statusCode : Number(res?.statusCode ?? 200)
    if (options.skipSuccessful === true && status < 400) return

    const after = contextFromRequest(req)
    const fields = {
      ...context,
      ...after,
      status,
      durationMs: Date.now() - started
    }
    const msg = `${after.method} ${after.path} ${String(status)}`
    if (status >= 500) {
      log.error('http.request', msg, fields)
    } else if (status >= 400 || SECURITY_STATUSES.has(status) || isSecurityPath(fields.path)) {
      log.security('http.request', msg, fields, status >= 400 ? 'warn' : 'info')
    } else {
      log.info('http.request', msg, fields)
    }
  }
  return wrapped as T
}
