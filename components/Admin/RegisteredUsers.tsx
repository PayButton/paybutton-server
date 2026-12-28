import { UserWithSupertokens } from 'services/userService'
import style from './admin.module.css'
import moment from 'moment'
import TableContainer from '../../components/TableContainer/TableContainer'
import { Cell, CellProps } from 'react-table'

interface IProps {
  users: UserWithSupertokens[]
}

export default function RegisteredUsers ({ users }: IProps): JSX.Element {
  if (users === undefined) return <></>

  const columns = [
    {
      Header: 'Registered',
      accessor: 'registered',
      sortType: 'basic',
      Cell: ({ cell }: CellProps<UserWithSupertokens>) => (
        <span>{cell.value === null ? 'NO ST USER FOUND' : moment(cell.value).fromNow()}</span>
      )
    },
    {
      Header: 'Email',
      accessor: 'email',
      Cell: ({ cell }: Cell<UserWithSupertokens>) => (
        <a
          href={`/api/auth/dashboard/?userid=${cell.row.original.id as string}&recipeId=emailpassword`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className={style.userEmail}>{cell.value}</span>
        </a>
      )
    },
    {
      Header: () => (<div className="text-center">Admin</div>),
      accessor: 'isAdmin',
      // The default sort type treats all booleans as equal.
      sortType: 'basic',
      Cell: ({ cell }: CellProps<UserWithSupertokens>) => (
        <div className="text-center">
          {cell.value === true ? <span className={style.admin}>Yes</span> : 'No'}
        </div>
      )
    }
  ]
  console.log({ users })
  const data = users.map(user => ({
    id: (user.stUser?.id === undefined || user.stUser?.id === '') ? user.userProfile?.id : user.stUser?.id,
    // Keep the raw timestamp so that sorting is chronological; it's only formatted for display.
    registered: user.stUser?.timeJoined ?? null,
    email: (user.stUser?.email === undefined || user.stUser?.email === '') ? user.userProfile?.id : user.stUser?.email,
    isAdmin: user.userProfile?.isAdmin === true
  }))

  return <>
    <h3>Registered Users</h3>
    <TableContainer columns={columns} data={data} ssr />
  </>
}
