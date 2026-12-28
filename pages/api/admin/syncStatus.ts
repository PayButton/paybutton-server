import { fetchSyncStatus } from 'services/syncStatusService'
import { fetchUserProfileFromId } from 'services/userService'
import { setSession } from 'utils/setSession'
import { log } from 'utils/logger'
import { contextFromRequest } from 'utils/requestContext'
import { withApiLog } from 'utils/apiLog'

const handler = async (req: any, res: any): Promise<void> => {
  await setSession(req, res, true)
  if (req.method !== 'GET') {
    res.status(405).json({ statusCode: 405, message: 'method not allowed' })
    return
  }
  try {
    const user = await fetchUserProfileFromId(req.session.userId)
    if (user.isAdmin !== true) {
      log.security('admin.access_denied', 'Non-admin attempted admin sync status access', {
        ...contextFromRequest(req),
        userId: user.id
      })
      res.status(403).json({ statusCode: 403, message: 'unauthorised' })
      return
    }
    res.status(200).json(await fetchSyncStatus())
  } catch (err: any) {
    res.status(500).json({ statusCode: 500, message: err.message })
  }
}

export default withApiLog(handler)
