import { newRequestId } from './logger'

const MAX_USER_AGENT_LENGTH = 256
const SENSITIVE_QUERY_KEY = /pass(word)?|secret|token|authorization|api[-_]?key|key/i

export interface RequestContext {
  requestId: string
  method: string
  path: string
  ip: string
  userAgent: string
  userId?: string
}

interface HeaderMap {
  [key: string]: string | string[] | undefined
}

const headerValue = (headers: HeaderMap | undefined, name: string): string | undefined => {
  if (headers === undefined) return undefined
  const raw = headers[name] ?? headers[name.toLowerCase()]
  if (Array.isArray(raw)) return raw[0]
  return raw
}

const firstForwardedIp = (forwarded: string | undefined): string | undefined => {
  if (forwarded === undefined || forwarded.trim() === '') return undefined
  return forwarded.split(',')[0].trim()
}

const normalizeIp = (ip: string | undefined): string => {
  if (ip === undefined || ip === '') return ''
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip
}

export const getClientIp = (req: {
  headers?: HeaderMap
  socket?: { remoteAddress?: string }
  connection?: { remoteAddress?: string }
}): string => {
  const headers = req.headers
  return normalizeIp(
    firstForwardedIp(headerValue(headers, 'x-forwarded-for')) ??
    headerValue(headers, 'x-real-ip') ??
    req.socket?.remoteAddress ??
    req.connection?.remoteAddress
  )
}

export const sanitizePath = (url: string | undefined): string => {
  if (url === undefined || url === '') return ''
  const [path, query] = url.split('?')
  if (query === undefined || query === '') return path
  const params = new URLSearchParams(query)
  const kept: string[] = []
  params.forEach((value, key) => {
    kept.push(`${key}=${SENSITIVE_QUERY_KEY.test(key) ? '[redacted]' : value}`)
  })
  return kept.length === 0 ? path : `${path}?${kept.join('&')}`
}

export const getUserAgent = (headers: HeaderMap | undefined): string => {
  const ua = headerValue(headers, 'user-agent') ?? ''
  return ua.length <= MAX_USER_AGENT_LENGTH ? ua : ua.slice(0, MAX_USER_AGENT_LENGTH)
}

const sessionUserId = (req: any): string | undefined => {
  const session = req?.session
  if (session === undefined || session === null) return undefined
  if (typeof session.userId === 'string' && session.userId !== '') return session.userId
  if (typeof session.getUserId === 'function') {
    try {
      const userId = session.getUserId()
      if (typeof userId === 'string' && userId !== '') return userId
    } catch {
      return undefined
    }
  }
  return undefined
}

export const getOrCreateRequestId = (req: any): string => {
  if (typeof req?.requestId === 'string' && req.requestId !== '') return req.requestId
  const incoming = headerValue(req?.headers, 'x-request-id')
  const requestId = incoming !== undefined && incoming !== '' ? incoming.slice(0, 128) : newRequestId()
  if (req !== undefined && req !== null) req.requestId = requestId
  return requestId
}

export const contextFromRequest = (req: any): RequestContext => {
  const context: RequestContext = {
    requestId: getOrCreateRequestId(req),
    method: typeof req?.method === 'string' ? req.method : '',
    path: sanitizePath(req?.url ?? req?.originalUrl),
    ip: getClientIp(req ?? {}),
    userAgent: getUserAgent(req?.headers)
  }
  const userId = sessionUserId(req)
  if (userId !== undefined) context.userId = userId
  return context
}

export const contextFromSuperTokensReq = (stReq: {
  getHeaderValue: (key: string) => string | undefined
  getMethod: () => string
  getOriginalURL: () => string
  original?: any
}): RequestContext => {
  const original = stReq.original ?? {}
  const headers: HeaderMap = {
    ...(original.headers ?? {}),
    'x-forwarded-for': stReq.getHeaderValue('x-forwarded-for') ?? original.headers?.['x-forwarded-for'],
    'x-real-ip': stReq.getHeaderValue('x-real-ip') ?? original.headers?.['x-real-ip'],
    'user-agent': stReq.getHeaderValue('user-agent') ?? original.headers?.['user-agent'],
    'x-request-id': stReq.getHeaderValue('x-request-id') ?? original.headers?.['x-request-id']
  }
  return contextFromRequest({
    ...original,
    headers,
    method: stReq.getMethod()?.toUpperCase() ?? original.method,
    url: stReq.getOriginalURL() ?? original.url,
    requestId: original.requestId
  })
}

export const emailFromFormFields = (
  formFields: Array<{ id: string, value: unknown }> | undefined
): string | undefined => {
  const field = formFields?.find(item => item.id === 'email')
  if (field === undefined || typeof field.value !== 'string') return undefined
  const email = field.value.trim().toLowerCase()
  return email === '' ? undefined : email
}

export const emailDomain = (email: string | undefined): string | undefined => {
  if (email === undefined) return undefined
  const at = email.lastIndexOf('@')
  if (at === -1 || at === email.length - 1) return undefined
  return email.slice(at + 1)
}
