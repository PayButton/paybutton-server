import { setSession } from 'utils/setSession'
import * as userService from 'services/userService'
import { withApiLog } from 'utils/apiLog'

const handler = async (
  req: any,
  res: any
): Promise<void> => {
  await setSession(req, res, true)

  if (req.method === 'GET') {
    const session = req.session
    const remainingTime = await userService.userRemainingProTime(session.userId)
    res.status(200).json(remainingTime)
  }
}

export default withApiLog(handler)
