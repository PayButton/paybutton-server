import { RESPONSE_MESSAGES } from 'constants/index'
import { fetchAdminUsers } from 'services/adminUserService'
import { adminApiHandler } from 'utils/adminApi'
import { parseAdminUserFilters, parseAdminUserSort } from 'utils/validators'

const MAX_PAGE_SIZE = 100

export default adminApiHandler('users', {
  GET: async (req) => {
    const page = Number(req.query.page ?? 0)
    const pageSize = Number(req.query.pageSize ?? 25)
    if (!Number.isInteger(page) || !Number.isInteger(pageSize) || page < 0 || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      throw new Error(RESPONSE_MESSAGES.PAGE_SIZE_AND_PAGE_SHOULD_BE_NUMBERS_400.message)
    }
    return await fetchAdminUsers(parseAdminUserFilters(req.query), page, pageSize, parseAdminUserSort(req.query))
  }
})
