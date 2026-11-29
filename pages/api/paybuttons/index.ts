import * as paybuttonService from 'services/paybuttonService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res)
    if (req.session === undefined) return
    try {
      const paybuttonList = await paybuttonService.fetchPaybuttonArrayByUserId(req.session.userId)
      res.status(200).json(paybuttonList)
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
