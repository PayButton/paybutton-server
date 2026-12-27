import axios, { AxiosResponse } from 'axios'
import dns from 'dns'
import http from 'http'
import https from 'https'
import net from 'net'

/* Webhook URLs are chosen by users but requested by our server, so they must
 * never be able to reach the server's own network.
 *
 * The URL is checked when it is saved, for early feedback, and the address is
 * checked again on every connection, since a public hostname can resolve (or
 * later be changed to resolve) to an internal address.
--------------------------------------------------------------------------- */

export class BlockedWebhookDestinationError extends Error {
  constructor () {
    super('Webhook destination is not allowed.')
    this.name = 'BlockedWebhookDestinationError'
  }
}

export class WebhookTimeoutError extends Error {
  constructor (timeout: number) {
    super(`timeout of ${timeout}ms exceeded`)
    this.name = 'WebhookTimeoutError'
  }
}

const NON_PUBLIC_IPV4_SUBNETS: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
]

// Ranges inside 2000::/3 that are not public or that embed an IPv4 address.
const NON_PUBLIC_IPV6_SUBNETS: Array<[string, number]> = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20]
]

// BlockList is missing from the installed @types/node
const { BlockList } = net as any
const nonPublicAddresses = new BlockList()
NON_PUBLIC_IPV4_SUBNETS.forEach(([address, prefix]) => nonPublicAddresses.addSubnet(address, prefix, 'ipv4'))
NON_PUBLIC_IPV6_SUBNETS.forEach(([address, prefix]) => nonPublicAddresses.addSubnet(address, prefix, 'ipv6'))
const globalUnicastIPv6 = new BlockList()
globalUnicastIPv6.addSubnet('2000::', 3, 'ipv6')

export function isPublicAddress (address: string): boolean {
  switch (net.isIP(address)) {
    case 4:
      return nonPublicAddresses.check(address, 'ipv4') === false
    case 6:
      return globalUnicastIPv6.check(address, 'ipv6') === true &&
        nonPublicAddresses.check(address, 'ipv6') === false
    default:
      return false
  }
}

const INTERNAL_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal']

export function isWebhookURLAllowed (url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch (_) {
    return false
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false

  // URL already normalizes alternative IPv4 notations, e.g. http://2130706433
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (net.isIP(hostname) !== 0) return isPublicAddress(hostname)

  // Names without a dot only resolve locally, e.g. to other containers
  return hostname.includes('.') && !INTERNAL_HOSTNAME_SUFFIXES.some(suffix => hostname.endsWith(suffix))
}

type LookupCallback = (err: Error | null, address?: string | dns.LookupAddress[], family?: number) => void

export function publicOnlyLookup (hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err !== null) {
      callback(err)
      return
    }
    if (addresses.length === 0 || !addresses.every(({ address }) => isPublicAddress(address))) {
      callback(new BlockedWebhookDestinationError())
      return
    }
    if (options.all === true) {
      callback(null, addresses)
    } else {
      callback(null, addresses[0].address, addresses[0].family)
    }
  })
}

const agentOptions: any = { lookup: publicOnlyLookup }
const httpAgent = new http.Agent(agentOptions)
const httpsAgent = new https.Agent(agentOptions)

export async function postToWebhook (url: string, data: unknown, timeout: number): Promise<AxiosResponse> {
  // Also covers IP addresses, for which no lookup is made
  if (!isWebhookURLAllowed(url)) throw new BlockedWebhookDestinationError()

  // With redirects disabled, the axios timeout does not cover the DNS lookup
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), timeout)
  try {
    return await axios.post(url, data, {
      signal: controller.signal,
      httpAgent,
      httpsAgent,
      // A redirect or a proxy would bypass the checks above
      maxRedirects: 0,
      proxy: false
    })
  } catch (err) {
    if (controller.signal.aborted) throw new WebhookTimeoutError(timeout)
    throw err
  } finally {
    clearTimeout(deadline)
  }
}
