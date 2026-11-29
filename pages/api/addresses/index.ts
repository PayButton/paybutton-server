import * as addressService from 'services/addressService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res)
    if (req.session === undefined) return
    const includePaybuttons = req.query.includePaybuttons === '1'
    try {
      const addressList = await addressService.fetchAllUserAddresses(req.session.userId, false, includePaybuttons)
      res.status(200).json(addressList)
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
