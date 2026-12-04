import { Prisma } from '@prisma/client'
import { sortByAmountDesc } from 'utils/index'

describe('sortByAmountDesc', () => {
  it('sorts by amount, largest first', () => {
    const list = [
      { address: 'a', amount: new Prisma.Decimal(1) },
      { address: 'b', amount: new Prisma.Decimal('500000') },
      { address: 'c', amount: new Prisma.Decimal('1000.01') }
    ]
    expect(sortByAmountDesc(list).map(i => i.address)).toEqual(['b', 'c', 'a'])
  })

  it('keeps the original order for equal amounts', () => {
    const list = [
      { address: 'a', amount: new Prisma.Decimal(5) },
      { address: 'b', amount: new Prisma.Decimal(7) },
      { address: 'c', amount: new Prisma.Decimal(5) },
      { address: 'd', amount: new Prisma.Decimal(5) }
    ]
    expect(sortByAmountDesc(list).map(i => i.address)).toEqual(['b', 'a', 'c', 'd'])
  })

  it('compares amounts that came through JSON as strings', () => {
    const list: Array<{ address: string, amount: Prisma.Decimal }> = JSON.parse(JSON.stringify([
      { address: 'a', amount: new Prisma.Decimal('9') },
      { address: 'b', amount: new Prisma.Decimal('10') }
    ]))
    expect(sortByAmountDesc(list).map(i => i.address)).toEqual(['b', 'a'])
  })

  it('does not mutate the input and handles empty lists', () => {
    const list = [
      { address: 'a', amount: new Prisma.Decimal(1) },
      { address: 'b', amount: new Prisma.Decimal(2) }
    ]
    sortByAmountDesc(list)
    expect(list.map(i => i.address)).toEqual(['a', 'b'])
    expect(sortByAmountDesc([])).toEqual([])
  })
})
