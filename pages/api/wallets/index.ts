import * as walletService from 'services/walletService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    // The user is always the session's user: a `userId` query parameter is ignored.
    await setSession(req, res)
    const userId = req.session.userId
    try {
      const walletList = await walletService.fetchWalletArrayByUserId(userId)
      const ret = []
      for (const wallet of walletList) {
        const paymentInfo = await walletService.getWalletBalance(wallet)
        ret.push(
          {
            wallet,
            paymentInfo
          }
        )
      }
      res.status(200).json(ret)
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
