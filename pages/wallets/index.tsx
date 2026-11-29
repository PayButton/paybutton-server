import React from 'react'
import useSWR from 'swr'
import WalletCard from 'components/Wallet/WalletCard'
import WalletForm from 'components/Wallet/WalletForm'
import { WalletWithPaymentInfo } from 'services/walletService'
import { AddressWithPaybuttons } from 'services/addressService'
import { UserNetworksInfo } from 'services/networkService'
import TopBar from 'components/TopBar'
import Loading from 'components/Loading'
import { API_KEYS } from 'utils/fetcher'
import { useUser } from 'utils/useUser'

export default function Wallets (): React.ReactElement {
  const user = useUser()
  const { data: walletsWithPaymentInfo, mutate: mutateWallets } = useSWR<WalletWithPaymentInfo[]>(API_KEYS.wallets)
  const { data: userAddresses, mutate: mutateAddresses } = useSWR<AddressWithPaybuttons[]>(API_KEYS.addresses)
  const { data: networksInfo } = useSWR<UserNetworksInfo[]>(API_KEYS.userNetworks)

  const refreshWalletList = (): void => {
    void mutateWallets()
    void mutateAddresses()
  }

  if (user === undefined || walletsWithPaymentInfo === undefined || userAddresses === undefined || networksInfo === undefined) {
    return (
      <>
        <TopBar title="Wallets" user={user?.stUser?.email} />
        <Loading />
      </>
    )
  }
  return (
    <>
      <TopBar title="Wallets" user={user.stUser?.email} />
      <div>
      {[...walletsWithPaymentInfo].sort((a, b) => {
        /* Sorts in the following order, from first to last, if they exist:
         * Default XEC Wallet, Default BCH Wallet, other wallets.
         */
        if (a.wallet.userProfile?.isXECDefault === true) {
          return -1
        } else if (a.wallet.userProfile?.isBCHDefault === true) {
          if (b.wallet.userProfile?.isXECDefault === true) {
            return 1
          }
          return -1
        }
        return a.wallet.name.localeCompare(b.wallet.name)
      }).map(walletWithPaymentInfo => {
        return <WalletCard
          wallet={walletWithPaymentInfo.wallet}
          paymentInfo={walletWithPaymentInfo.paymentInfo}
          userAddresses={userAddresses}
          refreshWalletList={refreshWalletList}
          key={walletWithPaymentInfo.wallet.name}
          usedNetworks={networksInfo}
        />
      }
      )}
      <WalletForm userAddresses={userAddresses} refreshWalletList={refreshWalletList} userId={user.userProfile.id} usedNetworks={networksInfo}/>
      </div>
    </>
  )
}
