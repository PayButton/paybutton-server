import React, { useState, useEffect } from 'react'
import { PaybuttonDetail } from 'components/Paybutton'
import { PaybuttonWithAddresses } from 'services/paybuttonService'
import { PaybuttonTransactions } from 'components/Transaction'
import { useRouter } from 'next/router'
import { BroadcastTxData } from 'ws-service/types'
import { KeyValueT, NETWORK_TICKERS_FROM_ID, ResponseMessage, SOCKET_MESSAGES } from 'constants/index'
import config from 'config'
import io from 'socket.io-client'
import PaybuttonTrigger from 'components/Trigger/PaybuttonTrigger'
import { UserProfile } from '@prisma/client'
import moment from 'moment-timezone'
import Button from 'components/Button'
import Loading from 'components/Loading'
import { useUser } from 'utils/useUser'

interface PaybuttonProps {
  paybuttonId: string
  userProfile: UserProfile
}

export default function PayButtonPage (): React.ReactElement {
  const user = useUser()
  const router = useRouter()
  const routeId = router.query.id
  const paybuttonId = Array.isArray(routeId) ? routeId[0] ?? '' : routeId ?? ''
  // The id is only known once the router is ready on the client.
  if (user === undefined || !router.isReady) {
    return <Loading />
  }
  // Keyed so that going from one button to another starts from a clean state.
  return <PayButton key={paybuttonId} userProfile={user.userProfile} paybuttonId={paybuttonId} />
}

function PayButton (props: PaybuttonProps): React.ReactElement {
  const [paybutton, setPaybutton] = useState<PaybuttonWithAddresses | undefined>(undefined)
  const [isSyncing, setIsSyncing] = useState<KeyValueT<boolean>>({})
  const [tableRefreshCount, setTableRefreshCount] = useState<number>(0)
  const [paybuttonNetworks, setPaybuttonNetworks] = useState<number[]>([])
  const [selectedCurrency, setSelectedCurrency] = useState<string>('')
  const userProfile = props.userProfile
  const timezone = userProfile?.preferredTimezone === '' ? moment.tz.guess() : userProfile?.preferredTimezone
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  const updateIsSyncing = (addressStringList: string[]): void => {
    const newIsSyncing = { ...isSyncing }
    addressStringList.forEach((addressString) => {
      newIsSyncing[addressString] = true
    })
    setIsSyncing(newIsSyncing)
  }

  const fetchPaybutton = async (): Promise<PaybuttonWithAddresses> => {
    const paybuttonId = String(props.paybuttonId)
    const res = await fetch(`/api/paybutton/${encodeURIComponent(paybuttonId)}`, {
      method: 'GET'
    })
    let resData = await res.json() as PaybuttonWithAddresses | ResponseMessage
    if (res.status === 200) {
      resData = resData as PaybuttonWithAddresses
      setPaybutton(resData)
      const newIsSyncing = { ...isSyncing }
      resData.addresses.forEach(addr => {
        newIsSyncing[addr.address.address] = addr.address.syncing != null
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
      updateIsSyncing([broadcastedData.address])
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
