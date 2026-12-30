import { FormEvent, useEffect, useState } from 'react'
import Link from 'next/link'
import moment from 'moment'
import type { AdminUserListItem } from 'services/adminUserService'
import type { AdminUserFilters, AdminUserSort } from 'utils/validators'
import style from './admin.module.css'
import SortableTh, { SortState } from './SortableTh'
import type { TabBadge } from './Tabs'
import { requestJSON } from './requestJSON'

const PAGE_SIZE = 25

const INITIAL_FILTERS: AdminUserFilters = { plan: 'all', status: 'all', search: '' }

// What comes from the API, where dates are strings
export type Dated<T> = {
  [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K]
}
type User = Dated<AdminUserListItem>

export const isPro = (proUntil: string | null): boolean => proUntil !== null && new Date(proUntil).getTime() > Date.now()

export function Plan ({ proUntil }: { proUntil: string | null }): JSX.Element {
  if (proUntil === null) return <>Free</>
  const date = new Date(proUntil).toLocaleDateString()
  return isPro(proUntil)
    ? <><span className={style.chip_pro}>Pro</span><div className={style.sync_meta}>until {date}</div></>
    : <>Free<div className={style.sync_meta}>Pro expired {date}</div></>
}

function Triggers ({ user }: { user: User }): JSX.Element {
  if (user.triggersDisabledAt !== null) return <span className={style.sync_error}>Blocked</span>
  if (user.activeTriggerCount === 0) return <span className={style.sync_meta}>None</span>
  return <span className={style.sync_ok}>{user.activeTriggerCount.toLocaleString()} active</span>
}

interface IProps {
  onBadge: (badge: TabBadge | undefined) => void
}

export default function RegisteredUsers ({ onBadge }: IProps): JSX.Element {
  const [filters, setFilters] = useState(INITIAL_FILTERS)
  const [sort, setSort] = useState<SortState<AdminUserSort['sortBy']>>({ key: 'registered', desc: true })
  const [searchInput, setSearchInput] = useState('')
  const [page, setPage] = useState(0)
  const [results, setResults] = useState<{ users: User[], totalCount: number } | undefined>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    const params = new URLSearchParams({
      ...filters,
      sortBy: sort.key,
      sortDesc: String(sort.desc),
      page: String(page),
      pageSize: String(PAGE_SIZE)
    })
    void (async () => {
      try {
        const json = await requestJSON(`/api/admin/users?${params.toString()}`)
        if (cancelled) return
        setResults(json)
      } catch (err: any) {
        if (cancelled) return
        setResults(undefined)
        setError(`Failed to load users: ${err.message as string}`)
      }
      setLoading(false)
    })()
    return () => { cancelled = true }
  }, [filters, sort, page])

  const updateFilters = (changes: Partial<AdminUserFilters>): void => {
    setPage(0)
    setFilters(current => ({ ...current, ...changes }))
  }

  const onSearch = (e: FormEvent): void => {
    e.preventDefault()
    updateFilters({ search: searchInput.trim() })
  }

  const users = results?.users ?? []
  const totalCount = results?.totalCount ?? 0
  const filtered = filters.plan !== 'all' || filters.status !== 'all' || filters.search !== ''
  useEffect(() => {
    onBadge(results === undefined
      ? undefined
      : { text: results.totalCount.toLocaleString(), title: filtered ? 'Users matching the current filters' : undefined })
  }, [results?.totalCount, filtered])
  const pageCount = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const onSort = (sort: SortState<AdminUserSort['sortBy']>): void => {
    setPage(0)
    setSort(sort)
  }

  return <>
    <form className={style.trigger_filters} onSubmit={onSearch}>
      <label className={style.trigger_search}>
        Email, email domain, user ID, organization or address
        <input type="search" value={searchInput} onChange={e => setSearchInput(e.target.value)} />
      </label>
      <button type="submit" className="button_main button_small">Search</button>
      <label>Plan
        <select value={filters.plan} onChange={e => updateFilters({ plan: e.target.value as AdminUserFilters['plan'] })}>
          <option value="all">All plans</option>
          <option value="pro">Pro</option>
          <option value="free">Free</option>
          <option value="expired">Pro expired</option>
        </select>
      </label>
      <label>Status
        <select value={filters.status} onChange={e => updateFilters({ status: e.target.value as AdminUserFilters['status'] })}>
          <option value="all">Any status</option>
          <option value="triggersBlocked">Triggers blocked</option>
          <option value="suspended">Suspended</option>
          <option value="admin">Admins</option>
        </select>
      </label>
    </form>

    {error !== '' && <p role="alert" className={style.sync_error}>{error}</p>}

    <div className={`paybutton-table-ctn ${style.trigger_table}`} aria-busy={loading}>
      <table>
        <thead>
          <tr>
            <th>User</th>
            <SortableTh sortKey="registered" sort={sort} onSort={onSort}>Registered</SortableTh>
            <SortableTh sortKey="plan" sort={sort} onSort={onSort}>Plan</SortableTh>
            <SortableTh sortKey="buttons" sort={sort} onSort={onSort}>Buttons</SortableTh>
            <th>Payments</th>
            <th>Triggers</th>
            <th><span className={style.visually_hidden}>Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {users.map(user => (
            <tr key={user.id}>
              <td className={style.trigger_text}>
                {user.email ?? <span className={style.address_cell}>{user.id}</span>}
                {user.isAdmin && <> <span className={style.chip_admin}>Admin</span></>}
                {user.suspendedAt !== null && <> <span className={style.chip_danger}>Suspended</span></>}
                <div className={style.sync_meta}>
                  {user.email === undefined ? 'No sign-in record' : user.organizationName ?? 'No organization'}
                </div>
              </td>
              <td title={new Date(user.createdAt).toLocaleString()}>{moment(user.createdAt).fromNow()}</td>
              <td><Plan proUntil={user.proUntil} /></td>
              <td>{user.buttonCount.toLocaleString()}</td>
              <td>{user.paymentCount.toLocaleString()}</td>
              <td><Triggers user={user} /></td>
              <td><Link href={`/admin/users/${encodeURIComponent(user.id)}`} className={style.userEmail}>Manage</Link></td>
            </tr>
          ))}
          {users.length === 0 && <tr><td colSpan={7}>{loading ? 'Loading…' : 'No users match these filters.'}</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="table-navigation-ctn">
      <button type="button" aria-label="Previous page" disabled={loading || page === 0} onClick={() => setPage(page - 1)}>{'<'}</button>
      <div className="pageof-table">Page {page + 1} of {pageCount.toLocaleString()}</div>
      <button type="button" aria-label="Next page" disabled={loading || page + 1 >= pageCount} onClick={() => setPage(page + 1)}>{'>'}</button>
    </div>
  </>
}
