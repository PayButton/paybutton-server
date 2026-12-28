import { Request, Response } from 'express'
import { superTokensNextWrapper } from 'supertokens-node/nextjs'
import supertokens from 'supertokens-node'
import { middleware } from 'supertokens-node/framework/express'
import * as SuperTokensConfig from '../../../config/backendConfig'
import { withApiLog } from 'utils/apiLog'

supertokens.init(SuperTokensConfig.backendConfig())

async function superTokens (req: Request, res: Response): Promise<void> {
  await superTokensNextWrapper(
    async (next) => {
      await middleware()(req, res, next)
    },
    req,
    res
  )
  if (!res.writableEnded) {
    res.status(404).send('Not found')
  }
}

export default withApiLog(superTokens)
