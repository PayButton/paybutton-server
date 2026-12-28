import { Response } from 'express'
import { superTokensNextWrapper } from 'supertokens-node/nextjs'
import { verifySession } from 'supertokens-node/recipe/session/framework/express'
import { SessionRequest } from 'supertokens-node/framework/express'
import { VerifySessionOptions } from 'supertokens-node/recipe/session'
import { EmailVerificationClaim } from 'supertokens-node/recipe/emailverification'
import { log } from 'utils/logger'
import { contextFromRequest } from 'utils/requestContext'

/* Uses supertokens middleware to create `session` property in the request. */
export async function setSession (req: SessionRequest, res: Response, allowUnverified = false): Promise<void> {
  let options: VerifySessionOptions
  if (allowUnverified) {
    options =
      {
        overrideGlobalClaimValidators: async (globalValidators) => globalValidators.filter(v => v.id !== EmailVerificationClaim.key)
      }
  }
  try {
    await superTokensNextWrapper(
      async (next) => {
        return await verifySession(options)(req, res, next)
      },
      req,
      res
    )
  } catch (err: any) {
    log.security('auth.session.rejected', 'Session verification failed', {
      ...contextFromRequest(req),
      reason: err?.message ?? String(err)
    })
    throw err
  }
  if (req.session === undefined) {
    log.security('auth.session.rejected', 'Request had no valid session', {
      ...contextFromRequest(req),
      status: res.statusCode
    })
  }
}
