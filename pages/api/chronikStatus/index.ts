import { multiBlockchainClient } from 'services/chronikService'
import { fetchUserProfileFromId } from 'services/userService'
import { setSession } from 'utils/setSession'
import { log } from 'utils/logger'
import { contextFromRequest } from 'utils/requestContext'
import { withApiLog } from 'utils/apiLog'

const handler = async (req: any, res: any): Promise<void> => {
  await setSession(req, res, true)
  if (req.method === 'GET') {
    try {
      const session = req.session
      const user = await fetchUserProfileFromId(session.userId)
      if (user.isAdmin !== true) {
        log.security('admin.access_denied', 'Non-admin attempted chronik status access', {
          ...contextFromRequest(req),
          userId: user.id
        })
        throw new Error('unauthorised')
      }
      res.status(200).json(multiBlockchainClient.getAllSubscribedAddresses())
    } catch (err: any) {
      switch (err.message) {
        default:
          res.status(500).json({ statusCode: 500, message: err.message })
      }
    }
  }
}

export default withApiLog(handler)
