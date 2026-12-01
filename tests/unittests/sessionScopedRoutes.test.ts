import { EventEmitter } from 'events'
import * as httpMocks from 'node-mocks-http'
import supertokens from 'supertokens-node'
import { backendConfig } from 'config/backendConfig'
import paybuttonsEndpoint from 'pages/api/paybuttons/index'
import walletsEndpoint from 'pages/api/wallets/index'
import addressesEndpoint from 'pages/api/addresses/index'
import * as paybuttonService from 'services/paybuttonService'
import * as walletService from 'services/walletService'
import * as addressService from 'services/addressService'
import { setSession } from 'utils/setSession'

// Keep the real `setSession` by default, so that requests without a session go
// through the actual SuperTokens verification; tests that need a logged-in user
// override it for a single call.
jest.mock('utils/setSession', () => {
  const actual = jest.requireActual('utils/setSession')
  return { setSession: jest.fn(actual.setSession) }
})
jest.mock('services/paybuttonService', () => ({
  fetchPaybuttonArrayByUserId: jest.fn()
}))
jest.mock('services/walletService', () => ({
  fetchWalletArrayByUserId: jest.fn(),
  getWalletBalance: jest.fn()
}))
jest.mock('services/addressService', () => ({
  fetchAllUserAddresses: jest.fn()
}))

const mockedSetSession = setSession as jest.Mock
const fetchPaybuttons = paybuttonService.fetchPaybuttonArrayByUserId as jest.Mock
const fetchWallets = walletService.fetchWalletArrayByUserId as jest.Mock
const getWalletBalance = walletService.getWalletBalance as jest.Mock
const fetchAddresses = addressService.fetchAllUserAddresses as jest.Mock

const SESSION_USER_ID = 'session-user-id'
const OTHER_USER_ID = 'other-user-id'

const routes: Array<{ name: string, endpoint: Function, fetcher: jest.Mock }> = [
  { name: '/api/paybuttons', endpoint: paybuttonsEndpoint, fetcher: fetchPaybuttons },
  { name: '/api/wallets', endpoint: walletsEndpoint, fetcher: fetchWallets },
  { name: '/api/addresses', endpoint: addressesEndpoint, fetcher: fetchAddresses }
]

// When there is no valid session, SuperTokens answers the request itself and
// `setSession` never returns, so wait for the response instead of the handler.
const requestWithoutSession = async (endpoint: Function, query: Record<string, any>): Promise<httpMocks.MockResponse<any>> => {
  const req = httpMocks.createRequest({ method: 'GET', query })
  const res = httpMocks.createResponse({ eventEmitter: EventEmitter })
  const responseSent = new Promise<void>(resolve => res.on('end', () => resolve()))
  void endpoint(req, res)
  await responseSent
  return res
}

const requestAsSessionUser = async (endpoint: Function, query: Record<string, any>): Promise<httpMocks.MockResponse<any>> => {
  mockedSetSession.mockImplementationOnce(async (req: any) => {
    req.session = { userId: SESSION_USER_ID }
  })
  const req = httpMocks.createRequest({ method: 'GET', query })
  const res = httpMocks.createResponse()
  await endpoint(req, res)
  return res
}

beforeAll(() => {
  // The config file used by the unit tests has no `websiteDomain`, which SuperTokens requires.
  const config = backendConfig()
  supertokens.init({ ...config, appInfo: { ...config.appInfo, websiteDomain: 'http://localhost:3000' } })
})

beforeEach(() => {
  mockedSetSession.mockClear()
  fetchPaybuttons.mockReset().mockResolvedValue([{ id: 'paybutton-id' }])
  fetchWallets.mockReset().mockResolvedValue([{ id: 'wallet-id' }])
  getWalletBalance.mockReset().mockResolvedValue({ XECBalance: 0, BCHBalance: 0, paymentCount: 0 })
  fetchAddresses.mockReset().mockResolvedValue([{ id: 'address-id' }])
})

describe.each(routes)('GET $name', ({ endpoint, fetcher }) => {
  it('Returns 401 without a session', async () => {
    const res = await requestWithoutSession(endpoint, {})
    expect(mockedSetSession).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(401)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('Returns 401 without a session even if a userId is given', async () => {
    const res = await requestWithoutSession(endpoint, { userId: OTHER_USER_ID })
    expect(res.statusCode).toBe(401)
    expect(res._getJSONData()).toEqual({ message: 'unauthorised' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('Returns the data of the session user', async () => {
    const res = await requestAsSessionUser(endpoint, {})
    expect(res.statusCode).toBe(200)
    expect(res._getJSONData()).toHaveLength(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][0]).toBe(SESSION_USER_ID)
  })

  it.each([
    ['of another user', OTHER_USER_ID],
    ['list', [OTHER_USER_ID, SESSION_USER_ID]],
    ['that is empty', '']
  ])('Ignores a userId query parameter %s', async (_description, userId) => {
    const res = await requestAsSessionUser(endpoint, { userId })
    expect(res.statusCode).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][0]).toBe(SESSION_USER_ID)
  })
})

describe('GET /api/wallets', () => {
  it('Returns each wallet of the session user with its balance', async () => {
    const res = await requestAsSessionUser(walletsEndpoint, { userId: OTHER_USER_ID })
    expect(fetchWallets).toHaveBeenCalledWith(SESSION_USER_ID)
    expect(getWalletBalance).toHaveBeenCalledWith({ id: 'wallet-id' })
    expect(res._getJSONData()).toEqual([
      { wallet: { id: 'wallet-id' }, paymentInfo: { XECBalance: 0, BCHBalance: 0, paymentCount: 0 } }
    ])
  })
})

describe('GET /api/addresses', () => {
  it('Passes includePaybuttons along for the session user', async () => {
    await requestAsSessionUser(addressesEndpoint, { userId: OTHER_USER_ID, includePaybuttons: '1' })
    expect(fetchAddresses).toHaveBeenCalledWith(SESSION_USER_ID, false, true)
  })
})
