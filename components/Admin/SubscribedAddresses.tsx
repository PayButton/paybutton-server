import { useEffect, useMemo, useState } from 'react'
import Image from 'next/image'
import EyeIcon from 'assets/eye-icon.png'
import TableContainer from 'components/TableContainer/TableContainer'

export default function SubscribedAddresses (): JSX.Element {
  const [ecashSubscribedAddresses, setEcashSubscribedAddresses] = useState<string[]>([])
  const [bitcoincashSubscribedAddresses, setBitcoincashSubscribedAddresses] = useState<string[]>([])
  const [listener, setListener] = useState<{ updatedAt: number, stale: boolean } | undefined>()

  useEffect(() => {
    void (async () => {
      const ok = await (await fetch('chronikStatus')).json()
      const subscribedEcashAddresses = ok.ecash?.map((value: string) => ({ address: value }))
      const subscribedBitcoincashAddresses = ok.bitcoincash?.map((value: string) => ({ address: value }))
      setEcashSubscribedAddresses(subscribedEcashAddresses)
      setBitcoincashSubscribedAddresses(subscribedBitcoincashAddresses)
      setListener(ok.listener)
    })()
  }, [])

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
    <h3>Subscribed Addresses</h3>
    {listener !== undefined && (
      <p>
        {listener.stale
          ? 'The chronik listener process has stopped reporting: new payments are not being detected. Last report: '
          : 'Reported by the chronik listener process at '}
        {new Date(listener.updatedAt).toLocaleString()}
      </p>
    )}
        <h4> eCash</h4>
      <TableContainer columns={columns} data={ecashSubscribedAddresses ?? []} ssr/>
        <h4> Bitcoin Cash</h4>
      <TableContainer columns={columns} data={bitcoincashSubscribedAddresses ?? []} ssr/>
  </>
}
