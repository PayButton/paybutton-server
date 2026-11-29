import { setSession } from 'utils/setSession'
import * as userService from 'services/userService'

export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res, true)
    if (req.session === undefined) return
    try {
      res.status(200).json({ publicKey: await userService.getUserPublicKeyHex(req.session.userId) })
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
