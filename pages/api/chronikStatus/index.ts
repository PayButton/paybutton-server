import { multiBlockchainClient } from 'services/chronikService'
import { fetchChronikListenerStatus } from 'services/chronikListenerService'
import { fetchUserProfileFromId } from 'services/userService'
import { setSession } from 'utils/setSession'

export default async (req: any, res: any): Promise<void> => {
  await setSession(req, res, true)
  if (req.method === 'GET') {
    try {
      const session = req.session
      const user = await fetchUserProfileFromId(session.userId)
      if (user.isAdmin !== true) {
        throw new Error('unauthorised')
      }
      // The subscriptions are the chronik listener's, a separate process that
      // reports them through Redis. Without a report (e.g. in tests, where this
      // process holds them), fall back to this process's own.
      const status = await fetchChronikListenerStatus()
      if (status === null) {
        res.status(200).json(multiBlockchainClient.getAllSubscribedAddresses())
        return
      }
      res.status(200).json({
        ...status.subscribedAddresses,
        listener: { updatedAt: status.updatedAt, stale: status.stale }
      })
    } catch (err: any) {
      switch (err.message) {
        default:
          res.status(500).json({ statusCode: 500, message: err.message })
      }
    }
  }
}
