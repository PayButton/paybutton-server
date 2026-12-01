import * as paybuttonService from 'services/paybuttonService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    // The user is always the session's user: a `userId` query parameter is ignored.
    await setSession(req, res)
    const userId = req.session.userId
    try {
      const paybuttonList = await paybuttonService.fetchPaybuttonArrayByUserId(userId)
      res.status(200).json(paybuttonList)
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
