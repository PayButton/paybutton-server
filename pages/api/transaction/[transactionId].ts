import { NextApiResponse, NextApiRequest } from 'next/types'
import { multiBlockchainClient } from 'services/chronikService'
import { RESPONSE_MESSAGES } from 'constants/index'
import { withApiLog } from 'utils/apiLog'

const handler = async (req: NextApiRequest, res: NextApiResponse): Promise<void> => {
  if (req.method === 'GET') {
    const transactionId = req.query.transactionId as string
    const networkSlug = req.query.networkSlug as string
    try {
      if (transactionId === '' || transactionId === undefined) {
        throw new Error(RESPONSE_MESSAGES.TRANSACTION_ID_NOT_PROVIDED_400.message)
      }
      const response = await multiBlockchainClient.getTransactionDetails(transactionId, networkSlug)
      res.status(200).json(response)
    } catch (err: any) {
      switch (err.message) {
        case RESPONSE_MESSAGES.TRANSACTION_ID_NOT_PROVIDED_400.message:
          res.status(RESPONSE_MESSAGES.TRANSACTION_ID_NOT_PROVIDED_400.statusCode).json(RESPONSE_MESSAGES.TRANSACTION_ID_NOT_PROVIDED_400)
          break
        case RESPONSE_MESSAGES.INVALID_NETWORK_SLUG_400.message:
          res.status(RESPONSE_MESSAGES.INVALID_NETWORK_SLUG_400.statusCode).json(RESPONSE_MESSAGES.INVALID_NETWORK_SLUG_400)
          break
        case RESPONSE_MESSAGES.CHRONIK_UNAVAILABLE_503.message:
          res.status(RESPONSE_MESSAGES.CHRONIK_UNAVAILABLE_503.statusCode).json(RESPONSE_MESSAGES.CHRONIK_UNAVAILABLE_503)
          break
        default:
          res.status(500).json({ statusCode: 500, message: err.message })
      }
    }
  }
}

export default withApiLog(handler)
