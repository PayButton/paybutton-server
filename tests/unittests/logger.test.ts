import { getLogService, log, redactFields, setLogService } from 'utils/logger'
import { contextFromRequest, emailDomain, emailFromFormFields, getClientIp, sanitizePath } from 'utils/requestContext'
import { withApiLog } from 'utils/apiLog'
import { logSignInResult, logSignUpResult } from 'utils/authEvents'
import httpMocks from 'node-mocks-http'

const parseLastLog = (spy: jest.SpyInstance): any => {
  const line = spy.mock.calls[spy.mock.calls.length - 1][0]
  return JSON.parse(line)
}

describe('structured logger', () => {
  const originalJobsEnv = process.env.JOBS_ENV

  beforeEach(() => {
    setLogService('next')
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
    if (originalJobsEnv === undefined) delete process.env.JOBS_ENV
    else process.env.JOBS_ENV = originalJobsEnv
  })

  it('writes one JSON object per line with stable scan fields', () => {
    log.info('process.start', 'Jobs process starting', { pid: 12 })
    const record = parseLastLog(console.log as unknown as jest.SpyInstance)
    expect(record).toEqual(expect.objectContaining({
      level: 'info',
      service: 'next',
      event: 'process.start',
      msg: 'Jobs process starting',
      pid: 12
    }))
    expect(typeof record.ts).toBe('string')
    expect(Number.isNaN(Date.parse(record.ts))).toBe(false)
  })

  it('marks security events so hourly scans can filter them', () => {
    log.security('auth.signin.failed', 'Sign-in failed', { ip: '1.2.3.4' })
    const record = parseLastLog(console.warn as unknown as jest.SpyInstance)
    expect(record.security).toBe(true)
    expect(record.event).toBe('auth.signin.failed')
    expect(record.ip).toBe('1.2.3.4')
  })

  it('redacts secrets and truncates long strings', () => {
    const redacted = redactFields({
      password: 'hunter2',
      nested: { apiKey: 'abc', email: 'a@example.com' },
      note: 'x'.repeat(600)
    })
    expect(redacted.password).toBe('[redacted]')
    expect((redacted.nested as any).apiKey).toBe('[redacted]')
    expect((redacted.nested as any).email).toBe('a@example.com')
    expect((redacted.note as string).endsWith('...')).toBe(true)
    expect((redacted.note as string).length).toBe(515)
  })

  it('uses the jobs service when JOBS_ENV is set', () => {
    setLogService(undefined)
    process.env.JOBS_ENV = '1'
    expect(getLogService()).toBe('jobs')
  })
})

describe('request context', () => {
  it('prefers the first forwarded IP and strips IPv4-mapped IPv6', () => {
    expect(getClientIp({
      headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
      socket: { remoteAddress: '::ffff:127.0.0.1' }
    })).toBe('203.0.113.9')
    expect(getClientIp({
      headers: {},
      socket: { remoteAddress: '::ffff:127.0.0.1' }
    })).toBe('127.0.0.1')
  })

  it('redacts token-like query values', () => {
    expect(sanitizePath('/api/auth/user/password/reset?token=super-secret&foo=1'))
      .toBe('/api/auth/user/password/reset?token=[redacted]&foo=1')
  })

  it('normalises signup emails for later grouping by domain', () => {
    expect(emailFromFormFields([
      { id: 'email', value: '  Alice@Example.COM ' },
      { id: 'password', value: 'secret' }
    ])).toBe('alice@example.com')
    expect(emailDomain('alice@example.com')).toBe('example.com')
  })

  it('reads the session user id after a handler authenticates', () => {
    const req = httpMocks.createRequest({
      method: 'GET',
      url: '/api/payments',
      headers: { 'user-agent': 'curl/8.0', 'x-real-ip': '198.51.100.4' }
    })
    req.session = { userId: 'user-1' }
    expect(contextFromRequest(req)).toEqual(expect.objectContaining({
      method: 'GET',
      path: '/api/payments',
      ip: '198.51.100.4',
      userId: 'user-1',
      userAgent: 'curl/8.0'
    }))
  })
})

describe('withApiLog', () => {
  beforeEach(() => {
    setLogService('next')
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('logs method, path, status, duration and user after the handler finishes', async () => {
    const handler = withApiLog(async (req: any, res: any) => {
      req.session = { userId: 'user-9' }
      res.status(200).json({ ok: true })
    })
    const req = httpMocks.createRequest({ method: 'GET', url: '/api/payments' })
    const res = httpMocks.createResponse()
    await handler(req, res)

    const record = parseLastLog(console.log as unknown as jest.SpyInstance)
    expect(record.event).toBe('http.request')
    expect(record.method).toBe('GET')
    expect(record.path).toBe('/api/payments')
    expect(record.status).toBe(200)
    expect(record.userId).toBe('user-9')
    expect(typeof record.durationMs).toBe('number')
    expect(typeof record.requestId).toBe('string')
  })

  it('marks failed and auth requests as security events', async () => {
    const handler = withApiLog(async (_req: any, res: any) => {
      res.status(403).json({ message: 'unauthorised' })
    })
    const req = httpMocks.createRequest({ method: 'GET', url: '/api/admin/triggers' })
    const res = httpMocks.createResponse()
    await handler(req, res)

    const record = parseLastLog(console.warn as unknown as jest.SpyInstance)
    expect(record.security).toBe(true)
    expect(record.status).toBe(403)
  })

  it('skips successful health checks', async () => {
    const handler = withApiLog(async (_req: any, res: any) => {
      res.status(200).json({ status: 'ok' })
    }, { skipSuccessful: true })
    const req = httpMocks.createRequest({ method: 'GET', url: '/api/health' })
    const res = httpMocks.createResponse()
    await handler(req, res)
    expect(console.log).not.toHaveBeenCalled()
  })
})

describe('auth event logging', () => {
  const stReq = {
    getHeaderValue: (key: string) => {
      if (key === 'x-forwarded-for') return '203.0.113.10'
      if (key === 'user-agent') return 'Mozilla/5.0'
      return undefined
    },
    getMethod: () => 'post',
    getOriginalURL: () => '/api/auth/signup',
    original: { headers: {}, method: 'POST', url: '/api/auth/signup' }
  }

  beforeEach(() => {
    setLogService('next')
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('records successful signups with email domain and client IP', () => {
    logSignUpResult({
      formFields: [
        { id: 'email', value: 'bot@euploading.com' },
        { id: 'password', value: 'should-not-appear' }
      ],
      options: { req: stReq }
    }, { status: 'OK', user: { id: 'new-user' } })

    const record = parseLastLog(console.log as unknown as jest.SpyInstance)
    expect(record.event).toBe('auth.signup.ok')
    expect(record.security).toBe(true)
    expect(record.email).toBe('bot@euploading.com')
    expect(record.emailDomain).toBe('euploading.com')
    expect(record.userId).toBe('new-user')
    expect(record.ip).toBe('203.0.113.10')
    expect(JSON.stringify(record)).not.toContain('should-not-appear')
  })

  it('records failed sign-ins without treating them as successful auth', () => {
    logSignInResult({
      formFields: [{ id: 'email', value: 'user@example.com' }],
      options: { req: { ...stReq, getOriginalURL: () => '/api/auth/signin' } }
    }, { status: 'WRONG_CREDENTIALS_ERROR' })

    const record = parseLastLog(console.warn as unknown as jest.SpyInstance)
    expect(record.event).toBe('auth.signin.failed')
    expect(record.status).toBe('WRONG_CREDENTIALS_ERROR')
    expect(record.email).toBe('user@example.com')
  })
})
