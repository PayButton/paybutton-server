import { randomUUID } from 'crypto'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogService = 'next' | 'jobs' | 'ws'

export interface LogFields {
  [key: string]: unknown
}

export interface LogRecord extends LogFields {
  ts: string
  level: LogLevel
  service: LogService
  event: string
  msg: string
  security?: boolean
}

const REDACTED = '[redacted]'
const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|private|credential/i
const MAX_STRING_LENGTH = 512

let serviceOverride: LogService | undefined

export const setLogService = (service: LogService | undefined): void => {
  serviceOverride = service
}

export const getLogService = (): LogService => {
  if (serviceOverride !== undefined) return serviceOverride
  if (process.env.JOBS_ENV === '1') return 'jobs'
  if (process.env.LOG_SERVICE === 'jobs' || process.env.LOG_SERVICE === 'ws' || process.env.LOG_SERVICE === 'next') {
    return process.env.LOG_SERVICE
  }
  return 'next'
}

const truncate = (value: string): string =>
  value.length <= MAX_STRING_LENGTH ? value : `${value.slice(0, MAX_STRING_LENGTH)}...`

const redactValue = (key: string, value: unknown, seen: WeakSet<object>): unknown => {
  if (SENSITIVE_KEY.test(key)) return REDACTED
  if (typeof value === 'string') return truncate(value)
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return '[circular]'
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item, index) => redactValue(String(index), item, seen))
  }
  const out: Record<string, unknown> = {}
  for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
    out[childKey] = redactValue(childKey, childValue, seen)
  }
  return out
}

export const redactFields = (fields: LogFields | undefined): LogFields => {
  if (fields === undefined) return {}
  return redactValue('root', fields, new WeakSet()) as LogFields
}

const write = (level: LogLevel, event: string, msg: string, fields?: LogFields): void => {
  const record: LogRecord = {
    ts: new Date().toISOString(),
    level,
    service: getLogService(),
    event,
    msg,
    ...redactFields(fields)
  }
  const line = JSON.stringify(record)
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

export const log = {
  debug: (event: string, msg: string, fields?: LogFields): void => write('debug', event, msg, fields),
  info: (event: string, msg: string, fields?: LogFields): void => write('info', event, msg, fields),
  warn: (event: string, msg: string, fields?: LogFields): void => write('warn', event, msg, fields),
  error: (event: string, msg: string, fields?: LogFields): void => write('error', event, msg, fields),
  // Security events are warnings by default so hourly scans can filter on
  // `security: true` without treating ordinary traffic as an incident.
  security: (event: string, msg: string, fields?: LogFields, level: LogLevel = 'warn'): void => {
    write(level, event, msg, { ...fields, security: true })
  }
}

export const newRequestId = (): string => randomUUID()
