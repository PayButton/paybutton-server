import React, { useEffect, useMemo, useState } from 'react'
import supertokensNode from 'supertokens-node'
import * as SuperTokensConfig from '../../config/backendConfig'
import Session from 'supertokens-node/recipe/session'
import { GetServerSideProps } from 'next'
import Page from 'components/Page'
import style from './admin.module.css'
import { fetchUserWithSupertokens, isUserAdmin, UserWithSupertokens } from 'services/userService'
import { useRouter } from 'next/router'
import RegisteredUsers from 'components/Admin/RegisteredUsers'
import { removeUnserializableFields } from 'utils'
import { multiBlockchainClient } from 'services/chronikService'
import { MainNetworkSlugsType } from 'constants/index'
import SubscribedAddresses from 'components/Admin/SubscribedAddresses'
import ChronikURLs from 'components/Admin/ChronikURLs'
import SyncStatus from 'components/Admin/SyncStatus'
import PaymentTriggers from 'components/Admin/PaymentTriggers'
import Tabs, { TabBadge } from 'components/Admin/Tabs'
import adminStyle from 'components/Admin/admin.module.css'

export const getServerSideProps: GetServerSideProps = async (context) => {
  // this runs on the backend, so we must call init on supertokens-node SDK
  supertokensNode.init(SuperTokensConfig.backendConfig())
  let session
  try {
    session = await Session.getSession(context.req, context.res)
  } catch (err: any) {
    if (err.type === Session.Error.TRY_REFRESH_TOKEN) {
      return { props: { fromSupertokens: 'needs-refresh' } }
    } else if (err.type === Session.Error.UNAUTHORISED) {
      return { props: {} }
    } else {
      throw err
    }
  }
  if (session === undefined) return
  const userId = session?.getUserId()
  const user = await fetchUserWithSupertokens(userId)
  removeUnserializableFields(user.userProfile)
  const chronikUrls = multiBlockchainClient.getUrls()

  const isAdmin = await isUserAdmin(userId)
  return {
    props: {
      userId,
      user,
      isAdmin,
      chronikUrls
    }
  }
}

interface IProps {
  userId: string
  isAdmin: boolean
  user: supertokensNode.User | undefined
  chronikUrls: Record<MainNetworkSlugsType, string[]>

}

const TAB_IDS = ['sync', 'triggers', 'addresses', 'users', 'chronik'] as const
type TabId = typeof TAB_IDS[number]

export default function Admin ({ user, isAdmin, chronikUrls }: IProps): JSX.Element {
  const router = useRouter()
  const [users, setUsers] = useState<UserWithSupertokens[] | undefined>()
  const [badges, setBadges] = useState<Partial<Record<TabId, TabBadge>>>({})

  useEffect(() => {
    if (user === null || !isAdmin) {
      void router.push('/dashboard')
    }
  }, [user, isAdmin])

  useEffect(() => {
    void (async () => {
      setUsers(await (await fetch('/api/users')).json())
    })()
  }, [])

  // Stable, as the sections report their badge from effects
  const onBadge = useMemo(() => {
    const setters: Partial<Record<TabId, (badge: TabBadge | undefined) => void>> = {}
    for (const id of TAB_IDS) setters[id] = badge => setBadges(current => ({ ...current, [id]: badge }))
    return setters as Record<TabId, (badge: TabBadge | undefined) => void>
  }, [])

  if (user !== null && isAdmin) {
    const activeTab = TAB_IDS.find(id => id === router.query.tab) ?? 'sync'
    // The tab is in the URL so that a reload or a shared link opens the same section
    const setActiveTab = (tab: string): void => {
      void router.replace({ pathname: router.pathname, query: { tab } }, undefined, { shallow: true })
    }
    const tabs = [
      { id: 'sync', title: 'Sync Status', badge: badges.sync, content: <SyncStatus onBadge={onBadge.sync}/> },
      { id: 'triggers', title: 'Payment Triggers', badge: badges.triggers, content: <PaymentTriggers onBadge={onBadge.triggers}/> },
      { id: 'addresses', title: 'Subscribed Addresses', badge: badges.addresses, content: <SubscribedAddresses onBadge={onBadge.addresses}/> },
      {
        id: 'users',
        title: 'Registered Users',
        badge: users === undefined ? undefined : { text: users.length.toLocaleString() },
        content: <RegisteredUsers users={users}/>
      },
      {
        id: 'chronik',
        title: 'Chronik URLs',
        badge: { text: Object.values(chronikUrls).flat().length.toLocaleString() },
        content: <ChronikURLs chronikUrls={chronikUrls}/>
      }
    ]
    return (
      <div className={adminStyle.tables}>
        <div className={style.admin_header}>
          <h2>Admin Dashboard</h2>
          <a
            target="_blank"
            rel="noopener noreferrer"
            href="/api/auth/dashboard"
            className="button_main button_small"
          >
            Go to Supertokens Admin Dashboard
          </a>
        </div>
        <Tabs tabs={tabs} activeId={activeTab} onChange={setActiveTab}/>
      </div>
    )
  } else {
    return <Page/>
  }
}
