import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import moment from 'moment'
import type { AdminUserDetails } from 'services/adminUserService'
import type { TriggerCreditsUsage } from 'services/userService'
import type { AdminUserUpdateInput } from 'utils/validators'
import Loading from 'components/Loading'
import style from './admin.module.css'
import { Dated, isPro, Plan } from './RegisteredUsers'
import { requestJSON } from './requestJSON'

type User = Omit<Dated<AdminUserDetails>, 'lastTriggerRun' | 'buttons' | 'history'> & {
  lastTriggerRun: Dated<NonNullable<AdminUserDetails['lastTriggerRun']>> | null
  buttons: Array<Dated<AdminUserDetails['buttons'][number]>>
  history: Array<Dated<AdminUserDetails['history'][number]>>
}

// What the API takes, where dates are strings
type Update = Exclude<AdminUserUpdateInput, { action: 'setProUntil' }> | { action: 'setProUntil', proUntil: string | null }

const formatDateTime = (date: string): string => new Date(date).toLocaleString()

// For the date input, which takes and gives a day in the timezone of the browser
const toDateInput = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const credits = ({ limit, remaining }: TriggerCreditsUsage): string =>
  limit === undefined ? 'Unlimited' : `${remaining.toLocaleString()} of ${limit.toLocaleString()} left today`

interface IProps {
  userId: string
  adminId: string
}

