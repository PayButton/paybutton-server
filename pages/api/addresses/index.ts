import * as addressService from 'services/addressService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    // The user is always the session's user: a `userId` query parameter is ignored.
    await setSession(req, res)
    const userId = req.session.userId
    const includePaybuttons = req.query.includePaybuttons === '1'
    try {
      const addressList = await addressService.fetchAllUserAddresses(userId, false, includePaybuttons)
      res.status(200).json(addressList)
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
