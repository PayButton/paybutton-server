import { fetchDistinctPaymentYearsByUser } from 'services/transactionService'
import { setSession } from 'utils/setSession'
import { withApiLog } from 'utils/apiLog'

const handler = async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    try {
      await setSession(req, res)
      const userId = req.session.userId
      const years = await fetchDistinctPaymentYearsByUser(userId)
      res.status(200).json({ years })
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}

export default withApiLog(handler)
