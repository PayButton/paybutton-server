import { FormEvent, useCallback, useEffect, useState } from 'react'
import moment from 'moment'
import type { AdminTrigger } from 'services/adminTriggerService'
import type { AdminTriggerFilters, AdminTriggerSort, AdminTriggersUpdateInput } from 'utils/validators'
import style from './admin.module.css'
import SortableTh, { SortState } from './SortableTh'
import type { TabBadge } from './Tabs'
import { requestJSON } from './requestJSON'
import { useRouter } from 'next/router'

const PAGE_SIZE = 25

const INITIAL_FILTERS: AdminTriggerFilters = {
  status: 'active',
  type: 'all',
  searchField: 'owner',
  search: '',
  onlyBlockedDestinations: false
}

// What comes from the API, where dates are strings
type Trigger = Omit<AdminTrigger, 'createdAt' | 'disabledAt' | 'owner' | 'lastRun'> & {
  createdAt: string
  disabledAt: string | null
  owner: Omit<AdminTrigger['owner'], 'triggersDisabledAt'> & { triggersDisabledAt: string | null }
  lastRun: { createdAt: string, isError: boolean, errorMessage?: string } | null
}

interface Results {
  // The filters these results are for: bulk actions must use the ones whose
  // results the admin is looking at, not ones that are still loading.
  filters: AdminTriggerFilters
  triggers: Trigger[]
  totalCount: number
}

const SEARCH_FIELDS: Record<AdminTriggerFilters['searchField'], { name: string, hint: string }> = {
  owner: { name: 'Owner', hint: 'Email, email domain or user ID' },
  button: { name: 'Button', hint: 'Part of the button name, or its full ID or link' },
  destination: { name: 'Target URL or email', hint: 'Any part of the webhook URL or recipient email' }
}

type Action = AdminTriggersUpdateInput['action']
type Target = AdminTriggersUpdateInput['target']

const plural = (n: number, noun: string): string => `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`

function Status ({ trigger }: { trigger: Trigger }): JSX.Element {
  if (trigger.owner.triggersDisabledAt !== null) return <span className={style.sync_error}>Account blocked</span>
  if (trigger.disabledAt !== null) return <span className={style.sync_error}>Disabled</span>
  return <span className={style.sync_ok}>Active</span>
}

const COLUMNS: Array<{ key: AdminTriggerSort['sortBy'], title: string }> = [
  { key: 'createdAt', title: 'Created' },
  { key: 'owner', title: 'Owner' },
  { key: 'button', title: 'Button' },
  { key: 'destination', title: 'Target' },
  { key: 'lastRun', title: 'Last run' },
  { key: 'status', title: 'Status' }
]

interface IProps {
  onBadge: (badge: TabBadge | undefined) => void
}

