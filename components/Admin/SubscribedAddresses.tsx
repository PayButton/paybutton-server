import { useEffect, useMemo, useState } from 'react'
import Image from 'next/image'
import EyeIcon from 'assets/eye-icon.png'
import TableContainer from 'components/TableContainer/TableContainer'
import { filterAddressesBySearch } from 'utils/index'
import style from './admin.module.css'
import type { TabBadge } from './Tabs'

const toRows = (addresses: string[]): Array<{ address: string }> => addresses.map(address => ({ address }))

interface IProps {
  onBadge: (badge: TabBadge | undefined) => void
}

export default function SubscribedAddresses ({ onBadge }: IProps): JSX.Element {
  const [ecashSubscribedAddresses, setEcashSubscribedAddresses] = useState<string[]>([])
  const [bitcoincashSubscribedAddresses, setBitcoincashSubscribedAddresses] = useState<string[]>([])
  const [search, setSearch] = useState('')

  useEffect(() => {
    void (async () => {
      const ok = await (await fetch('chronikStatus')).json()
      const ecash: string[] = ok.ecash ?? []
      const bitcoincash: string[] = ok.bitcoincash ?? []
      setEcashSubscribedAddresses(ecash)
      setBitcoincashSubscribedAddresses(bitcoincash)
      onBadge({ text: (ecash.length + bitcoincash.length).toLocaleString() })
    })()
  }, [])

  const filteredEcash = useMemo(
    () => toRows(filterAddressesBySearch(ecashSubscribedAddresses, search)),
    [ecashSubscribedAddresses, search]
  )
  const filteredBitcoincash = useMemo(
    () => toRows(filterAddressesBySearch(bitcoincashSubscribedAddresses, search)),
    [bitcoincashSubscribedAddresses, search]
  )
  const isSearching = search.trim() !== ''

  const columns = useMemo(
    () => [
      {
        Header: 'Subscribed addresses',
        accessor: 'address',
        Cell: (cellProps: any) => {
          return <div className="table-date">{cellProps.cell.value}</div>
        }
      },
      {
        Header: () => (<div className="text-center">View</div>),
        accessor: 'view',
        disableSortBy: true,
        Cell: (cellProps: any) => {
          return <a href={`https://explorer.e.cash/address/${cellProps.cell.row.values.address as string}`} target="_blank" rel="noopener noreferrer" className="table-eye-ctn">
          <div className="table-eye">
            <Image src={EyeIcon} alt='View on explorer' />
          </div>
        </a>
        }
      }
    ],
    []
  )

  return <>
    <input
      type='search'
      className={style.address_search}
      placeholder='Search addresses'
      aria-label='Search subscribed addresses'
      value={search}
      onChange={(e) => setSearch(e.target.value)}
    />
        <h4> eCash {isSearching && <span className={style.search_count}>({filteredEcash.length} of {ecashSubscribedAddresses.length})</span>}</h4>
      {/* `key` remounts the table so a new search starts again from the first page */}
      <TableContainer key={`ecash-${search}`} columns={columns} data={filteredEcash} opts={{ sortColumn: 'address' }} ssr/>
        <h4> Bitcoin Cash {isSearching && <span className={style.search_count}>({filteredBitcoincash.length} of {bitcoincashSubscribedAddresses.length})</span>}</h4>
      <TableContainer key={`bitcoincash-${search}`} columns={columns} data={filteredBitcoincash} opts={{ sortColumn: 'address' }} ssr/>
  </>
}
