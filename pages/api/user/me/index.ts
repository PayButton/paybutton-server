import { setSession } from 'utils/setSession'
import * as userService from 'services/userService'

// The logged user's profile plus their SuperTokens data (email), fetched once by
// the app shell instead of by every page's getServerSideProps.
export default async (req: any, res: any): Promise<void> => {
  if (req.method === 'GET') {
    await setSession(req, res, true)
    if (req.session === undefined) return
    try {
      res.status(200).json(await userService.fetchUserWithSupertokens(req.session.userId))
    } catch (err: any) {
      res.status(500).json({ statusCode: 500, message: err.message })
    }
  }
}
