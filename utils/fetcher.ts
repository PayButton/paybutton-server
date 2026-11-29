import moment from 'moment-timezone'

// Default SWR fetcher: GETs the key as a URL and throws on a non-2xx response.
export const fetcher = async <T = any>(url: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(url, init)
  if (!res.ok) {
    throw new Error(`Request to ${url} failed: ${res.status}`)
  }
  return await res.json()
}

// For endpoints that fall back to the browser's timezone when the user set none.
export const fetcherWithTimezone = async <T = any>(url: string): Promise<T> => {
  return await fetcher<T>(url, { headers: { Timezone: moment.tz.guess() } })
}

// SWR cache keys shared between pages, so one page's data is reused by the next.
export const API_KEYS = {
  user: '/api/user/me',
  paybuttons: '/api/paybuttons',
  wallets: '/api/wallets',
  addresses: '/api/addresses?includePaybuttons=1',
  networks: '/api/networks',
  userNetworks: '/api/networks/user',
  organization: '/api/organization',
  publicKey: '/api/user/publicKey'
}
