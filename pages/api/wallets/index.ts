import * as walletService from 'services/walletService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res)
    if (req.session === undefined) return
    try {
      res.status(200).json(await walletService.fetchWalletsWithPaymentInfoByUserId(req.session.userId))
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
