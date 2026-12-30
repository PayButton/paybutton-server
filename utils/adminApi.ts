import { RESPONSE_MESSAGES } from 'constants/index'
import { isUserAdmin } from 'services/userService'
import { setSession } from 'utils/setSession'
import { parseError } from 'utils/validators'
import { log } from 'utils/logger'
import { contextFromRequest } from 'utils/requestContext'
import { withApiLog } from 'utils/apiLog'

type AdminHandlers = Partial<Record<'GET' | 'POST', (req: any, adminId: string) => Promise<unknown>>>

/**
 * An API route only admins can use: answers with what the handler of the
 * request's method returns, and with the status of the known errors it throws.
 */
export function adminApiHandler (name: string, handlers: AdminHandlers): (req: any, res: any) => Promise<void> {
  return withApiLog(async (req: any, res: any): Promise<void> => {
    await setSession(req, res)
    const handle = handlers[req.method as keyof AdminHandlers]
    if (handle === undefined) {
      res.status(405).json({ statusCode: 405, message: 'method not allowed' })
      return
    }
    try {
      const { userId } = req.session
      if (!await isUserAdmin(userId)) {
        log.security('admin.access_denied', `Non-admin attempted admin ${name} access`, {
          ...contextFromRequest(req),
          userId
        })
        res.status(403).json({ statusCode: 403, message: 'unauthorised' })
        return
      }
      res.status(200).json(await handle(req, userId))
    } catch (err: any) {
      const { message } = parseError(err)
      const known = Object.values(RESPONSE_MESSAGES).find(
        (response): response is { statusCode: number, message: string } =>
          typeof response !== 'function' && response.message === message
      )
      if (known === undefined) console.error(`[ADMIN ${name.toUpperCase()}]: ${message}`)
      res.status(known?.statusCode ?? 500).json(known ?? { statusCode: 500, message })
    }
  })
}
