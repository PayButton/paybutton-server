import * as networkService from 'services/networkService'
import { setSession } from 'utils/setSession'
import { withApiLog } from 'utils/apiLog'

const handler = async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res)
    const userId = req.session.userId
    try {
      const userNetworks = await networkService.getUserNetworks(userId)
      res.status(200).json(userNetworks)
    } catch (err: any) {
      switch (err.message) {
        default:
          res.status(500).json({ statusCode: 500, message: err.message })
      }
    }
  }
}

export default withApiLog(handler)
