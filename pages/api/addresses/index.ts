import * as addressService from 'services/addressService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res)
    // Only ever list the session user's addresses: a `userId` in the query is ignored.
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
