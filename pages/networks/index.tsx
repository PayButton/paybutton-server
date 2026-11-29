import React from 'react'
import useSWR from 'swr'
import { NetworkList } from 'components/Network'
import { Network } from '@prisma/client'
import { UserNetworksInfo } from 'services/networkService'
import TopBar from 'components/TopBar'
import Loading from 'components/Loading'
import { API_KEYS } from 'utils/fetcher'
import { useUser } from 'utils/useUser'

export default function Networks (): React.ReactElement {
  const user = useUser()
  const { data: networks = [] } = useSWR<Network[]>(API_KEYS.networks)
  const { data: userNetworks } = useSWR<UserNetworksInfo[]>(API_KEYS.userNetworks)

  if (networks.length === 0 || userNetworks === undefined) {
    return (
      <>
        <TopBar title="Networks" user={user?.stUser?.email} />
        <Loading />
      </>
    )
  }
  return (
    <>
      <TopBar title="Networks" user={user?.stUser?.email} />
      <NetworkList networks={networks} userNetworks={userNetworks} />
    </>
  )
}
