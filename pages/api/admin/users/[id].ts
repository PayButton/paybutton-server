import { RESPONSE_MESSAGES } from 'constants/index'
import { fetchAdminUser, updateAdminUser } from 'services/adminUserService'
import { adminApiHandler } from 'utils/adminApi'
import { parseAdminUserUpdate } from 'utils/validators'

const parseUserId = (id: unknown): string => {
  if (typeof id !== 'string' || id === '') throw new Error(RESPONSE_MESSAGES.USER_ID_NOT_PROVIDED_400.message)
  return id
}

export default adminApiHandler('users', {
  GET: async (req) => await fetchAdminUser(parseUserId(req.query.id)),
  POST: async (req, adminId) => ({
    description: await updateAdminUser(adminId, parseUserId(req.query.id), parseAdminUserUpdate(req.body))
  })
})
