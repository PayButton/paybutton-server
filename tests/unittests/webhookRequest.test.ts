import dns from 'dns'
import http from 'http'
import { isRetryablePostError } from 'services/triggerService'
import { AddressInfo } from 'net'
import {
  BlockedWebhookDestinationError,
  isPublicAddress,
  isWebhookURLAllowed,
  postToWebhook,
  publicOnlyLookup
} from 'utils/webhookRequest'

const mockResolvedAddresses = (addresses: dns.LookupAddress[]): jest.SpyInstance =>
  jest.spyOn(dns, 'lookup').mockImplementation(((_hostname: string, _options: any, callback: any) => {
    process.nextTick(() => callback(null, addresses))
  }) as any)

afterEach(() => {
  jest.restoreAllMocks()
})

describe('isPublicAddress', () => {
  it.each(['8.8.8.8', '172.15.0.1', '172.32.0.1', '2606:4700:4700::1111'])('accepts %s', (address) => {
    expect(isPublicAddress(address)).toBe(true)
  })

  it.each([
    '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.18.0.2', '172.31.3.49',
    '192.168.1.1', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8',
    '64:ff9b::a9fe:a9fe', 'fc00::1', 'fd00:ec2::254', 'fe80::1', '2002:7f00:1::', '2001:db8::1', 'not-an-ip'
  ])('rejects %s', (address) => {
    expect(isPublicAddress(address)).toBe(false)
  })
})

describe('isWebhookURLAllowed', () => {
  it.each(['https://example.com/hook', 'http://example.com:8080', 'https://8.8.8.8/hook'])('accepts %s', (url) => {
    expect(isWebhookURLAllowed(url)).toBe(true)
  })

  it.each([
    'ftp://example.com', 'invalid_url', 'http://localhost:3000', 'http://LOCALHOST.', 'http://foo.localhost',
    'http://users-service:3567/', 'http://cache:6379', 'http://host.docker.internal', 'http://127.0.0.1',
    'http://127.1', 'http://2130706433', 'http://0x7f000001', 'http://169.254.169.254/latest/meta-data/',
    'http://[::1]:3567', 'http://[::ffff:127.0.0.1]', 'http://user:pass@10.0.0.1'
  ])('rejects %s', (url) => {
    expect(isWebhookURLAllowed(url)).toBe(false)
  })
})

describe('publicOnlyLookup', () => {
  const lookup = async (options: dns.LookupOptions): Promise<unknown[]> => await new Promise((resolve, reject) => {
    publicOnlyLookup('example.com', options, (err, ...result) => {
      if (err !== null) reject(err)
      else resolve(result)
    })
  })
  const publicAddress = { address: '8.8.8.8', family: 4 }

  it('returns a single address or all of them, as requested', async () => {
    mockResolvedAddresses([publicAddress])
    expect(await lookup({})).toEqual(['8.8.8.8', 4])
    expect(await lookup({ all: true })).toEqual([[publicAddress]])
  })

  it('rejects when any of the addresses is internal', async () => {
    mockResolvedAddresses([publicAddress, { address: '10.0.0.1', family: 4 }])
    await expect(lookup({ all: true })).rejects.toThrow(BlockedWebhookDestinationError)
  })
})

describe('postToWebhook', () => {
  let server: http.Server
  let port: number
  let requests: number

  beforeEach(async () => {
    requests = 0
    server = http.createServer((_req, res) => {
      requests++
      res.end('ok')
    })
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', () => resolve()) })
    port = (server.address() as AddressInfo).port
  })

  afterEach(async () => {
    await new Promise(resolve => server.close(resolve))
  })

  it('does not connect to an internal IP address', async () => {
    await expect(postToWebhook(`http://127.0.0.1:${port}`, {}, 1000)).rejects.toThrow(BlockedWebhookDestinationError)
    expect(requests).toBe(0)
  })

  it('does not connect when a public hostname resolves to an internal address', async () => {
    const lookupSpy = mockResolvedAddresses([{ address: '127.0.0.1', family: 4 }])
    await expect(postToWebhook(`http://example.com:${port}`, {}, 1000)).rejects.toThrow('Webhook destination is not allowed.')
    expect(lookupSpy).toHaveBeenCalled()
    expect(requests).toBe(0)
  })

  it('times out when the DNS lookup hangs', async () => {
    const lookupSpy = jest.spyOn(dns, 'lookup').mockImplementation((() => {}) as any)
    await expect(postToWebhook('http://example.com', {}, 50)).rejects.toThrow('timeout of 50ms exceeded')
    expect(lookupSpy).toHaveBeenCalled()
  })

  // Uses the real axios, which modifies the errors it rejects with
  it('timeouts can be retried, blocked destinations cannot', async () => {
    mockResolvedAddresses([{ address: '127.0.0.1', family: 4 }])
    const blocked = await postToWebhook(`http://example.com:${port}`, {}, 1000).catch(err => err)
    expect(isRetryablePostError(blocked)).toBe(false)

    jest.spyOn(dns, 'lookup').mockImplementation((() => {}) as any)
    const timedOut = await postToWebhook('http://example.com', {}, 50).catch(err => err)
    expect(isRetryablePostError(timedOut)).toBe(true)
  })
})
