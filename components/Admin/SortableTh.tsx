import { ReactNode } from 'react'
import style from './admin.module.css'

export interface SortState<K extends string> {
  key: K
  desc: boolean
}

interface IProps<K extends string> {
  sortKey: K
  sort: SortState<K>
  onSort: (sort: SortState<K>) => void
  children: ReactNode
}

type SortValue = string | number | boolean

export function sortRows<T> (rows: T[], value: (row: T) => SortValue, desc: boolean): T[] {
  const direction = desc ? -1 : 1
  return [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)]
    return direction * (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y))
  })
}

export default function SortableTh<K extends string> ({ sortKey, sort, onSort, children }: IProps<K>): JSX.Element {
  const active = sort.key === sortKey
  return (
    <th aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      {/* Same order as the other tables of the app: descending first */}
      <button type="button" className={style.sort_button} onClick={() => onSort({ key: sortKey, desc: active ? !sort.desc : true })}>
        {children}
      </button>
      {active && <div className={sort.desc ? 'table-sort-arrow-down' : 'table-sort-arrow-up'} />}
    </th>
  )
}
