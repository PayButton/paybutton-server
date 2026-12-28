import * as walletService from 'services/walletService'
import { RESPONSE_MESSAGES } from 'constants/index'
import { setSession } from 'utils/setSession'
import { withApiLog } from 'utils/apiLog'

const handler = async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res)
    const userId: string | undefined = req.session?.userId
    try {
      if (userId === '' || userId === undefined) throw new Error(RESPONSE_MESSAGES.USER_ID_NOT_PROVIDED_400.message)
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
