import { setSession } from 'utils/setSession'
import * as userService from 'services/userService'
import { log } from 'utils/logger'
import { contextFromRequest } from 'utils/requestContext'
import { withApiLog } from 'utils/apiLog'

const handler = async (
  req: any,
  res: any
): Promise<void> => {
  await setSession(req, res, true)
  if (req.method === 'GET') {
    const session = req.session
    const user = await userService.fetchUserProfileFromId(session.userId)
    if (user.isAdmin !== true) {
      log.security('admin.access_denied', 'Non-admin attempted to list users', {
        ...contextFromRequest(req),
        userId: user.id
      })
      res.status(500).json({ message: 'unauthorised' })
    } else {
      res.status(200).json(await userService.fetchAllUsersWithSupertokens())
    }
  }
}

export default withApiLog(handler)
