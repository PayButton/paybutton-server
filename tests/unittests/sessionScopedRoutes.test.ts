import { EventEmitter } from 'events'
import * as httpMocks from 'node-mocks-http'
import supertokens from 'supertokens-node'
import * as SuperTokensConfig from 'config/backendConfig'
import prisma from 'prisma-local/clientInstance'
import { prismaMock } from 'prisma-local/mockedClient'
import * as walletService from 'services/walletService'
import * as setSessionModule from 'utils/setSession'
import walletEndpoint from 'pages/api/wallet/index'
import walletIdEndpoint from 'pages/api/wallet/[id]'
import walletsEndpoint from 'pages/api/wallets/index'
import addressesEndpoint from 'pages/api/addresses/index'
import paybuttonsEndpoint from 'pages/api/paybuttons/index'
import { RESPONSE_MESSAGES } from 'constants/index'
import { mockedWallet, mockedWalletList, mockedPaybuttonList, mockedAddressList, mockedAddressesOnUserProfile } from '../mockedObjects'

// Routes that must be tied to the logged-in user. No database is needed:
// prisma is mocked, and SuperTokens only reaches its core once a request
// actually carries session tokens.

const OWNER_ID = mockedWallet.providerUserId
const OTHER_USER_ID = 'some-other-uid'

/* Without a session SuperTokens answers the request itself (401) and
 * `setSession` never returns, so the handler's promise never settles:
 * wait for the response to end instead of awaiting the handler. */
const callWithoutSession = async (endpoint: Function, requestOptions: httpMocks.RequestOptions): Promise<httpMocks.MockResponse<any>> => {
  const req = httpMocks.createRequest(requestOptions)
  const res = httpMocks.createResponse({ eventEmitter: EventEmitter })
  const ended = new Promise<void>((resolve) => res.on('end', () => resolve()))
  void endpoint(req, res)
  await ended
  return res
}

/* Stands in for SuperTokens having verified a session for `userId`. */
const callAsUser = async (userId: string, endpoint: Function, requestOptions: httpMocks.RequestOptions): Promise<httpMocks.MockResponse<any>> => {
  jest.spyOn(setSessionModule, 'setSession').mockImplementation(async (req: any) => {
    req.session = { userId }
  })
  const req = httpMocks.createRequest(requestOptions)
  const res = httpMocks.createResponse()
  await endpoint(req, res)
  return res
}

const walletPOSTOptions = (body: object): httpMocks.RequestOptions => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body
})

beforeAll(() => {
  supertokens.init({
    ...SuperTokensConfig.backendConfig(),
    // The config file used by the unit tests has no `websiteDomain`.
    appInfo: {
      appName: 'PayButton',
      apiDomain: 'http://localhost:3000',
      websiteDomain: 'http://localhost:3000'
    }
  })
})

