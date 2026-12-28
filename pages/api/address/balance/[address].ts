import { NextApiResponse, NextApiRequest } from 'next'
import { RESPONSE_MESSAGES } from 'constants/index'
import { parseAddress } from 'utils/validators'
import Cors from 'cors'
import { runMiddleware, satoshisToUnit } from 'utils/index'
import xecaddr from 'xecaddrjs'
import { multiBlockchainClient } from 'services/chronikService'
import { withApiLog } from 'utils/apiLog'

const { ADDRESS_NOT_PROVIDED_400, INVALID_ADDRESS_400, CHRONIK_UNAVAILABLE_503 } = RESPONSE_MESSAGES
const cors = Cors({
  methods: ['GET', 'HEAD']
})

const handler = async (req: NextApiRequest, res: NextApiResponse): Promise<void> => {
  await runMiddleware(req, res, cors)
  if (req.method === 'GET') {
    try {
      const address = parseAddress(req.query.address as string)
      const response = await multiBlockchainClient.getBalance(address)
      const balance = satoshisToUnit(response, xecaddr.detectAddressFormat(address))
      res.status(200).send(balance)
    } catch (err: any) {
      switch (err.message) {
        case ADDRESS_NOT_PROVIDED_400.message:
          res.status(ADDRESS_NOT_PROVIDED_400.statusCode).json(ADDRESS_NOT_PROVIDED_400)
          break
        case INVALID_ADDRESS_400.message:
          res.status(INVALID_ADDRESS_400.statusCode).json(INVALID_ADDRESS_400)
          break
        case CHRONIK_UNAVAILABLE_503.message:
          res.status(CHRONIK_UNAVAILABLE_503.statusCode).json(CHRONIK_UNAVAILABLE_503)
          break
        default:
          res.status(500).json({ statusCode: 500, message: err.message })
      }
    }
  }
}

export default withApiLog(handler)
