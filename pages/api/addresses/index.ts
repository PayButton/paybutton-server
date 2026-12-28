import * as addressService from 'services/addressService'
import { RESPONSE_MESSAGES } from 'constants/index'
import { setSession } from 'utils/setSession'
import { withApiLog } from 'utils/apiLog'

const handler = async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res)
    const userId: string | undefined = req.session?.userId
    const includePaybuttons = req.query.includePaybuttons === '1'
    try {
      if (userId === '' || userId === undefined) throw new Error(RESPONSE_MESSAGES.USER_ID_NOT_PROVIDED_400.message)
      const addressList = await addressService.fetchAllUserAddresses(userId, false, includePaybuttons)
      res.status(200).json(addressList)
    } catch (err: any) {
      switch (err.message) {
        case RESPONSE_MESSAGES.USER_ID_NOT_PROVIDED_400.message:
          res.status(400).json(RESPONSE_MESSAGES.USER_ID_NOT_PROVIDED_400)
          break
        default:
          res.status(500).json({ statusCode: 500, message: err.message })
      }
    }
  }
}

export default withApiLog(handler)
