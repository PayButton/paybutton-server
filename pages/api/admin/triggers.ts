import { RESPONSE_MESSAGES } from 'constants/index'
import { fetchAdminTriggers, updateAdminTriggers } from 'services/adminTriggerService'
import { isUserAdmin } from 'services/userService'
import { setSession } from 'utils/setSession'
import { parseAdminTriggerFilters, parseAdminTriggerSort, parseAdminTriggersUpdate, parseError } from 'utils/validators'
import { log } from 'utils/logger'
import { contextFromRequest } from 'utils/requestContext'
import { withApiLog } from 'utils/apiLog'

const MAX_PAGE_SIZE = 100

const handler = async (req: any, res: any): Promise<void> => {
  await setSession(req, res)
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ statusCode: 405, message: 'method not allowed' })
    return
  }
  try {
    const { userId } = req.session
    if (!await isUserAdmin(userId)) {
      log.security('admin.access_denied', 'Non-admin attempted admin trigger access', {
        ...contextFromRequest(req),
        userId
      })
      res.status(403).json({ statusCode: 403, message: 'unauthorised' })
      return
    }
    if (req.method === 'POST') {
      res.status(200).json({ count: await updateAdminTriggers(userId, parseAdminTriggersUpdate(req.body)) })
      return
    }
    const page = Number(req.query.page ?? 0)
    const pageSize = Number(req.query.pageSize ?? 25)
    if (!Number.isInteger(page) || !Number.isInteger(pageSize) || page < 0 || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      res.status(400).json(RESPONSE_MESSAGES.PAGE_SIZE_AND_PAGE_SHOULD_BE_NUMBERS_400)
      return
    }
    res.status(200).json(await fetchAdminTriggers(parseAdminTriggerFilters(req.query), page, pageSize, parseAdminTriggerSort(req.query)))
  } catch (err: any) {
    const parsedErr = parseError(err)
    const known = [
      RESPONSE_MESSAGES.INVALID_INPUT_400,
      RESPONSE_MESSAGES.TOO_MANY_ACCOUNTS_FOUND_400,
      RESPONSE_MESSAGES.TRIGGERS_CHANGED_409
    ].find(({ message }) => message === parsedErr.message)
    if (known === undefined) console.error(`[ADMIN TRIGGERS]: ${parsedErr.message}`)
    res.status(known?.statusCode ?? 500).json(known ?? { statusCode: 500, message: parsedErr.message })
  }
}

export default withApiLog(handler)