beforeEach(() => {
  prismaMock.wallet.create.mockResolvedValue(mockedWallet)
  prisma.wallet.create = prismaMock.wallet.create
  prismaMock.wallet.update.mockResolvedValue(mockedWallet)
  prisma.wallet.update = prismaMock.wallet.update
  prismaMock.wallet.findUnique.mockResolvedValue(mockedWallet)
  prisma.wallet.findUnique = prismaMock.wallet.findUnique
  prismaMock.walletsOnUserProfile.findUnique.mockResolvedValue(null)
  prisma.walletsOnUserProfile.findUnique = prismaMock.walletsOnUserProfile.findUnique
  prismaMock.walletsOnUserProfile.update.mockResolvedValue({} as any)
  prisma.walletsOnUserProfile.update = prismaMock.walletsOnUserProfile.update
  prismaMock.address.findUnique.mockResolvedValue(mockedAddressList[0])
  prisma.address.findUnique = prismaMock.address.findUnique
  prismaMock.addressesOnUserProfiles.update.mockResolvedValue(mockedAddressesOnUserProfile)
  prisma.addressesOnUserProfiles.update = prismaMock.addressesOnUserProfiles.update
  prismaMock.addressesOnUserProfiles.upsert.mockResolvedValue(mockedAddressesOnUserProfile)
  prisma.addressesOnUserProfiles.upsert = prismaMock.addressesOnUserProfiles.upsert
  prismaMock.$transaction.mockImplementation((fn: (prisma: any) => any) => fn(prisma))
  prisma.$transaction = prismaMock.$transaction
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('POST /api/wallet', () => {
  it('Answers 401 and creates nothing without a session', async () => {
    const res = await callWithoutSession(walletEndpoint, walletPOSTOptions({
      userId: OWNER_ID,
      name: 'anonymous-wallet',
      addressIdList: [],
      isXECDefault: true,
      isBCHDefault: true
    }))
    expect(res.statusCode).toBe(401)
    expect(prismaMock.wallet.create).not.toHaveBeenCalled()
    expect(prismaMock.walletsOnUserProfile.update).not.toHaveBeenCalled()
    expect(prismaMock.addressesOnUserProfiles.upsert).not.toHaveBeenCalled()
  })

  it('Creates the wallet for the session user', async () => {
    const res = await callAsUser(OWNER_ID, walletEndpoint, walletPOSTOptions({
      name: 'my-wallet',
      addressIdList: []
    }))
    expect(res.statusCode).toBe(200)
    expect(prismaMock.wallet.create).toHaveBeenCalledTimes(1)
    const createArgs: any = prismaMock.wallet.create.mock.calls[0][0]
    expect(createArgs.data.providerUserId).toBe(OWNER_ID)
    expect(createArgs.data.userProfile.create.userProfile.connectOrCreate.where.id).toBe(OWNER_ID)
    expect(createArgs.data.userProfile.create.userProfile.connectOrCreate.create.id).toBe(OWNER_ID)
  })

  it('Ignores a userId sent in the body', async () => {
    const createWallet = jest.spyOn(walletService, 'createWallet')
    const res = await callAsUser(OTHER_USER_ID, walletEndpoint, walletPOSTOptions({
      userId: OWNER_ID,
      name: 'not-your-wallet',
      addressIdList: [],
      isXECDefault: true
    }))
    expect(res.statusCode).toBe(200)
    expect(createWallet).toHaveBeenCalledTimes(1)
    expect(createWallet.mock.calls[0][0].userId).toBe(OTHER_USER_ID)
    const createArgs: any = prismaMock.wallet.create.mock.calls[0][0]
    expect(createArgs.data.providerUserId).toBe(OTHER_USER_ID)
    expect(createArgs.data.userProfile.create.userProfile.connectOrCreate.where.id).toBe(OTHER_USER_ID)
    expect(createArgs.data.userProfile.create.userProfile.connectOrCreate.create.id).toBe(OTHER_USER_ID)
    expect(JSON.stringify(createArgs)).not.toContain(OWNER_ID)
  })
})

describe('GET /api/wallet/[id]', () => {
  const options: httpMocks.RequestOptions = { method: 'GET', query: { id: mockedWallet.id } }

  it('Answers 401 without a session', async () => {
    const res = await callWithoutSession(walletIdEndpoint, options)
    expect(res.statusCode).toBe(401)
    expect(prismaMock.wallet.findUnique).not.toHaveBeenCalled()
  })

  it('Returns the wallet to its owner', async () => {
    const res = await callAsUser(OWNER_ID, walletIdEndpoint, options)
    expect(res.statusCode).toBe(200)
    expect(res._getJSONData().id).toBe(mockedWallet.id)
  })

  it("Refuses another user's wallet", async () => {
    const res = await callAsUser(OTHER_USER_ID, walletIdEndpoint, options)
    expect(res.statusCode).toBe(400)
    expect(res._getJSONData()).toStrictEqual(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400)
  })
})

describe('PATCH /api/wallet/[id]', () => {
  const options = (): httpMocks.RequestOptions => ({
    method: 'PATCH',
    query: { id: mockedWallet.id },
    body: {
      userId: OWNER_ID,
      name: 'renamed',
      addressIdList: [],
      isXECDefault: true,
      isBCHDefault: true
    }
  })

  it('Answers 401 and changes nothing without a session', async () => {
    const res = await callWithoutSession(walletIdEndpoint, options())
    expect(res.statusCode).toBe(401)
    expect(prismaMock.wallet.update).not.toHaveBeenCalled()
  })

  it("Refuses to change another user's wallet", async () => {
    const res = await callAsUser(OTHER_USER_ID, walletIdEndpoint, options())
    expect(res.statusCode).toBe(400)
    expect(res._getJSONData()).toStrictEqual(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400)
    expect(prismaMock.wallet.update).not.toHaveBeenCalled()
    expect(prismaMock.walletsOnUserProfile.update).not.toHaveBeenCalled()
    expect(prismaMock.addressesOnUserProfiles.update).not.toHaveBeenCalled()
    expect(prismaMock.addressesOnUserProfiles.upsert).not.toHaveBeenCalled()
  })

  it('Lets the owner change the wallet', async () => {
    const res = await callAsUser(OWNER_ID, walletIdEndpoint, options())
    expect(res.statusCode).toBe(200)
    expect(prismaMock.wallet.update).toHaveBeenCalledTimes(1)
  })
})

describe('DELETE /api/wallet/[id]', () => {
  const options: httpMocks.RequestOptions = { method: 'DELETE', query: { id: mockedWallet.id } }

  it('Answers 401 and deletes nothing without a session', async () => {
    const res = await callWithoutSession(walletIdEndpoint, options)
    expect(res.statusCode).toBe(401)
    expect(prismaMock.wallet.delete).not.toHaveBeenCalled()
  })

  it("Refuses to delete another user's wallet", async () => {
    prisma.wallet.delete = prismaMock.wallet.delete
    const res = await callAsUser(OTHER_USER_ID, walletIdEndpoint, options)
    expect(res.statusCode).toBe(400)
    expect(res._getJSONData()).toStrictEqual(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400)
    expect(prismaMock.wallet.delete).not.toHaveBeenCalled()
  })
})

// The list routes used to trust a `userId` query parameter and no session.
describe.each([
  {
    route: 'GET /api/wallets',
    endpoint: walletsEndpoint,
    findMany: () => prismaMock.wallet.findMany,
    result: mockedWalletList,
    queriedUserId: (args: any) => args.where.providerUserId
  },
  {
    route: 'GET /api/paybuttons',
    endpoint: paybuttonsEndpoint,
    findMany: () => prismaMock.paybutton.findMany,
    result: mockedPaybuttonList,
    queriedUserId: (args: any) => args.where.providerUserId
  },
  {
    route: 'GET /api/addresses',
    endpoint: addressesEndpoint,
    findMany: () => prismaMock.address.findMany,
    result: mockedAddressList,
    queriedUserId: (args: any) => args.where.paybuttons.some.paybutton.providerUserId
  }
])('$route', ({ endpoint, findMany, result, queriedUserId }) => {
  const options = (query: object): httpMocks.RequestOptions => ({ method: 'GET', query })

  beforeEach(() => {
    (findMany() as jest.Mock).mockResolvedValue(result)
    prisma.wallet.findMany = prismaMock.wallet.findMany
    prisma.paybutton.findMany = prismaMock.paybutton.findMany
    prisma.address.findMany = prismaMock.address.findMany
  })

  it('Answers 401 and reads nothing without a session', async () => {
    const res = await callWithoutSession(endpoint, options({ userId: OWNER_ID }))
    expect(res.statusCode).toBe(401)
    expect(findMany()).not.toHaveBeenCalled()
  })

  it('Lists what belongs to the session user', async () => {
    const res = await callAsUser(OWNER_ID, endpoint, options({}))
    expect(res.statusCode).toBe(200)
    expect(res._getJSONData()).toHaveLength(result.length)
    expect(findMany()).toHaveBeenCalledTimes(1)
    expect(queriedUserId((findMany() as jest.Mock).mock.calls[0][0])).toBe(OWNER_ID)
  })

  it.each([
    ['another user', OWNER_ID],
    ['a list of users', [OWNER_ID, OTHER_USER_ID]],
    ['an empty string', '']
  ])('Ignores a userId sent in the query (%s)', async (_, userId) => {
    const res = await callAsUser(OTHER_USER_ID, endpoint, options({ userId }))
    expect(res.statusCode).toBe(200)
    expect(findMany()).toHaveBeenCalledTimes(1)
    const args = (findMany() as jest.Mock).mock.calls[0][0]
    expect(queriedUserId(args)).toBe(OTHER_USER_ID)
    expect(JSON.stringify(args)).not.toContain(OWNER_ID)
  })
})
