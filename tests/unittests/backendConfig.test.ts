import Dashboard from 'supertokens-node/recipe/dashboard'
import { backendConfig } from 'config/backendConfig'

jest.mock('services/walletService', () => ({ createDefaultWalletForUser: jest.fn() }))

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