export default function ManageUser ({ userId, adminId }: IProps): JSX.Element {
  const router = useRouter()
  const [user, setUser] = useState<User | undefined>()
  const [proUntilInput, setProUntilInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const load = useCallback(async (): Promise<void> => {
    try {
      const json: User = await requestJSON(`/api/admin/users/${encodeURIComponent(userId)}`)
      setUser(json)
      setProUntilInput(isPro(json.proUntil) ? toDateInput(new Date(json.proUntil as string)) : '')
    } catch (err: any) {
      setError(`Failed to load the user: ${err.message as string}`)
    }
  }, [userId])

  useEffect(() => { void load() }, [load])

  // `confirmation` is null when the admin already confirmed in another way
  const update = async (input: Update, confirmation: string | null): Promise<void> => {
    if (confirmation !== null && !window.confirm(confirmation)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { description } = await requestJSON(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      })
      if (input.action === 'delete') {
        await router.push('/admin?tab=users')
        return
      }
      setMessage(`${description as string}.`)
    } catch (err: any) {
      setError(`Update failed: ${err.message as string}`)
    }
    await load()
    setBusy(false)
  }

  if (user === undefined) {
    return <>
      <Link href="/admin?tab=users" className={style.userEmail}>← Registered Users</Link>
      {error !== '' ? <p role="alert" className={style.sync_error}>{error}</p> : <Loading />}
    </>
  }

  const name = user.email ?? user.id
  const pro = isPro(user.proUntil)
  const isSelf = user.id === adminId
  const hasSignIn = user.email !== undefined
  const blocked = user.triggersDisabledAt !== null
  const suspended = user.suspendedAt !== null

  const extendPro = (months: number): void => {
    // Added to what is left of the current Pro, as a purchase would
    const until = moment(pro ? user.proUntil : undefined).add(months, 'months')
    void update(
      { action: 'setProUntil', proUntil: until.toISOString() },
      `Give ${name} Pro until ${until.toDate().toLocaleDateString()}?`
    )
  }

  const saveProUntil = (): void => {
    // Pro lasts through the chosen day
    const until = moment(proUntilInput, 'YYYY-MM-DD').endOf('day')
    void update(
      { action: 'setProUntil', proUntil: until.toISOString() },
      `Set Pro of ${name} to end on ${until.toDate().toLocaleDateString()}?`
    )
  }

  const deleteAccount = (): void => {
    const typed = window.prompt(
      `Delete the account of ${name}?\n\n` +
      'This permanently removes its sign-in, buttons, wallets, payment triggers and their logs, and invoices' +
      `${user.organization?.isCreator === true ? `, and the organization "${user.organization.name}"` : ''}. ` +
      'Its payment history will no longer be visible to anyone. This can\'t be undone.\n\n' +
      `Type ${name} to confirm.`
    )
    if (typed === null) return
    if (typed.trim() !== name) {
      setError('The account was not deleted: what was typed did not match.')
      return
    }
    void update({ action: 'delete' }, null)
  }

  return <>
    <Link href="/admin?tab=users" className={style.userEmail}>← Registered Users</Link>
    <div className={style.user_header}>
      <div>
        <h2>{name}</h2>
        <div className={style.user_chips}>
          {pro && <span className={style.chip_pro}>Pro</span>}
          {user.isAdmin && <span className={style.chip_admin}>Admin</span>}
          {suspended && <span className={style.chip_danger}>Suspended</span>}
          {blocked && <span className={style.chip_danger}>Triggers blocked</span>}
          {!hasSignIn && <span className={style.chip_danger}>No sign-in record</span>}
          {hasSignIn && <span className={style.address_cell}>{user.id}</span>}
        </div>
      </div>
      {hasSignIn && (
        <a
          target="_blank"
          rel="noopener noreferrer"
          href={`/api/auth/dashboard/?userid=${encodeURIComponent(user.id)}&recipeId=emailpassword`}
          className="button_main button_small"
        >
          Open in Supertokens
        </a>
      )}
    </div>

    {error !== '' && <p role="alert" className={style.sync_error}>{error}</p>}
    {message !== '' && <p role="status" className={style.sync_ok}>{message}</p>}

    <div className={style.user_cards}>
      <div className={style.user_card}>
        <h4>Account</h4>
        <dl>
          <dt>Registered</dt>
          <dd>{formatDateTime(user.createdAt)} ({moment(user.createdAt).fromNow()})</dd>
          <dt>Email</dt>
          <dd>
            {!hasSignIn
              ? 'Unknown'
              : <>{user.email}, {user.emailVerified === true ? 'verified' : <span className={style.sync_error}>not verified</span>}</>}
          </dd>
          <dt>Organization</dt>
          <dd>
            {user.organization === null
              ? 'None'
              : `${user.organization.name}, ${user.organization.memberCount.toLocaleString()} member${user.organization.memberCount === 1 ? '' : 's'}${user.organization.isCreator ? ', creator' : ''}`}
          </dd>
          <dt>Timezone</dt>
          <dd>{user.preferredTimezone === '' ? 'Not set' : user.preferredTimezone}</dd>
        </dl>
        <div className={style.user_actions}>
          <button
            type="button"
            disabled={busy || !hasSignIn}
            onClick={() => { void update({ action: 'sendPasswordReset' }, `Email a password reset link to ${name}?`) }}
          >
            Send password reset
          </button>
          <button
            type="button"
            disabled={busy || !hasSignIn || user.emailVerified === true}
            onClick={() => { void update({ action: 'sendVerificationEmail' }, `Email a new verification link to ${name}?`) }}
          >
            Resend verification email
          </button>
          <button
            type="button"
            disabled={busy || !hasSignIn}
            onClick={() => { void update({ action: 'revokeSessions' }, `Sign ${name} out of every device?`) }}
          >
            Sign out everywhere
          </button>
        </div>
      </div>

      <div className={style.user_card}>
        <h4>Plan</h4>
        <dl>
          <dt>Current plan</dt>
          <dd><Plan proUntil={user.proUntil} /></dd>
          <dt>Daily emails</dt>
          <dd>{user.credits.email.limit?.toLocaleString() ?? 'Unlimited'}</dd>
          <dt>Daily POSTs</dt>
          <dd>{user.credits.post.limit?.toLocaleString() ?? 'Unlimited'}</dd>
        </dl>
        <div className={style.user_actions}>
          <button type="button" disabled={busy} onClick={() => extendPro(1)}>+1 month</button>
          <button type="button" disabled={busy} onClick={() => extendPro(12)}>+1 year</button>
          <label>Pro until
            <input
              type="date"
              value={proUntilInput}
              min={toDateInput(new Date())}
              onChange={e => setProUntilInput(e.target.value)}
            />
          </label>
          <button type="button" className={style.action_primary} disabled={busy || proUntilInput === ''} onClick={saveProUntil}>
            Save date
          </button>
          <button
            type="button"
            className={style.action_danger}
            disabled={busy || !pro}
            onClick={() => { void update({ action: 'setProUntil', proUntil: null }, `End Pro of ${name} now?`) }}
          >
            End Pro now
          </button>
        </div>
      </div>

      <div className={style.user_card}>
        <h4>Payment triggers</h4>
        <dl>
          <dt>Status</dt>
          <dd>
            {blocked
              ? <span className={style.sync_error}>Blocked since {formatDateTime(user.triggersDisabledAt as string)}</span>
              : <><span className={style.sync_ok}>Running</span>, {user.activeTriggerCount.toLocaleString()} active</>}
          </dd>
          <dt>Email credits</dt>
          <dd>{credits(user.credits.email)}</dd>
          <dt>POST credits</dt>
          <dd>{credits(user.credits.post)}</dd>
          <dt>Last run</dt>
          <dd>
            {user.lastTriggerRun === null
              ? 'Never'
              : <>
                {moment(user.lastTriggerRun.createdAt).fromNow()}, {user.lastTriggerRun.actionType === 'SendEmail' ? 'email' : 'POST'}{' '}
                <span className={user.lastTriggerRun.isError ? style.sync_error : style.sync_ok}>
                  {user.lastTriggerRun.isError ? 'failed' : 'succeeded'}
                </span>
              </>}
          </dd>
        </dl>
        <div className={style.user_actions}>
          <button
            type="button"
            disabled={busy}
            onClick={() => { void update({ action: 'refillTriggerCredits' }, `Refill today's trigger credits of ${name}?`) }}
          >
            Refill credits now
          </button>
          <Link href={{ pathname: '/admin', query: { tab: 'triggers', owner: user.id } }}>View this user&apos;s triggers</Link>
          {blocked
            ? <button
                type="button"
                disabled={busy}
                onClick={() => { void update({ action: 'setTriggersBlocked', value: false }, `Unblock the triggers of ${name}?\n\nThe ones that weren't disabled individually will run again.`) }}
              >
                Unblock triggers
              </button>
            : <button
                type="button"
                className={style.action_danger}
                disabled={busy}
                onClick={() => { void update({ action: 'setTriggersBlocked', value: true }, `Block every trigger of ${name}?\n\nAll of them will stop, and no new ones can be created.`) }}
              >
                Block all triggers
              </button>}
        </div>
      </div>

      <div className={style.user_card}>
        <h4>Access</h4>
        <dl>
          <dt>Role</dt>
          <dd>{user.isAdmin ? 'Admin' : 'User'}</dd>
          <dt>Sign-in</dt>
          <dd>
            {suspended
              ? <span className={style.sync_error}>Suspended since {formatDateTime(user.suspendedAt as string)}</span>
              : 'Allowed'}
          </dd>
        </dl>
        <p className={style.sync_meta}>
          {isSelf
            ? 'This is your own account: its role and access can only be changed by another admin.'
            : user.isAdmin
              ? 'An admin can\'t be suspended or deleted: remove the admin role first.'
              : 'Suspending stops sign-in and API access, but the buttons keep receiving payments and the triggers keep running.'}
        </p>
        <div className={style.user_actions}>
          <button
            type="button"
            disabled={busy || isSelf}
            onClick={() => {
              void update(
                { action: 'setAdmin', value: !user.isAdmin },
                user.isAdmin ? `Remove the admin role from ${name}?` : `Make ${name} an admin?\n\nThey will be able to manage every account.`
              )
            }}
          >
            {user.isAdmin ? 'Remove admin role' : 'Make admin'}
          </button>
          {suspended
            ? <button
                type="button"
                disabled={busy}
                onClick={() => { void update({ action: 'setSuspended', value: false }, `Let ${name} sign in again?`) }}
              >
                Lift suspension
              </button>
            : <button
                type="button"
                className={style.action_danger}
                disabled={busy || isSelf || user.isAdmin}
                onClick={() => { void update({ action: 'setSuspended', value: true }, `Suspend ${name}?\n\nThey will be signed out and won't be able to sign in.`) }}
              >
                Suspend account
              </button>}
          <button type="button" className={style.action_delete} disabled={busy || isSelf || user.isAdmin} onClick={deleteAccount}>
            Delete account…
          </button>
        </div>
      </div>
    </div>

    <div className={style.user_section}>
      <h4>Buttons</h4>
      <p className={style.sync_meta}>
        {user.buttonCount.toLocaleString()} buttons, {user.walletCount.toLocaleString()} wallets, {user.addressCount.toLocaleString()} addresses, {user.paymentCount.toLocaleString()} payments.
        {user.buttons.length < user.buttonCount && ` Showing the newest ${user.buttons.length.toLocaleString()}.`}
      </p>
      <div className={`paybutton-table-ctn ${style.trigger_table}`}>
        <table>
          <thead>
            <tr><th>Button</th><th>Addresses</th><th>Triggers</th><th>Created</th></tr>
          </thead>
          <tbody>
            {user.buttons.map(button => (
              <tr key={button.id}>
                <td className={style.trigger_text}>{button.name}</td>
                <td>{button.addressCount.toLocaleString()}</td>
                <td>{button.triggers.length === 0 ? <span className={style.sync_meta}>None</span> : button.triggers.join(', ')}</td>
                <td>{formatDateTime(button.createdAt)}</td>
              </tr>
            ))}
            {user.buttons.length === 0 && <tr><td colSpan={4}>This account has no buttons.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>

    <div className={style.user_section}>
      <h4>Admin history</h4>
      <div className={`paybutton-table-ctn ${style.trigger_table}`}>
        <table>
          <thead>
            <tr><th>When</th><th>Admin</th><th>Change</th></tr>
          </thead>
          <tbody>
            {user.history.map(entry => (
              <tr key={entry.id}>
                <td>{formatDateTime(entry.createdAt)}</td>
                <td className={style.trigger_text}>{entry.admin}</td>
                <td>{entry.description}</td>
              </tr>
            ))}
            {user.history.length === 0 && <tr><td colSpan={3}>No admin has changed this account.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  </>
}
