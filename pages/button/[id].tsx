import React, { useState, useEffect } from 'react'
import { PaybuttonDetail } from 'components/Paybutton'
import { PaybuttonWithAddresses } from 'services/paybuttonService'
import { PaybuttonTransactions } from 'components/Transaction'
import supertokensNode from 'supertokens-node'
import * as SuperTokensConfig from '../../config/backendConfig'
import Session from 'supertokens-node/recipe/session'
import { GetServerSideProps } from 'next'
import { useRouter } from 'next/router'
import { BroadcastTxData } from 'ws-service/types'
import { KeyValueT, NETWORK_TICKERS_FROM_ID, ResponseMessage, SOCKET_MESSAGES } from 'constants/index'
import config from 'config'
import io from 'socket.io-client'
import PaybuttonTrigger from 'components/Trigger/PaybuttonTrigger'
import { UserProfile } from '@prisma/client'
import { fetchUserProfileWithRefreshedTriggerCredits } from 'services/userService'
import { removeUnserializableFields } from 'utils'
import moment from 'moment-timezone'
import Button from 'components/Button'
import Loading from 'components/Loading'

const SYNCING_POLL_INTERVAL_MS = 10000

export const getServerSideProps: GetServerSideProps = async (context) => {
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

  const userProfile = await fetchUserProfileWithRefreshedTriggerCredits(session.getUserId())

  removeUnserializableFields(userProfile)

  const routeId = context.params?.id
  const paybuttonId = Array.isArray(routeId) ? routeId[0] ?? '' : routeId ?? ''

  return {
    props: {
      userProfile,
      paybuttonId
    }
  }
}

interface PaybuttonProps {
  paybuttonId: string
  userProfile: UserProfile
}

export default function PayButton (props: PaybuttonProps): React.ReactElement {
  const [paybutton, setPaybutton] = useState<PaybuttonWithAddresses | undefined>(undefined)
  const [isSyncing, setIsSyncing] = useState<KeyValueT<boolean>>({})
  const [tableRefreshCount, setTableRefreshCount] = useState<number>(0)
  const [paybuttonNetworks, setPaybuttonNetworks] = useState<number[]>([])
  const [selectedCurrency, setSelectedCurrency] = useState<string>('')
  const userProfile = props.userProfile
  const timezone = userProfile?.preferredTimezone === '' ? moment.tz.guess() : userProfile?.preferredTimezone
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  const fetchPaybutton = async (): Promise<PaybuttonWithAddresses> => {
    const paybuttonId = String(props.paybuttonId)
    const res = await fetch(`/api/paybutton/${encodeURIComponent(paybuttonId)}`, {
      method: 'GET'
    })
    let resData = await res.json() as PaybuttonWithAddresses | ResponseMessage
    if (res.status === 200) {
      resData = resData as PaybuttonWithAddresses
      setPaybutton(resData)
      const newIsSyncing: KeyValueT<boolean> = {}
      resData.addresses.forEach(addr => {
        newIsSyncing[addr.address.address] = addr.address.syncing
      })
      setIsSyncing(newIsSyncing)
      return resData
    } else {
      resData = resData as ResponseMessage
      throw new Error(resData.message)
    }
  }

  const refreshPaybutton = (): void => {
    void getDataAndSetUpSocket()
  }

  const setUpSocket = async (addresses: string[]): Promise<void> => {
    const socket = io(`${config.wsBaseURL}/addresses`, {
      query: { addresses },
      transports: ['websocket']
    })

    socket.on(SOCKET_MESSAGES.INCOMING_TXS, (broadcastedData: BroadcastTxData) => {
      setTableRefreshCount(tableRefreshCountCurrent => tableRefreshCountCurrent + 1)
    })
  }

  const getDataAndSetUpSocket = async (): Promise<void> => {
    const paybuttonData = await fetchPaybutton()
    const addresses: string[] = paybuttonData.addresses.map(c => c.address.address)
    const networkIds: number[] = paybuttonData.addresses.map(c => c.address.networkId)

    setPaybuttonNetworks(networkIds)
    await setUpSocket(addresses)
  }

  useEffect(() => {
    void getDataAndSetUpSocket()
  }, [])

  // While any address is still syncing, poll the button so the syncing
  // indicator goes away (and the table reloads) once the sync is done.
  const anyAddressSyncing = Object.values(isSyncing).some(v => v)
  useEffect(() => {
    if (!anyAddressSyncing) return
    const interval = setInterval(() => {
      fetchPaybutton().catch(err => console.error('Failed to refresh syncing status:', err))
    }, SYNCING_POLL_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [anyAddressSyncing])

  const downloadCSV = async (paybutton: { id: string, name: string }, currency: string): Promise<void> => {
    try {
      setLoading(true)
      const preferredCurrencyId = userProfile?.preferredCurrencyId ?? ''
      let url = `/api/paybutton/download/transactions/${paybutton.id}?currency=${preferredCurrencyId}`
      const isCurrencyEmptyOrUndefined = (value: string): boolean => (value === '' || value === undefined)
      if (!isCurrencyEmptyOrUndefined(currency)) {
        url += `&network=${currency}`
      }
      const response = await fetch(url, {
        headers: {
          Timezone: moment.tz.guess()
        }
      })

      if (!response.ok) {
        throw new Error('Failed to download CSV')
      }

      const fileName = `${paybutton.name}-${isCurrencyEmptyOrUndefined(currency) ? 'all' : `${currency.toLowerCase()}`}-transactions`

      const blob = await response.blob()
      const downloadUrl = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = `${fileName}.csv`

      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch (error) {
      console.error('An error occurred while downloading the CSV:', error)
    } finally {
      setLoading(false)
      setSelectedCurrency('')
    }
  }

  const handleExport = (event: React.ChangeEvent<HTMLSelectElement>): void => {
    const currencyParam = event.target.value !== 'all' ? event.target.value : ''
    setSelectedCurrency(currencyParam)
    void downloadCSV(paybutton!, currencyParam)
  }

  if (paybutton != null) {
    return (
      <>
        <Button variant='small' onClick={() => router.back()}>Back</Button>
        <PaybuttonDetail paybutton={paybutton} refreshPaybutton={refreshPaybutton} listView={false}/>
        <div style={{ display: 'flex', alignItems: 'center', alignContent: 'center', justifyContent: 'space-between' }}>
          <h4>Transactions</h4>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {new Set(paybuttonNetworks).size > 1
              ? (
              <select
                id='export-btn'
                value={selectedCurrency}
                onChange={handleExport}
                disabled={loading}
                className="select_button"
              >
                <option value='' disabled>{loading ? 'Downloading...' : 'Export as CSV'}</option>
                <option key="all" value="all">
                  {loading ? 'Downloading...' : 'All Currencies'}
                </option>
                {Object.entries(NETWORK_TICKERS_FROM_ID)
                  .filter(([id]) => paybuttonNetworks.includes(Number(id)))
                  .map(([id, ticker]) => (
                    <option key={id} value={ticker}>
                      {loading ? 'Downloading...' : ticker.toUpperCase()}
                    </option>
                  ))}
              </select>
                )
              : (
              <Button
                onClick={handleExport}
                disabled={loading}
                loading={loading}
                variant='small'
              >
                Export as CSV
              </Button>
                )}
          </div>
        </div>

        <PaybuttonTransactions addressSyncing={isSyncing} paybuttonId={paybutton.id} tableRefreshCount={tableRefreshCount} timezone={timezone}/>
        <PaybuttonTrigger userProfile={userProfile} paybuttonId={paybutton.id}/>
      </>
    )
  }

  return (
    <Loading />
  )
}
