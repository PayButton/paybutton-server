import Dashboard from 'supertokens-node/recipe/dashboard'
import EmailPassword from 'supertokens-node/recipe/emailpassword'
import SessionNode from 'supertokens-node/recipe/session'
import { backendConfig } from 'config/backendConfig'
import { isUserSuspended } from 'services/userService'

jest.mock('services/walletService', () => ({ createDefaultWalletForUser: jest.fn() }))
jest.mock('services/userService', () => ({ isUserSuspended: jest.fn() }))

describe('SuperTokens dashboard', () => {
  const original = process.env.SUPERTOKENS_DASHBOARD_ADMINS
  let initSpy: jest.SpyInstance

  beforeEach(() => {
    initSpy = jest.spyOn(Dashboard, 'init')
  })

  afterEach(() => {
    initSpy.mockRestore()
    if (original === undefined) delete process.env.SUPERTOKENS_DASHBOARD_ADMINS
    else process.env.SUPERTOKENS_DASHBOARD_ADMINS = original
  })

  it.each([undefined, '', ' , '])('is disabled when no admins are set (%p)', (value) => {
    if (value === undefined) delete process.env.SUPERTOKENS_DASHBOARD_ADMINS
    else process.env.SUPERTOKENS_DASHBOARD_ADMINS = value
    backendConfig()
    expect(initSpy).not.toHaveBeenCalled()
  })

  it('is limited to the listed admins', () => {
    process.env.SUPERTOKENS_DASHBOARD_ADMINS = 'a@example.com, b@example.com'
    backendConfig()
    expect(initSpy).toHaveBeenCalledWith(expect.objectContaining({ admins: ['a@example.com', 'b@example.com'] }))
  })
})

describe('Suspended accounts', () => {
  const session = { getUserId: () => 'user-id', revokeSession: jest.fn() }
  const signInInput: any = { options: { req: { getHeaderValue: () => undefined, getMethod: () => 'post', getOriginalURL: () => '' } } }

  // The functions the auth recipes run with, as overridden by the config
  const overridden = (recipe: { init: Function }, kind: 'apis' | 'functions', original: object): any => {
    const initSpy = jest.spyOn(recipe as any, 'init')
    backendConfig()
    const { override } = initSpy.mock.calls[0][0] as any
    initSpy.mockRestore()
    return override[kind](original)
  }

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    session.revokeSession.mockClear()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([[true], [false]])('have their sessions rejected (suspended: %p)', async (suspended) => {
    jest.mocked(isUserSuspended).mockResolvedValue(suspended)
    const { getSession } = overridden(SessionNode, 'functions', { getSession: async () => session })
    if (suspended) {
      await expect(getSession({})).rejects.toMatchObject({ type: SessionNode.Error.UNAUTHORISED })
    } else {
      expect(await getSession({})).toBe(session)
    }
  })

  it('accept requests without session as before', async () => {
    jest.mocked(isUserSuspended).mockResolvedValue(true)
    const { getSession } = overridden(SessionNode, 'functions', { getSession: async () => undefined })
    expect(await getSession({})).toBeUndefined()
  })

  it.each([[true], [false]])('are not signed in with the right password (suspended: %p)', async (suspended) => {
    jest.mocked(isUserSuspended).mockResolvedValue(suspended)
    const signedIn = { status: 'OK', user: { id: 'user-id' }, session }
    const { signInPOST } = overridden(EmailPassword, 'apis', { signInPOST: async () => signedIn })
    const response = await signInPOST(signInInput)
    if (suspended) {
      expect(response).toEqual({ status: 'GENERAL_ERROR', message: 'This account is suspended.' })
      expect(session.revokeSession).toHaveBeenCalled()
    } else {
      expect(response).toBe(signedIn)
      expect(session.revokeSession).not.toHaveBeenCalled()
    }
  })

  it('get the usual answer to a wrong password', async () => {
    jest.mocked(isUserSuspended).mockResolvedValue(true)
    const wrong = { status: 'WRONG_CREDENTIALS_ERROR' }
    const { signInPOST } = overridden(EmailPassword, 'apis', { signInPOST: async () => wrong })
    expect(await signInPOST(signInInput)).toBe(wrong)
  })
})
