import React, { useState } from 'react'
import useSWR from 'swr'
import { PaybuttonList, PaybuttonForm } from 'components/Paybutton'
import { PaybuttonWithAddresses } from 'services/paybuttonService'
import { WalletWithPaymentInfo } from 'services/walletService'
import { PaybuttonPOSTParameters } from 'utils/validators'
import TopBar from 'components/TopBar'
import Loading from 'components/Loading'
import { API_KEYS } from 'utils/fetcher'
import { useUser } from 'utils/useUser'

export default function Buttons (): React.ReactElement {
  const user = useUser()
  const { data: paybuttons, mutate: mutatePaybuttons } = useSWR<PaybuttonWithAddresses[]>(API_KEYS.paybuttons)
  const { data: walletsWithPaymentInfo, mutate: mutateWallets } = useSWR<WalletWithPaymentInfo[]>(API_KEYS.wallets)
  const [error, setError] = useState('')

  const onSubmit = async (values: PaybuttonPOSTParameters): Promise<void> => {
    const res = await fetch('/api/paybutton', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(values)
    })
    const json = await res.json()
    if (res.status === 200) {
      // Show the new button right away; the wallets it was added to changed too.
      void mutatePaybuttons(current => [...(current ?? []), json], { revalidate: false })
      void mutateWallets()
      setError('')
    } else {
      setError(json.message)
      setTimeout(() => {
        setError('')
      }, 2500)
    }
  }

  if (user === undefined || paybuttons === undefined || walletsWithPaymentInfo === undefined) {
    return (
      <>
        <TopBar title="Buttons" user={user?.stUser?.email} />
        <Loading />
      </>
    )
  }
  return (
    <>
      <TopBar title="Buttons" user={user.stUser?.email} />
      <PaybuttonList paybuttons={paybuttons} />
      <PaybuttonForm onSubmit={onSubmit} paybuttons={paybuttons} wallets={walletsWithPaymentInfo.map(w => w.wallet)} error={error} />
    </>
  )
}
