import { Prisma } from '@prisma/client'
import supertokensNode from 'supertokens-node'
import prisma from 'prisma-local/clientInstance'
import { RESPONSE_MESSAGES } from 'constants/index'
import { isWebhookURLAllowed } from 'utils/webhookRequest'
import { AdminTriggerFilters, AdminTriggerSort, AdminTriggersUpdateInput } from 'utils/validators'
import { log } from 'utils/logger'

// Supertokens returns at most this many users per search, without telling
// whether there were more.
const MAX_ACCOUNTS_PER_SEARCH = 1000
const UPDATE_CHUNK_SIZE = 1000

export interface AdminTrigger {
  id: string
  createdAt: Date
  isEmailTrigger: boolean
  destination: string
  isDestinationBlocked: boolean
  disabledAt: Date | null
  buttonName: string
  owner: {
    id: string
    email?: string
    triggersDisabledAt: Date | null
  }
  lastRun: {
    createdAt: Date
    isError: boolean
    errorMessage?: string
  } | null
}

// Prisma passes these through to LIKE, where they would match other characters
export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&')

// Accepts a link to the button's page too, as that is where its id is visible
const parseButtonId = (search: string): string | undefined =>
  search.match(/\/button\/([^/?#]+)/)?.[1] ?? search.match(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i)?.[0]

export async function fetchUserIdsByEmail (email: string): Promise<string[]> {
  // Matches the start of the email or of its domain
  const { users } = await supertokensNode.getUsersNewestFirst({
    tenantId: 'public',
    limit: MAX_ACCOUNTS_PER_SEARCH,
    query: { email: email.replace(/^@/, '') }
  })
  if (users.length >= MAX_ACCOUNTS_PER_SEARCH) {
    throw new Error(RESPONSE_MESSAGES.TOO_MANY_ACCOUNTS_FOUND_400.message)
  }
  return users.map(user => user.id)
}

async function fetchBlockedDestinations (): Promise<string[]> {
  const destinations = await prisma.paybuttonTrigger.groupBy({
    by: ['postURL'],
    where: { deletedAt: null, isEmailTrigger: false }
  })
  return destinations.map(d => d.postURL).filter(url => !isWebhookURLAllowed(url))
}

async function buildWhere (filters: AdminTriggerFilters): Promise<Prisma.PaybuttonTriggerWhereInput> {
  const conditions: Prisma.PaybuttonTriggerWhereInput[] = [{ deletedAt: null }]

  if (filters.status === 'active') {
    conditions.push({ disabledAt: null, paybutton: { user: { triggersDisabledAt: null } } })
  } else if (filters.status === 'disabled') {
    conditions.push({
      OR: [
        { disabledAt: { not: null } },
        { paybutton: { user: { triggersDisabledAt: { not: null } } } }
      ]
    })
  }
  if (filters.type !== 'all') conditions.push({ isEmailTrigger: filters.type === 'email' })
  if (filters.onlyBlockedDestinations) {
    conditions.push({ isEmailTrigger: false, postURL: { in: await fetchBlockedDestinations() } })
  }
  if (filters.search !== '') {
    const contains = escapeLike(filters.search)
    switch (filters.searchField) {
      case 'owner':
        conditions.push({
          paybutton: { providerUserId: { in: [filters.search, ...await fetchUserIdsByEmail(filters.search)] } }
        })
        break
      case 'destination':
        conditions.push({ OR: [{ postURL: { contains } }, { emails: { contains } }] })
        break
      case 'button': {
        // Names are chosen by users, so one could contain the id of another button
        const paybuttonId = parseButtonId(filters.search)
        conditions.push(paybuttonId !== undefined ? { paybuttonId } : { paybutton: { name: { contains } } })
        break
      }
    }
  }
  return { AND: conditions }
}

export async function fetchUserEmails (userIds: string[]): Promise<Map<string, string>> {
  const emails = new Map<string, string>()
  await Promise.all([...new Set(userIds)].map(async (id) => {
    try {
      const email = (await supertokensNode.getUser(id))?.emails[0]
      if (email !== undefined) emails.set(id, email)
    } catch (err: any) {
      // The triggers must remain manageable while the auth service is down
      console.error(`[ADMIN TRIGGERS]: could not fetch the email of user ${id}: ${err.message as string}`)
    }
  }))
  return emails
}

function parseErrorMessage (logData: string): string | undefined {
  try {
    const { errorMessage } = JSON.parse(logData)
    return typeof errorMessage === 'string' ? errorMessage : undefined
  } catch {
    return undefined
  }
}

async function fetchLastRun (triggerId: string): Promise<AdminTrigger['lastRun']> {
  const log = await prisma.triggerLog.findFirst({ where: { triggerId }, orderBy: { id: 'desc' } })
  if (log === null) return null
  return {
    createdAt: log.createdAt,
    isError: log.isError,
    errorMessage: log.isError ? parseErrorMessage(log.data) : undefined
  }
}

const TRIGGER_INCLUDE = Prisma.validator<Prisma.PaybuttonTriggerInclude>()({
  paybutton: {
    select: { name: true, user: { select: { id: true, triggersDisabledAt: true } } }
  }
})

type TriggerWithOwner = Prisma.PaybuttonTriggerGetPayload<{ include: typeof TRIGGER_INCLUDE }>

function buildOrderBy (sortBy: AdminTriggerSort['sortBy'], dir: Prisma.SortOrder): Prisma.PaybuttonTriggerOrderByWithRelationInput[] {
  switch (sortBy) {
    case 'button':
      return [{ paybutton: { name: dir } }]
    case 'status':
      // Nulls sort first, which groups the triggers as active, disabled, then account blocked
      return [{ paybutton: { user: { triggersDisabledAt: dir } } }, { disabledAt: dir }]
    default:
      return [{ createdAt: dir }]
  }
}

const IN_MEMORY_SORTS: Array<AdminTriggerSort['sortBy']> = ['owner', 'destination', 'lastRun']

/**
 * For the columns whose values the database can't order by: sorts the ids of
 * every matching trigger in memory, to then load only the ones of the page.
 * Also returns the owner emails if they had to be fetched, as fetching them
 * again could give other results than the ones the triggers were sorted by.
 */
async function fetchPageSortedInMemory (
  where: Prisma.PaybuttonTriggerWhereInput,
  { sortBy, sortDesc }: AdminTriggerSort,
  skip: number,
  take: number
): Promise<{ triggers: TriggerWithOwner[], emails?: Map<string, string> }> {
  const matching = await prisma.paybuttonTrigger.findMany({
    where,
    select: {
      id: true,
      isEmailTrigger: true,
      postURL: sortBy === 'destination',
      emails: sortBy === 'destination',
      paybutton: { select: { providerUserId: true } }
    }
  })
  const sortKeys = new Map<string, string | number>()
  let emails: Map<string, string> | undefined
  if (sortBy === 'owner') {
    emails = await fetchUserEmails(matching.map(t => t.paybutton.providerUserId))
    // The table shows the id of the owners whose email is unknown
    for (const t of matching) sortKeys.set(t.id, (emails.get(t.paybutton.providerUserId) ?? t.paybutton.providerUserId).toLowerCase())
  } else if (sortBy === 'destination') {
    // Email triggers can have a URL too, which isn't the one shown. Webhooks come before emails.
    for (const t of matching) sortKeys.set(t.id, (t.isEmailTrigger ? `1${t.emails}` : `0${t.postURL}`).toLowerCase())
  } else {
    const lastLogs = await prisma.triggerLog.groupBy({ by: ['triggerId'], where: { trigger: where }, _max: { id: true } })
    const lastLogIds = new Map(lastLogs.map(l => [l.triggerId, l._max.id]))
    // Log ids grow with time. Triggers that never ran come before every other one.
    for (const t of matching) sortKeys.set(t.id, lastLogIds.get(t.id) ?? 0)
  }
  const direction = sortDesc ? -1 : 1
  const compare = (a: string | number, b: string | number): number => a < b ? -1 : a > b ? 1 : 0
  const pageIds = matching
    .map(t => t.id)
    .sort((a, b) => {
      const byKey = compare(sortKeys.get(a) as string | number, sortKeys.get(b) as string | number)
      // The id keeps triggers with the same value from moving between pages
      return direction * (byKey !== 0 ? byKey : compare(a, b))
    })
    .slice(skip, skip + take)
  const triggers = await prisma.paybuttonTrigger.findMany({ where: { id: { in: pageIds } }, include: TRIGGER_INCLUDE })
  return { triggers: pageIds.flatMap(id => triggers.find(t => t.id === id) ?? []), emails }
}

export async function fetchAdminTriggers (
  filters: AdminTriggerFilters,
  page: number,
  pageSize: number,
  sort: AdminTriggerSort = { sortBy: 'createdAt', sortDesc: true }
): Promise<{ triggers: AdminTrigger[], totalCount: number }> {
  const where = await buildWhere(filters)
  const dir = sort.sortDesc ? 'desc' : 'asc'
  const skip = page * pageSize
  const [{ triggers, emails: sortedEmails }, totalCount] = await Promise.all([
    IN_MEMORY_SORTS.includes(sort.sortBy)
      ? fetchPageSortedInMemory(where, sort, skip, pageSize)
      : prisma.paybuttonTrigger.findMany({
        where,
        include: TRIGGER_INCLUDE,
        // The id keeps triggers with the same value from moving between pages
        orderBy: [...buildOrderBy(sort.sortBy, dir), { id: dir }],
        skip,
        take: pageSize
      }).then(triggers => ({ triggers, emails: undefined })),
    prisma.paybuttonTrigger.count({ where })
  ])
  // One query per trigger: a nested `logs: { take: 1 }` can make Prisma load every log
  const [emails, lastRuns] = await Promise.all([
    sortedEmails ?? fetchUserEmails(triggers.map(t => t.paybutton.user.id)),
    Promise.all(triggers.map(async t => await fetchLastRun(t.id)))
  ])

  return {
    totalCount,
    triggers: triggers.map((t, i) => ({
      id: t.id,
      createdAt: t.createdAt,
      isEmailTrigger: t.isEmailTrigger,
      destination: t.isEmailTrigger ? t.emails : t.postURL,
      isDestinationBlocked: !t.isEmailTrigger && !isWebhookURLAllowed(t.postURL),
      disabledAt: t.disabledAt,
      buttonName: t.paybutton.name,
      owner: { ...t.paybutton.user, email: emails.get(t.paybutton.user.id) },
      lastRun: lastRuns[i]
    }))
  }
}

function chunk<T> (items: T[]): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += UPDATE_CHUNK_SIZE) chunks.push(items.slice(i, i + UPDATE_CHUNK_SIZE))
  return chunks
}

/**
 * Disables or re-enables triggers, or every current and future trigger of the
 * accounts that own them. Returns how many triggers or accounts changed.
 */
export async function updateAdminTriggers (adminId: string, input: AdminTriggersUpdateInput): Promise<number> {
  const { action, target } = input
  const where = 'triggerIds' in input
    ? { id: { in: input.triggerIds }, deletedAt: null }
    : await buildWhere(input.filters)
  const triggers = await prisma.paybuttonTrigger.findMany({
    where,
    select: { id: true, paybutton: { select: { providerUserId: true } } }
  })
  // The admin confirmed a number of triggers, so don't touch any other ones
  if ('expectedCount' in input && triggers.length !== input.expectedCount) {
    throw new Error(RESPONSE_MESSAGES.TRIGGERS_CHANGED_409.message)
  }

  const now = new Date()
  const disabling = action === 'disable'
  const updates = target === 'accounts'
    ? chunk([...new Set(triggers.map(t => t.paybutton.providerUserId))]).map(ids => // eslint-disable-line @typescript-eslint/promise-function-async
      prisma.userProfile.updateMany({
        where: { id: { in: ids }, triggersDisabledAt: disabling ? null : { not: null } },
        data: { triggersDisabledAt: disabling ? now : null }
      }))
    : chunk(triggers.map(t => t.id)).map(ids => // eslint-disable-line @typescript-eslint/promise-function-async
      prisma.paybuttonTrigger.updateMany({
        where: { id: { in: ids }, disabledAt: disabling ? null : { not: null } },
        data: { disabledAt: disabling ? now : null }
      }))
  const count = (await prisma.$transaction(updates)).reduce((sum, result) => sum + result.count, 0)
  log.security('admin.triggers.update', `Admin ${action}d ${count} ${target}`, {
    userId: adminId,
    action,
    target,
    count
  }, 'info')
  return count
}
