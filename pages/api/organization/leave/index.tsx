import { setSession } from 'utils/setSession'
import { leaveOrganization } from 'services/organizationService'
import { withApiLog } from 'utils/apiLog'

const handler = async (
  req: any,
  res: any
): Promise<void> => {
  await setSession(req, res)
  if (req.method === 'POST') {
    const session = req.session
    void await leaveOrganization(session.userId)
    res.status(200).json({ success: true })
  }
}

export default withApiLog(handler)
