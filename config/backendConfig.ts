import EmailPassword from 'supertokens-node/recipe/emailpassword'
import SessionNode from 'supertokens-node/recipe/session'
import { appInfo } from './appInfo'
import { TypeInput } from 'supertokens-node/types'
import * as walletService from 'services/walletService'
import { isUserSuspended } from 'services/userService'
import { RESPONSE_MESSAGES } from 'constants/index'
import EmailVerification from 'supertokens-node/recipe/emailverification'
import Dashboard from 'supertokens-node/recipe/dashboard'
import {
  logDashboardAccess,
  logEmailVerificationResult,
  logPasswordResetRequest,
  logPasswordResetResult,
  logSignInResult,
  logSignOut,
  logSignUpResult
} from 'utils/authEvents'

// The dashboard can manage every user and login method, so it stays off unless
// its admins are explicitly listed.
const getDashboardAdmins = (): string[] => (process.env.SUPERTOKENS_DASHBOARD_ADMINS ?? '')
  .split(',')
  .map(email => email.trim())
  .filter(email => email !== '')

export const backendConfig = (): TypeInput => {
  let connectionURI: string | undefined = process.env.SUPERTOKENS_CONNECTION_URI

  if (connectionURI === undefined) {
    connectionURI = 'http://users-service:3567'
  }
  const dashboardAdmins = getDashboardAdmins()

  return {
    framework: 'express',
    supertokens: {
      apiKey: process.env.SUPERTOKENS_API_KEY,
      connectionURI
    },
    appInfo,
    recipeList: [
      EmailPassword.init({
        override: {
          apis: (originalImplementation) => {
            return {
              ...originalImplementation,

              // override the email password sign up API
              signUpPOST: async function (input) {
                if (originalImplementation.signUpPOST === undefined) {
                  throw Error('Should never come here')
                }
                // pre sign up logic goes here

                const response = await originalImplementation.signUpPOST(input)
                logSignUpResult(input, response)

                if (response.status === 'OK') {
                  void walletService.createDefaultWalletForUser(response.user.id)
                  // post sign up logic goes here
                }

                return response
              },

              // override the email password sign in API
              signInPOST: async function (input) {
                if (originalImplementation.signInPOST === undefined) {
                  throw Error('Should never come here')
                }
                // pre sign in logic goes here

                const response = await originalImplementation.signInPOST(input)
                if (response.status === 'OK' && await isUserSuspended(response.user.id)) {
                  await response.session.revokeSession()
                  logSignInResult(input, { status: 'ACCOUNT_SUSPENDED', user: response.user })
                  // Only told to whoever has the password of the account
                  return { status: 'GENERAL_ERROR', message: RESPONSE_MESSAGES.ACCOUNT_SUSPENDED_403.message }
                }
                logSignInResult(input, response)
                return response
              },

              generatePasswordResetTokenPOST: async function (input) {
                if (originalImplementation.generatePasswordResetTokenPOST === undefined) {
                  throw Error('Should never come here')
                }
                const response = await originalImplementation.generatePasswordResetTokenPOST(input)
                logPasswordResetRequest(input, response)
                return response
              },

              passwordResetPOST: async function (input) {
                if (originalImplementation.passwordResetPOST === undefined) {
                  throw Error('Should never come here')
                }
                const response = await originalImplementation.passwordResetPOST(input)
                logPasswordResetResult(input, response)
                return response
              }
            }
          }
        }
      }),
      SessionNode.init({
        override: {
          functions: (originalImplementation) => {
            return {
              ...originalImplementation,
              // Access tokens are verified without asking the auth service, so
              // revoking the sessions of a suspended account isn't enough: the
              // ones it already has would work until they expire.
              getSession: async function (input) {
                const session = await originalImplementation.getSession(input)
                if (session !== undefined && await isUserSuspended(session.getUserId())) {
                  throw new SessionNode.Error({
                    type: SessionNode.Error.UNAUTHORISED,
                    message: RESPONSE_MESSAGES.ACCOUNT_SUSPENDED_403.message
                  })
                }
                return session
              }
            }
          },
          apis: (originalImplementation) => {
            return {
              ...originalImplementation,
              signOutPOST: async function (input) {
                if (originalImplementation.signOutPOST === undefined) {
                  throw Error('Should never come here')
                }
                const userId = input.session.getUserId()
                const response = await originalImplementation.signOutPOST(input)
                logSignOut(input.options.req, userId, response.status)
                return response
              }
            }
          }
        }
      }),
      EmailVerification.init({
        mode: 'REQUIRED',
        override: {
          apis: (originalImplementation) => {
            return {
              ...originalImplementation,
              verifyEmailPOST: async function (input) {
                if (originalImplementation.verifyEmailPOST === undefined) {
                  throw Error('Should never come here')
                }
                const response = await originalImplementation.verifyEmailPOST(input)
                logEmailVerificationResult(input.options.req, response)
                return response
              }
            }
          }
        }
      }),
      ...(dashboardAdmins.length > 0
        ? [Dashboard.init({
            admins: dashboardAdmins,
            override: {
              functions: (originalImplementation) => {
                return {
                  ...originalImplementation,
                  shouldAllowAccess: async function (input) {
                    try {
                      const allowed = await originalImplementation.shouldAllowAccess(input)
                      logDashboardAccess(input.req, allowed)
                      return allowed
                    } catch (err) {
                      logDashboardAccess(input.req, false)
                      throw err
                    }
                  }
                }
              }
            }
          })]
        : [])
    ],
    isInServerlessEnv: true
  }
}