export default function PaymentTriggers ({ onBadge }: IProps): JSX.Element {
  const [filters, setFilters] = useState(INITIAL_FILTERS)
  const [sort, setSort] = useState<SortState<AdminTriggerSort['sortBy']>>({ key: 'createdAt', desc: true })
  const [searchInput, setSearchInput] = useState('')
  const [page, setPage] = useState(0)
  const [refreshCount, setRefreshCount] = useState(0)
  const [results, setResults] = useState<Results | undefined>()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setSelectedIds([])
    const params = new URLSearchParams({
      ...filters,
      onlyBlockedDestinations: String(filters.onlyBlockedDestinations),
      sortBy: sort.key,
      sortDesc: String(sort.desc),
      page: String(page),
      pageSize: String(PAGE_SIZE)
    })
    void (async () => {
      try {
        const json = await requestJSON(`/api/admin/triggers?${params.toString()}`)
        if (cancelled) return
        const lastPage = Math.max(0, Math.ceil(json.totalCount / PAGE_SIZE) - 1)
        // The last page can disappear after an action
        if (page > lastPage) {
          setPage(lastPage)
          return
        }
        setResults({ ...json, filters })
        setLoading(false)
      } catch (err: any) {
        if (cancelled) return
        setResults(undefined)
        setError(`Failed to load triggers: ${err.message as string}`)
        setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [filters, sort, page, refreshCount])

  // The page of a user links here to show its triggers, whatever their status
  const router = useRouter()
  const { owner } = router.query
  useEffect(() => {
    if (typeof owner !== 'string' || owner === '') return
    setSearchInput(owner)
    setPage(0)
    setFilters({ ...INITIAL_FILTERS, status: 'all', search: owner })
  }, [owner])

  const updateFilters = useCallback((changes: Partial<AdminTriggerFilters>): void => {
    setError('')
    setMessage('')
    setPage(0)
    setFilters(current => ({ ...current, ...changes }))
  }, [])

  const update = async (input: AdminTriggersUpdateInput, confirmation: string): Promise<void> => {
    if (!window.confirm(confirmation)) return
    setUpdating(true)
    setError('')
    setMessage('')
    try {
      const { count } = await requestJSON('/api/admin/triggers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      })
      const verb = input.target === 'triggers'
        ? (input.action === 'disable' ? 'disabled' : 'enabled')
        : (input.action === 'disable' ? 'blocked' : 'unblocked')
      setMessage(`${plural(count, input.target === 'triggers' ? 'trigger' : 'account')} ${verb}.`)
    } catch (err: any) {
      setError(`Update failed: ${err.message as string}`)
    } finally {
      setUpdating(false)
      setRefreshCount(n => n + 1)
    }
  }

  const describe = (action: Action, target: Target, triggers: string): string => {
    if (target === 'triggers') return `${action === 'disable' ? 'Disable' : 'Enable'} ${triggers}?`
    return action === 'disable'
      ? `Block the accounts that own ${triggers}?\n\nAll of their triggers will stop, and they won't be able to create new ones.`
      : `Unblock the accounts that own ${triggers}?\n\nTheir triggers that weren't disabled individually will run again.`
  }

  const updateSelected = (action: Action, target: Target): void => {
    void update({ action, target, triggerIds: selectedIds }, describe(action, target, plural(selectedIds.length, 'selected trigger')))
  }

  const updateMatching = (action: Action, target: Target): void => {
    if (results === undefined) return
    const { totalCount: expectedCount, filters } = results
    void update(
      { action, target, filters, expectedCount },
      describe(action, target, `all ${plural(expectedCount, 'trigger')} matching the current filters, on every page`)
    )
  }

  const onSearch = (e: FormEvent): void => {
    e.preventDefault()
    updateFilters({ search: searchInput.trim() })
  }

  const triggers = results?.triggers ?? []
  const totalCount = results?.totalCount ?? 0
  useEffect(() => {
    onBadge(results === undefined ? undefined : { text: results.totalCount.toLocaleString(), title: 'Triggers matching the current filters' })
  }, [results?.totalCount])
  const pageCount = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const busy = loading || updating
  // A typed search that wasn't submitted would make bulk actions affect more triggers than expected
  const searchPending = searchInput.trim() !== filters.search
  const allSelected = triggers.length > 0 && selectedIds.length === triggers.length

  const actionButtons = (disabled: boolean, onAction: (action: Action, target: Target) => void): JSX.Element => <>
    <button type="button" disabled={disabled} onClick={() => onAction('disable', 'triggers')}>Disable triggers</button>
    <button type="button" disabled={disabled} onClick={() => onAction('enable', 'triggers')}>Enable triggers</button>
    <button type="button" disabled={disabled} onClick={() => onAction('disable', 'accounts')}>Block accounts</button>
    <button type="button" disabled={disabled} onClick={() => onAction('enable', 'accounts')}>Unblock accounts</button>
  </>

  return <>
    <p className={style.sync_meta}>
      Disabling a trigger stops it, and its owner can&apos;t edit or delete it. Blocking an account stops all of its triggers and prevents new ones.
    </p>
    <form className={style.trigger_filters} onSubmit={onSearch}>
      <label>Status
        <select value={filters.status} onChange={e => updateFilters({ status: e.target.value as AdminTriggerFilters['status'] })}>
          <option value="active">Active</option>
          <option value="disabled">Disabled or blocked</option>
          <option value="all">All</option>
        </select>
      </label>
      <label>Type
        <select value={filters.type} onChange={e => updateFilters({ type: e.target.value as AdminTriggerFilters['type'] })}>
          <option value="all">All</option>
          <option value="webhook">Webhook</option>
          <option value="email">Email</option>
        </select>
      </label>
      <label>Search by
        <select value={filters.searchField} onChange={e => updateFilters({ searchField: e.target.value as AdminTriggerFilters['searchField'] })}>
          {Object.entries(SEARCH_FIELDS).map(([value, { name }]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      <label className={style.trigger_search}>
        {SEARCH_FIELDS[filters.searchField].hint}
        <input type="search" value={searchInput} onChange={e => setSearchInput(e.target.value)} />
      </label>
      <button type="submit" className="button_main button_small">Search</button>
      <label className={style.trigger_checkbox}>
        <input
          type="checkbox"
          checked={filters.onlyBlockedDestinations}
          onChange={e => updateFilters({ onlyBlockedDestinations: e.target.checked })}
        />
        Only webhooks to internal or invalid URLs
      </label>
    </form>

    {error !== '' && <p role="alert" className={style.sync_error}>{error}</p>}
    {message !== '' && <p role="status" className={style.sync_ok}>{message}</p>}

    <div className={style.trigger_actions}>
      <span>{selectedIds.length.toLocaleString()} selected:</span>
      {actionButtons(busy || selectedIds.length === 0, updateSelected)}
    </div>
    <div className={style.trigger_actions}>
      <span>All {totalCount.toLocaleString()} matching:</span>
      {actionButtons(busy || searchPending || totalCount === 0, updateMatching)}
    </div>

    <div className={`paybutton-table-ctn ${style.trigger_table}`} aria-busy={busy}>
      <table>
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                aria-label="Select all triggers on this page"
                checked={allSelected}
                disabled={busy || triggers.length === 0}
                onChange={() => setSelectedIds(allSelected ? [] : triggers.map(t => t.id))}
              />
            </th>
            {COLUMNS.map(({ key, title }) => (
              <SortableTh key={key} sortKey={key} sort={sort} onSort={sort => { setPage(0); setSort(sort) }}>{title}</SortableTh>
            ))}
          </tr>
        </thead>
        <tbody>
          {triggers.map(t => (
            <tr key={t.id}>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Select trigger to ${t.destination}`}
                  checked={selectedIds.includes(t.id)}
                  disabled={busy}
                  onChange={() => setSelectedIds(ids => ids.includes(t.id) ? ids.filter(id => id !== t.id) : [...ids, t.id])}
                />
              </td>
              <td title={new Date(t.createdAt).toLocaleString()}>{moment(t.createdAt).fromNow()}</td>
              <td className={style.trigger_text}>{t.owner.email ?? t.owner.id}</td>
              <td className={style.trigger_text}>{t.buttonName}</td>
              <td className={style.trigger_text}>
                <div className={style.sync_meta}>
                  {t.isEmailTrigger ? 'Email' : 'Webhook'}
                  {t.isDestinationBlocked && <span className={style.sync_error}> · not allowed</span>}
                </div>
                {t.destination}
              </td>
              <td className={style.trigger_text}>
                {t.lastRun === null
                  ? 'Never'
                  : <>
                    {moment(t.lastRun.createdAt).fromNow()}
                    <div className={t.lastRun.isError ? style.sync_error : style.sync_ok}>
                      {t.lastRun.isError ? t.lastRun.errorMessage ?? 'Failed' : 'Succeeded'}
                    </div>
                  </>}
              </td>
              <td><Status trigger={t} /></td>
            </tr>
          ))}
          {triggers.length === 0 && <tr><td colSpan={7}>{loading ? 'Loading…' : 'No triggers match these filters.'}</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="table-navigation-ctn">
      <button type="button" aria-label="Previous page" disabled={busy || page === 0} onClick={() => setPage(page - 1)}>{'<'}</button>
      <div className="pageof-table">Page {page + 1} of {pageCount.toLocaleString()}</div>
      <button type="button" aria-label="Next page" disabled={busy || page + 1 >= pageCount} onClick={() => setPage(page + 1)}>{'>'}</button>
    </div>
  </>
}
