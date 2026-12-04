import prisma from 'prisma-local/clientInstance'
import * as transactionService from 'services/transactionService'
import { prismaMock } from 'prisma-local/mockedClient'
import { mockedBCHAddress, mockedUSDPriceOnTransaction, mockedCADPriceOnTransaction, mockedTransaction, mockedUserProfile, mockedAddressIdList, mockedTransactionList } from '../mockedObjects'
import { exampleAddresses } from '../utils'
import { CacheSet } from 'redis/index'
import { Prisma } from '@prisma/client'
import * as addressService from 'services/addressService'
import { RESPONSE_MESSAGES, TX_PAGE_MERGE_MAX_ADDRESSES } from 'constants/index'
import moment from 'moment-timezone'
import * as priceService from 'services/priceService'
import * as paymentSummaryService from 'services/paymentSummaryService'
import { redis } from 'redis/clientInstance'

const PRICE_RELINK_PENDING_KEY = 'prices:relinkPending'
const clearPendingRelinks = async (): Promise<void> => {
  const pending = await redis.smembers(PRICE_RELINK_PENDING_KEY)
  if (pending.length > 0) await redis.srem(PRICE_RELINK_PENDING_KEY, ...pending)
}

const includePrices = {
  prices: {
    include: {
      price: true
    }
  }
}

const includePaybuttonsAndPrices = {
  address: {
    include: {
      paybuttons: {
        include: {
          paybutton: true
        }
      }
    }
  },
  ...includePrices,
  inputs: { orderBy: { index: 'asc' as const } }
}

describe('Create services', () => {
  it('Return created transaction', async () => {
    prismaMock.transaction.upsert.mockResolvedValue(mockedTransaction)
    prisma.transaction.upsert = prismaMock.transaction.upsert

    prismaMock.transaction.findUniqueOrThrow.mockResolvedValue(mockedTransaction)
    prisma.transaction.findUniqueOrThrow = prismaMock.transaction.findUniqueOrThrow

    prismaMock.transaction.findUnique.mockResolvedValue(mockedTransaction)
    prisma.transaction.findUnique = prismaMock.transaction.findUnique

    prismaMock.address.findMany.mockResolvedValue([mockedBCHAddress])
    prisma.address.findMany = prismaMock.address.findMany

    prismaMock.address.findUnique.mockResolvedValue(mockedBCHAddress)
    prisma.address.findUnique = prismaMock.address.findUnique

    prismaMock.userProfile.findMany.mockResolvedValue([mockedUserProfile])
    prisma.userProfile.findMany = prismaMock.userProfile.findMany

    prismaMock.price.findUniqueOrThrow.mockResolvedValue(mockedUSDPriceOnTransaction.price)
    prisma.price.findUniqueOrThrow = prismaMock.price.findUniqueOrThrow

    prismaMock.pricesOnTransactions.upsert.mockResolvedValue(mockedUSDPriceOnTransaction)
    prisma.pricesOnTransactions.upsert = prismaMock.pricesOnTransactions.upsert

    prismaMock.pricesOnTransactions.deleteMany.mockResolvedValue({ count: 2 })
    prisma.pricesOnTransactions.deleteMany = prismaMock.pricesOnTransactions.deleteMany

    prismaMock.pricesOnTransactions.createMany.mockResolvedValue({ count: 2 })
    prisma.pricesOnTransactions.createMany = prismaMock.pricesOnTransactions.createMany

    const mockCacheTx = jest.spyOn(CacheSet, 'txCreation')
    mockCacheTx.mockImplementation(async () => {
      // Do nothing
    })

    const mockCacheTxs = jest.spyOn(CacheSet, 'txsCreation')
    mockCacheTxs.mockImplementation(async () => {
      // Do nothing
    })

    const { prices, ...argsTransaction } = {
      ...mockedTransaction,
      addressId: mockedBCHAddress.id
    }
    const result = await transactionService.upsertTransaction(
      argsTransaction
    )
    expect(result).toEqual({
      created: true,
      tx: mockedTransaction
    })
    // The tx existed (findUnique found it), so the caches are told where it was.
    expect(mockCacheTx).toHaveBeenCalledWith(mockedTransaction, mockedTransaction.timestamp)
  })

  it('Tells the caches a new transaction had no previous timestamp', async () => {
    prismaMock.transaction.upsert.mockResolvedValue(mockedTransaction)
    prisma.transaction.upsert = prismaMock.transaction.upsert
    prismaMock.transaction.findUniqueOrThrow.mockResolvedValue(mockedTransaction)
    prisma.transaction.findUniqueOrThrow = prismaMock.transaction.findUniqueOrThrow
    prismaMock.transaction.findUnique.mockResolvedValueOnce(null).mockResolvedValue(mockedTransaction)
    prisma.transaction.findUnique = prismaMock.transaction.findUnique
    prismaMock.address.findUnique.mockResolvedValue(mockedBCHAddress)
    prisma.address.findUnique = prismaMock.address.findUnique
    prismaMock.price.findUniqueOrThrow.mockResolvedValue(mockedUSDPriceOnTransaction.price)
    prisma.price.findUniqueOrThrow = prismaMock.price.findUniqueOrThrow
    prismaMock.pricesOnTransactions.deleteMany.mockResolvedValue({ count: 0 })
    prisma.pricesOnTransactions.deleteMany = prismaMock.pricesOnTransactions.deleteMany
    prismaMock.pricesOnTransactions.createMany.mockResolvedValue({ count: 2 })
    prisma.pricesOnTransactions.createMany = prismaMock.pricesOnTransactions.createMany
    const mockCacheTx = jest.spyOn(CacheSet, 'txCreation').mockResolvedValue()

    const { prices, ...argsTransaction } = { ...mockedTransaction, addressId: mockedBCHAddress.id }
    await transactionService.upsertTransaction(argsTransaction)

    expect(mockCacheTx).toHaveBeenCalledWith(mockedTransaction, undefined)
  })

  describe('existing transactions and failures', () => {
    const { prices, ...argsTransaction } = { ...mockedTransaction, addressId: mockedBCHAddress.id }
    let mockCacheTx: jest.SpyInstance
    let refreshSummaries: jest.SpyInstance
    let invalidateSummaries: jest.SpyInstance

    beforeEach(() => {
      prisma.transaction.upsert = prismaMock.transaction.upsert
      prismaMock.transaction.findUniqueOrThrow.mockResolvedValue(mockedTransaction)
      prisma.transaction.findUniqueOrThrow = prismaMock.transaction.findUniqueOrThrow
      prisma.transaction.findUnique = prismaMock.transaction.findUnique
      prismaMock.address.findUnique.mockResolvedValue(mockedBCHAddress)
      prisma.address.findUnique = prismaMock.address.findUnique
      prismaMock.price.findUniqueOrThrow.mockResolvedValue(mockedUSDPriceOnTransaction.price)
      prisma.price.findUniqueOrThrow = prismaMock.price.findUniqueOrThrow
      prismaMock.pricesOnTransactions.deleteMany.mockResolvedValue({ count: 0 })
      prisma.pricesOnTransactions.deleteMany = prismaMock.pricesOnTransactions.deleteMany
      prismaMock.pricesOnTransactions.createMany.mockResolvedValue({ count: 2 })
      prisma.pricesOnTransactions.createMany = prismaMock.pricesOnTransactions.createMany
      mockCacheTx = jest.spyOn(CacheSet, 'txCreation').mockResolvedValue()
      refreshSummaries = jest.spyOn(paymentSummaryService, 'refreshPaymentSummariesForTxs').mockResolvedValue()
      invalidateSummaries = jest.spyOn(paymentSummaryService, 'invalidatePaymentSummaries').mockResolvedValue()
    })

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('Tells the caches when a transaction existed but was created by another writer meanwhile', async () => {
      // Not there when looked up, yet the upsert updated a row instead of creating one.
      const updatedByThisWrite = { ...mockedTransaction, updatedAt: new Date(mockedTransaction.createdAt.getTime() + 5000) }
      prismaMock.transaction.findUnique.mockResolvedValueOnce(null).mockResolvedValue(mockedTransaction)
      prismaMock.transaction.upsert.mockResolvedValue(updatedByThisWrite)

      const result = await transactionService.upsertTransaction(argsTransaction)

      expect(result.created).toBe(false)
      expect(mockCacheTx).toHaveBeenCalledWith(mockedTransaction, 'unknown')
    })

    it('Refreshes the payment summary where a transaction was and is when pricing it fails', async () => {
      const previousTimestamp = mockedTransaction.timestamp - 3600
      prismaMock.transaction.findUnique.mockResolvedValueOnce({ timestamp: previousTimestamp } as any)
      prismaMock.transaction.upsert.mockResolvedValue(mockedTransaction)
      jest.spyOn(priceService, 'fetchPricesForNetworkAndTimestamp').mockRejectedValue(new Error('no prices'))

      await expect(transactionService.upsertTransaction(argsTransaction)).rejects.toThrow('no prices')

      expect(refreshSummaries).toHaveBeenCalledWith([
        { addressId: mockedTransaction.addressId, timestamp: mockedTransaction.timestamp },
        { addressId: mockedTransaction.addressId, timestamp: previousTimestamp }
      ])
      expect(invalidateSummaries).not.toHaveBeenCalled()
      expect(mockCacheTx).not.toHaveBeenCalled()
    })
  })

  it('Tells the caches about deleted transactions even if deleting one of them fails', async () => {
    const other = { ...mockedTransaction, id: 'other-id' }
    prismaMock.transaction.delete.mockRejectedValueOnce(new Error('already gone')).mockResolvedValue(other)
    prisma.transaction.delete = prismaMock.transaction.delete
    const mockCacheDeletion = jest.spyOn(CacheSet, 'txsDeletion').mockResolvedValue()

    await expect(transactionService.deleteTransactions([mockedTransaction, other])).rejects.toThrow('already gone')

    expect(prismaMock.transaction.delete).toHaveBeenCalledTimes(2)
    expect(mockCacheDeletion).toHaveBeenCalledWith([mockedTransaction, other])
  })

  it('Tells the caches which transactions were deleted', async () => {
    prismaMock.transaction.delete.mockResolvedValue(mockedTransaction)
    prisma.transaction.delete = prismaMock.transaction.delete
    const mockCacheDeletion = jest.spyOn(CacheSet, 'txsDeletion').mockResolvedValue()

    await transactionService.deleteTransactions([mockedTransaction])

    expect(prismaMock.transaction.delete).toHaveBeenCalledWith({ where: { id: mockedTransaction.id } })
    expect(mockCacheDeletion).toHaveBeenCalledWith([mockedTransaction])
  })

  it('Convert hash from base64 to hex', async () => {
    const result = transactionService.base64HashToHex(
      '4xiLDnvh5p1cIPpTW7wa2Xgs53iIIyNgrp2v3hClie0='
    )
    expect(result).toEqual('ed89a510deaf9dae6023238878e72c78d91abc5b53fa205c9de6e17b0e8b18e3')
  })
})

describe('Amount transactioned', () => {
  it('Negative transaction', () => {
    const amount = transactionService.getTransactionValue(
      {
        ...mockedTransaction,
        prices: [
          {
            ...mockedUSDPriceOnTransaction,
            price: {
              ...mockedUSDPriceOnTransaction.price,
              value: new Prisma.Decimal('-2')
            }
          },
          {
            ...mockedCADPriceOnTransaction,
            price: {
              ...mockedCADPriceOnTransaction.price,
              value: new Prisma.Decimal('-3')
            }
          }
        ]
      }
    )
    expect(amount.usd.toString()).toBe('-8.62495448')
    expect(amount.cad.toString()).toBe('-12.93743172')
  })
  it('Positive transaction', () => {
    const amount = transactionService.getTransactionValue(mockedTransaction)
    expect(amount.usd.toString()).toBe('0.0000758564746516')
    expect(amount.cad.toString()).toBe('0.000075899599424')
  })
})

describe('Fetch transactions by paybuttonId', () => {
  it('fetch transactions by paybuttonId', async () => {
    prismaMock.transaction.findMany.mockResolvedValue(mockedTransactionList)
    prisma.transaction.findMany = prismaMock.transaction.findMany
    prisma.addressesOnButtons.findMany = prismaMock.addressesOnButtons.findMany

    jest.spyOn(addressService, 'fetchAddressesByPaybuttonId').mockImplementation(async (_: string) => {
      return mockedAddressIdList
    })

    const query = {
      where: {
        addressId: {
          in: mockedAddressIdList
        },
        address: {
          networkId: {
            in: [1, 2]
          }
        }
      },
      orderBy: {
        timestamp: 'asc'
      },
      include: includePaybuttonsAndPrices
    }

    const result = await transactionService.fetchTransactionsByPaybuttonId('mock')

    expect(prismaMock.transaction.findMany).toHaveBeenCalledWith(query)
    expect(result).toHaveLength(mockedTransactionList.length)
    expect(result[0]).toEqual(mockedTransactionList[0])
  })

  it('handle no transaction found for paybuttonId', async () => {
    prismaMock.transaction.findMany.mockResolvedValue([])
    prisma.transaction.findMany = prismaMock.transaction.findMany

    try {
      await transactionService.fetchTransactionsByPaybuttonId('mock')
    } catch (error: any) {
      expect(error.message).toEqual(RESPONSE_MESSAGES.NO_TRANSACTION_FOUND_404.message)
    }
  })
})

describe('Address object arrays (input/output) integration', () => {
  it('getSimplifiedTrasaction returns provided input/output address objects untouched', () => {
    const tx: any = {
      hash: 'hash1',
      amount: new Prisma.Decimal(5),
      confirmed: true,
      opReturn: '',
      address: { address: 'ecash:qqprimaryaddressxxxxxxxxxxxxxxxxxxxxx' },
      timestamp: 1700000000,
      prices: mockedTransaction.prices
    }
    const inputs = [
      { address: 'ecash:qqinput1', amount: new Prisma.Decimal(1.23) },
      { address: 'ecash:qqinput2', amount: new Prisma.Decimal(4.56) }
    ]
    const outputs = [
      { address: 'ecash:qqout1', amount: new Prisma.Decimal(7.89) },
      { address: 'ecash:qqout2', amount: new Prisma.Decimal(0.12) }
    ]
    const simplified = transactionService.getSimplifiedTrasaction(tx, inputs, outputs)
    expect(simplified.inputAddresses).toEqual(inputs)
    expect(simplified.outputAddresses).toEqual(outputs)
  })

  it('getSimplifiedTrasaction uses inputs from tx when not provided explicitly, but outputs must be provided as parameter', () => {
    const inputsFromDb = [
      { address: 'ecash:qqinput1', amount: new Prisma.Decimal(1.23) },
      { address: 'ecash:qqinput2', amount: new Prisma.Decimal(4.56) }
    ]
    const outputsProvided = [
      { address: 'ecash:qqout1', amount: new Prisma.Decimal(7.89) },
      { address: 'ecash:qqout2', amount: new Prisma.Decimal(0.12) }
    ]
    const tx: any = {
      hash: 'hash1',
      amount: new Prisma.Decimal(5),
      confirmed: true,
      opReturn: '',
      address: { address: 'ecash:qqprimaryaddressxxxxxxxxxxxxxxxxxxxxx' },
      timestamp: 1700000000,
      prices: mockedTransaction.prices,
      inputs: inputsFromDb
      // Note: outputs are no longer stored in DB, so they won't be read from tx.outputs
    }
    const simplified = transactionService.getSimplifiedTrasaction(tx, undefined, outputsProvided)
    expect(simplified.inputAddresses).toEqual([
      { address: 'ecash:qqinput1', amount: new Prisma.Decimal(1.23) },
      { address: 'ecash:qqinput2', amount: new Prisma.Decimal(4.56) }
    ])
    expect(simplified.outputAddresses).toEqual([
      { address: 'ecash:qqout1', amount: new Prisma.Decimal(7.89) },
      { address: 'ecash:qqout2', amount: new Prisma.Decimal(0.12) }
    ])
  })
})

describe('Date and timezone filters for transactions', () => {
  const startDate = '2025-11-05'
  const endDate = '2025-11-10'

  const timezones = [
    { label: 'UTC', timezone: 'UTC' },
    { label: 'positive offset (China)', timezone: 'Asia/Shanghai' },
    { label: 'negative offset (Canada)', timezone: 'America/Toronto' }
  ]

  beforeEach(() => {
    prismaMock.address.findMany.mockResolvedValue([{ id: 'addr-1' }] as any)
    prisma.address.findMany = prismaMock.address.findMany
  })

  const rawQuery = (call: number): Prisma.Sql => prismaMock.$queryRaw.mock.calls[call][0] as unknown as Prisma.Sql

  const computeExpectedRange = (tz: string): { gte: number, lte: number } => {
    const start = new Date(startDate)
    const end = new Date(endDate)

    const startMoment = moment.tz(
      {
        year: start.getUTCFullYear(),
        month: start.getUTCMonth(),
        day: start.getUTCDate()
      },
      tz
    ).startOf('day')

    const endMoment = moment.tz(
      {
        year: end.getUTCFullYear(),
        month: end.getUTCMonth(),
        day: end.getUTCDate()
      },
      tz
    ).endOf('day')

    return {
      gte: Math.round(startMoment.unix()),
      lte: Math.round(endMoment.unix())
    }
  }

  const computeYearFilter = (year: number, tz: string): { timestamp: { gte: number, lte: number } } => {
    const startDateObj = new Date(year, 0, 1, 0, 0, 0)
    const endDateObj = new Date(year, 11, 31, 23, 59, 59)

    const startMoment = moment.tz(
      {
        year: startDateObj.getUTCFullYear(),
        month: startDateObj.getUTCMonth(),
        day: startDateObj.getUTCDate()
      },
      tz
    ).startOf('day')

    const endMoment = moment.tz(
      {
        year: endDateObj.getUTCFullYear(),
        month: endDateObj.getUTCMonth(),
        day: endDateObj.getUTCDate()
      },
      tz
    ).endOf('day')

    return {
      timestamp: {
        gte: Math.round(startMoment.unix()),
        lte: Math.round(endMoment.unix())
      }
    }
  }

  test.each(timezones)(
    'fetchAllPaymentsByUserIdWithPagination uses local day boundaries for %s',
    async ({ timezone }) => {
      prismaMock.$queryRaw.mockResolvedValue([])
      prisma.$queryRaw = prismaMock.$queryRaw

      const expected = computeExpectedRange(timezone)

      await transactionService.fetchAllPaymentsByUserIdWithPagination(
        'user-1',
        0,
        10,
        timezone,
        'timestamp',
        true,
        undefined,
        undefined,
        startDate,
        endDate
      )

      expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1)
      const query = rawQuery(0)
      expect(query.sql).toContain('`timestamp` >= ? AND `timestamp` <= ?')
      expect(query.values).toEqual(['addr-1', expected.gte, expected.lte, 10, 10, 0])
    }
  )

  test.each(timezones)(
    'getFilteredTransactionCount uses local day boundaries for %s',
    async ({ timezone }) => {
      prismaMock.transaction.count.mockResolvedValue(7)
      prisma.transaction.count = prismaMock.transaction.count

      const expected = computeExpectedRange(timezone)

      const result = await transactionService.getFilteredTransactionCount(
        'user-1',
        undefined,
        undefined,
        timezone,
        startDate,
        endDate
      )

      expect(result).toBe(7)
      expect(prismaMock.transaction.count).toHaveBeenCalledTimes(1)
      const callArgs = prismaMock.transaction.count.mock.calls[0][0] as any

      expect(callArgs.where.timestamp).toEqual(expected)
      expect(callArgs.where.OR).toBeUndefined()
    }
  )

  it('uses year filters when only years are provided (no start/end)', async () => {
    const timezone = 'America/Sao_Paulo'
    const years = ['2025']

    prismaMock.transaction.findMany.mockResolvedValue([])
    prisma.transaction.findMany = prismaMock.transaction.findMany

    await transactionService.fetchAllPaymentsByUserId(
      'user-1',
      undefined,
      undefined,
      years,
      undefined,
      undefined,
      timezone
    )

    expect(prismaMock.transaction.findMany).toHaveBeenCalledTimes(1)
    const callArgs = prismaMock.transaction.findMany.mock.calls[0][0] as any

    const expectedFilter = computeYearFilter(2025, timezone)
    expect(callArgs.where.timestamp).toBeUndefined()
    expect(callArgs.where.OR).toHaveLength(1)
    expect(callArgs.where.OR[0]).toEqual(expectedFilter)
  })

  it('date range takes precedence over year filters (pagination)', async () => {
    const timezone = 'America/Sao_Paulo'
    const years = ['2024']

    prismaMock.$queryRaw.mockResolvedValue([])
    prisma.$queryRaw = prismaMock.$queryRaw

    const expected = computeExpectedRange(timezone)

    await transactionService.fetchAllPaymentsByUserIdWithPagination(
      'user-1',
      0,
      10,
      timezone,
      'timestamp',
      true,
      undefined,
      years,
      startDate,
      endDate
    )

    const query = rawQuery(0)
    expect(query.values).toEqual(['addr-1', expected.gte, expected.lte, 10, 10, 0])
  })

  it('date range takes precedence over year filters (count)', async () => {
    const timezone = 'America/Sao_Paulo'
    const years = ['2024']

    prismaMock.transaction.count.mockResolvedValue(13)
    prisma.transaction.count = prismaMock.transaction.count

    const expected = computeExpectedRange(timezone)

    const result = await transactionService.getFilteredTransactionCount(
      'user-1',
      undefined,
      years,
      timezone,
      startDate,
      endDate
    )

    expect(result).toBe(13)
    expect(prismaMock.transaction.count).toHaveBeenCalledTimes(1)
    const callArgs = prismaMock.transaction.count.mock.calls[0][0] as any

    expect(callArgs.where.timestamp).toEqual(expected)
    expect(callArgs.where.OR).toBeUndefined()
  })

  it('does not add timestamp or OR when no years and no date range are provided', async () => {
    const timezone = 'America/Sao_Paulo'

    prismaMock.$queryRaw.mockResolvedValue([])
    prisma.$queryRaw = prismaMock.$queryRaw

    await transactionService.fetchAllPaymentsByUserIdWithPagination(
      'user-1',
      0,
      10,
      timezone,
      'timestamp',
      true,
      undefined,
      undefined,
      undefined,
      undefined
    )

    const query = rawQuery(0)
    expect(query.sql).not.toContain('`timestamp` >=')
    expect(query.values).toEqual(['addr-1', 10, 10, 0])
  })

  it('uses year filters for the sorts that are not by timestamp', async () => {
    const timezone = 'America/Sao_Paulo'
    prismaMock.transaction.findMany.mockResolvedValue([])
    prisma.transaction.findMany = prismaMock.transaction.findMany

    await transactionService.fetchAllPaymentsByUserIdWithPagination(
      'user-1', 0, 10, timezone, 'amount', true, undefined, ['2024', '2025']
    )

    const callArgs = prismaMock.transaction.findMany.mock.calls[0][0] as any
    expect(callArgs.where.OR).toEqual([computeYearFilter(2024, timezone), computeYearFilter(2025, timezone)])
    expect(callArgs.where.timestamp).toBeUndefined()
  })

  it('maps payment sort fields and ignores values that are not on the blacklist', async () => {
    prismaMock.transaction.findMany.mockResolvedValue([])
    prisma.transaction.findMany = prismaMock.transaction.findMany
    prismaMock.$queryRaw.mockResolvedValue([])
    prisma.$queryRaw = prismaMock.$queryRaw

    await transactionService.fetchAllPaymentsByUserIdWithPagination(
      'user-1', 0, 10, 'UTC', 'values', false
    )
    expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      orderBy: [{ amount: 'asc' }, { id: 'asc' }]
    }))

    prismaMock.transaction.findMany.mockClear()
    await transactionService.fetchAllPaymentsByUserIdWithPagination(
      'user-1', 0, 10, 'UTC', 'networkId', true
    )
    expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      orderBy: [{ address: { networkId: 'desc' } }, { id: 'desc' }]
    }))

    // Anything else is the timestamp order, paged from the index.
    prismaMock.transaction.findMany.mockClear()
    await transactionService.fetchAllPaymentsByUserIdWithPagination(
      'user-1', 0, 10, 'UTC', '__proto__', true
    )
    expect(prismaMock.transaction.findMany).not.toHaveBeenCalled()
    expect(rawQuery(0).sql).toContain('ORDER BY p.`timestamp` DESC, p.`id` DESC')

    await transactionService.fetchAllPaymentsByUserIdWithPagination(
      'user-1', 0, 10, 'UTC', ['amount', 'hash'] as unknown as string, true
    )
    expect(prismaMock.transaction.findMany).not.toHaveBeenCalled()
    expect(rawQuery(1).sql).toContain('ORDER BY p.`timestamp` DESC, p.`id` DESC')
  })
})

describe('paging payments from the index', () => {
  const rawQuery = (call: number): Prisma.Sql => prismaMock.$queryRaw.mock.calls[call][0] as unknown as Prisma.Sql
  const txWithId = (id: string, timestamp: number): any => ({
    ...mockedTransactionList[0],
    id,
    timestamp,
    invoices: [],
    prices: [mockedUSDPriceOnTransaction, mockedCADPriceOnTransaction],
    address: { ...mockedBCHAddress, paybuttons: [] }
  })

  beforeEach(() => {
    prisma.$queryRaw = prismaMock.$queryRaw
    prisma.transaction.findMany = prismaMock.transaction.findMany
    prisma.address.findMany = prismaMock.address.findMany
  })

  describe('fetchTxIdPageByTimestamp', () => {
    it('merges one index range per address, each read only as far as the page reaches', async () => {
      prismaMock.$queryRaw.mockResolvedValue([{ id: 'b' }, { id: 'a' }])

      const ids = await transactionService.fetchTxIdPageByTimestamp({
        addressIds: ['addr-1', 'addr-2'],
        paymentsOnly: true,
        offset: 20,
        limit: 10,
        desc: true
      })

      expect(ids).toEqual(['b', 'a'])
      const query = rawQuery(0)
      expect(query.sql.match(/WHERE `addressId` = \?/g)).toHaveLength(2)
      expect(query.sql).toContain('UNION ALL')
      expect(query.sql.match(/`isPayment` = TRUE/g)).toHaveLength(2)
      expect(query.sql).toContain('ORDER BY p.`timestamp` DESC, p.`id` DESC')
      // each address: its 30 first txs; then the 10 after the first 20 of them all
      expect(query.values).toEqual(['addr-1', 30, 'addr-2', 30, 10, 20])
    })

    it('reads all txs, ascending, with every timestamp range in each address', async () => {
      prismaMock.$queryRaw.mockResolvedValue([])

      await transactionService.fetchTxIdPageByTimestamp({
        addressIds: ['addr-1'],
        paymentsOnly: false,
        timestampRanges: [{ gte: 1, lte: 2 }, { gte: 5, lte: 6 }],
        offset: 0,
        limit: 10,
        desc: false
      })

      const query = rawQuery(0)
      expect(query.sql).not.toContain('isPayment')
      expect(query.sql).toContain('(`timestamp` >= ? AND `timestamp` <= ?) OR (`timestamp` >= ? AND `timestamp` <= ?)')
      expect(query.sql).toContain('ORDER BY p.`timestamp` ASC, p.`id` ASC')
      expect(query.values).toEqual(['addr-1', 1, 2, 5, 6, 10, 10, 0])
    })

    it('uses a single query over many addresses', async () => {
      prismaMock.$queryRaw.mockResolvedValue([])
      const addressIds = Array.from(
        { length: TX_PAGE_MERGE_MAX_ADDRESSES + 1 },
        (_, i) => `addr-${i}`
      )

      await transactionService.fetchTxIdPageByTimestamp({
        addressIds, paymentsOnly: true, offset: 10, limit: 5, desc: true
      })

      const query = rawQuery(0)
      expect(query.sql).not.toContain('UNION ALL')
      expect(query.sql).toContain('`addressId` IN (')
      expect(query.values).toEqual([...addressIds, 5, 10])
    })

    it('does not query when nothing can match', async () => {
      expect(await transactionService.fetchTxIdPageByTimestamp({
        addressIds: [], paymentsOnly: true, offset: 0, limit: 10, desc: true
      })).toEqual([])
      expect(await transactionService.fetchTxIdPageByTimestamp({
        addressIds: ['addr-1'], paymentsOnly: true, timestampRanges: [], offset: 0, limit: 10, desc: true
      })).toEqual([])
      expect(prismaMock.$queryRaw).not.toHaveBeenCalled()
    })
  })

  describe('fetchAllPaymentsByUserIdWithPagination', () => {
    it('returns the page in the order of the index, whatever order the txs are fetched in', async () => {
      prismaMock.address.findMany.mockResolvedValue([{ id: 'addr-1' }, { id: 'addr-2' }] as any)
      prismaMock.$queryRaw.mockResolvedValue([{ id: 'tx-3' }, { id: 'tx-1' }, { id: 'tx-2' }])
      prismaMock.transaction.findMany.mockResolvedValue([txWithId('tx-1', 100), txWithId('tx-2', 50), txWithId('tx-3', 200)])

      const payments = await transactionService.fetchAllPaymentsByUserIdWithPagination('user-1', 0, 3, 'UTC')

      expect(payments.map(p => p.id)).toEqual(['tx-3', 'tx-1', 'tx-2'])
      expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
        where: { id: { in: ['tx-3', 'tx-1', 'tx-2'] } }
      }))
      expect((prismaMock.transaction.findMany.mock.calls[0][0] as any).include.inputs).toBeUndefined()
    })

    it('looks up the addresses of the selected buttons in one query', async () => {
      prismaMock.address.findMany.mockResolvedValue([{ id: 'addr-2' }] as any)
      prismaMock.$queryRaw.mockResolvedValue([])

      const payments = await transactionService.fetchAllPaymentsByUserIdWithPagination(
        'user-1', 0, 10, 'UTC', undefined, true, ['button-1', 'button-2']
      )

      expect(payments).toEqual([])
      expect(prismaMock.address.findMany).toHaveBeenCalledTimes(1)
      expect(prismaMock.address.findMany).toHaveBeenCalledWith({
        where: {
          userProfiles: { some: { userId: 'user-1' } },
          paybuttons: { some: { paybuttonId: { in: ['button-1', 'button-2'] } } }
        },
        select: { id: true }
      })
      expect(rawQuery(0).values[0]).toBe('addr-2')
      expect(prismaMock.transaction.findMany).not.toHaveBeenCalled()
    })

    it('orders by button name from (tx, button) pairs and fetches only the txs of the page', async () => {
      prismaMock.address.findMany.mockResolvedValue([{ id: 'addr-1' }] as any)
      prismaMock.$queryRaw.mockResolvedValue([
        { id: 'tx-1', paybuttonId: 'button-b', paybuttonName: 'B', paybuttonProviderUserId: 'user-1' },
        { id: 'tx-1', paybuttonId: 'button-a', paybuttonName: 'A', paybuttonProviderUserId: 'user-1' }
      ])
      prismaMock.transaction.findMany.mockResolvedValue([txWithId('tx-1', 100)])

      const payments = await transactionService.fetchAllPaymentsByUserIdWithPagination(
        'user-1', 2, 10, 'UTC', 'buttonDisplayDataList', true, undefined, ['2024']
      )

      expect(payments.map(p => [p.id, p.buttonDisplayDataList.map(b => b.name)])).toEqual([
        ['tx-1', ['B']],
        ['tx-1', ['A']]
      ])
      const query = rawQuery(0)
      expect(query.sql).toContain('ORDER BY p.`name` DESC')
      expect(query.sql).not.toContain('PricesOnTransactions')
      // year filter, page size, offset
      expect(query.values.slice(-4)).toEqual([
        moment.tz({ year: 2024, month: 0, day: 1 }, 'UTC').unix(),
        moment.tz({ year: 2024, month: 11, day: 31 }, 'UTC').endOf('day').unix(),
        10,
        20
      ])
      expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
        where: { id: { in: ['tx-1'] } }
      }))
    })
  })

  describe('fetchDistinctPaymentYearsByUser', () => {
    it('checks only the years between the first and the last payment', async () => {
      prismaMock.address.findMany.mockResolvedValue([{ id: 'addr-1' }, { id: 'addr-2' }] as any)
      prismaMock.$queryRaw.mockResolvedValue([
        { first: Date.UTC(2021, 5, 1) / 1000, last: Date.UTC(2022, 0, 1) / 1000 },
        { first: Date.UTC(2020, 11, 31, 23) / 1000, last: Date.UTC(2024, 2, 1) / 1000 }
      ])
      prisma.transaction.findFirst = prismaMock.transaction.findFirst
      prismaMock.transaction.findFirst.mockImplementation((async (args: any) => {
        // a payment in 2022 only
        return args.where.timestamp.gte === Date.UTC(2022, 0, 1) / 1000 ? { id: 'tx' } : null
      }) as any)

      const years = await transactionService.fetchDistinctPaymentYearsByUser('user-1')

      expect(years).toEqual([2020, 2022, 2024])
      expect(rawQuery(0).sql).toContain('GROUP BY `addressId`')
      expect(prismaMock.transaction.findFirst).toHaveBeenCalledTimes(3)
    })

    it('has no years without payments', async () => {
      prismaMock.address.findMany.mockResolvedValue([{ id: 'addr-1' }] as any)
      prismaMock.$queryRaw.mockResolvedValue([])
      expect(await transactionService.fetchDistinctPaymentYearsByUser('user-1')).toEqual([])

      prismaMock.address.findMany.mockResolvedValue([])
      expect(await transactionService.fetchDistinctPaymentYearsByUser('user-1')).toEqual([])
      expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1)
    })
  })

  describe('fetchTransactionsByPaybuttonIdWithPagination', () => {
    it('pages a button\'s txs by timestamp from the index', async () => {
      jest.spyOn(addressService, 'fetchAddressesByPaybuttonId').mockResolvedValue(['addr-1', 'addr-2'])
      prismaMock.$queryRaw.mockResolvedValue([{ id: 'tx-2' }, { id: 'tx-1' }])
      prismaMock.transaction.findMany.mockResolvedValue([txWithId('tx-1', 1), txWithId('tx-2', 2)])

      const txs = await transactionService.fetchTransactionsByPaybuttonIdWithPagination('button-1', 1, 5, true)

      expect(txs.map(tx => tx.id)).toEqual(['tx-2', 'tx-1'])
      const query = rawQuery(0)
      expect(query.sql).not.toContain('isPayment')
      expect(query.values).toEqual(['addr-1', 10, 'addr-2', 10, 5, 5])
    })

    it('keeps other sorts as a single query', async () => {
      jest.spyOn(addressService, 'fetchAddressesByPaybuttonId').mockResolvedValue(['addr-1'])
      prismaMock.transaction.findMany.mockResolvedValue([])

      await transactionService.fetchTransactionsByPaybuttonIdWithPagination('button-1', 0, 5, false, 'amount')

      expect(prismaMock.$queryRaw).not.toHaveBeenCalled()
      expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
        orderBy: { amount: 'asc' }
      }))
    })
  })
})

describe('address transaction orderBy blacklist', () => {
  const address = `ecash:${exampleAddresses.ecash}`

  beforeEach(() => {
    prismaMock.address.findUnique.mockResolvedValue({ id: mockedBCHAddress.id } as any)
    prisma.address.findUnique = prismaMock.address.findUnique
    prismaMock.transaction.findMany.mockResolvedValue([])
    prisma.transaction.findMany = prismaMock.transaction.findMany
  })

  it('queries by addressId after resolving the address', async () => {
    await transactionService.fetchPaginatedAddressTransactions(address, 0, 10, 'timestamp', true)
    expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      where: { addressId: mockedBCHAddress.id },
      orderBy: { timestamp: 'desc' }
    }))
  })

  it('sorts by an allowed nested address field', async () => {
    await transactionService.fetchPaginatedAddressTransactions(address, 0, 10, 'address.networkId', false)
    expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      where: { addressId: mockedBCHAddress.id },
      orderBy: { address: { networkId: 'asc' } }
    }))
  })

  it('falls back to timestamp when orderBy is an array or an unknown field', async () => {
    await transactionService.fetchPaginatedAddressTransactions(address, 0, 10, ['timestamp'] as unknown as string, true)
    expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      orderBy: { timestamp: 'desc' }
    }))

    prismaMock.transaction.findMany.mockClear()
    await transactionService.fetchPaginatedAddressTransactions(address, 0, 10, 'constructor', true)
    expect(prismaMock.transaction.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      orderBy: { timestamp: 'desc' }
    }))
  })
})

describe('connectTransactionsListToPrices', () => {
  const dayTs = moment.utc('2026-08-02').unix()
  const tx = { ...mockedTransaction, id: 'tx-1', timestamp: dayTs + 3600, address: { networkId: 1 } }
  const usd = { ...mockedUSDPriceOnTransaction.price, id: 11, timestamp: dayTs, networkId: 1 }
  const cad = { ...mockedCADPriceOnTransaction.price, id: 12, timestamp: dayTs, networkId: 1 }
  let fetchMissing: jest.SpyInstance

  beforeEach(() => {
    prismaMock.pricesOnTransactions.deleteMany.mockResolvedValue({ count: 0 })
    prismaMock.pricesOnTransactions.createMany.mockResolvedValue({ count: 2 })
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock))
    prisma.$transaction = prismaMock.$transaction
    prisma.price.findMany = prismaMock.price.findMany
    fetchMissing = jest.spyOn(priceService, 'fetchAndStoreMissingPrices')
  })

  afterEach(() => {
    fetchMissing.mockRestore()
    prismaMock.price.findMany.mockReset()
    prismaMock.pricesOnTransactions.createMany.mockClear()
  })

  it('fetches prices missing from the DB and links the tx to them', async () => {
    prismaMock.price.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([usd, cad])
    fetchMissing.mockResolvedValue([dayTs])

    await transactionService.connectTransactionsListToPrices([tx] as any)

    expect(fetchMissing).toHaveBeenCalledWith(1, [dayTs])
    expect(prismaMock.pricesOnTransactions.createMany).toHaveBeenCalledWith({
      data: [{ transactionId: 'tx-1', priceId: 11 }, { transactionId: 'tx-1', priceId: 12 }],
      skipDuplicates: true
    })
  })

  it('does not call the price API when prices are already stored', async () => {
    prismaMock.price.findMany.mockResolvedValueOnce([usd, cad])

    await transactionService.connectTransactionsListToPrices([tx] as any)

    expect(fetchMissing).not.toHaveBeenCalled()
    expect(prismaMock.pricesOnTransactions.createMany).toHaveBeenCalledTimes(1)
  })

  it('skips the tx when the price API cannot provide the day', async () => {
    prismaMock.price.findMany.mockResolvedValueOnce([])
    fetchMissing.mockResolvedValue([])

    await transactionService.connectTransactionsListToPrices([tx] as any)

    expect(prismaMock.pricesOnTransactions.createMany).not.toHaveBeenCalled()
  })
})

describe('connectTransactionsListToPrices chunking', () => {
  const dayTs = moment.utc('2026-08-02').unix()
  const usd = { ...mockedUSDPriceOnTransaction.price, id: 11, timestamp: dayTs, networkId: 1 }
  const cad = { ...mockedCADPriceOnTransaction.price, id: 12, timestamp: dayTs, networkId: 1 }
  const makeTxs = (n: number): any[] => Array.from({ length: n }, (_, i) => ({
    id: `tx-${i}`, timestamp: dayTs + 60, address: { networkId: 1 }
  }))

  beforeEach(() => {
    prisma.$transaction = prismaMock.$transaction
    prisma.price.findMany = prismaMock.price.findMany
    prisma.pricesOnTransactions.deleteMany = prismaMock.pricesOnTransactions.deleteMany
    prisma.pricesOnTransactions.createMany = prismaMock.pricesOnTransactions.createMany
    prisma.pricesOnTransactions.groupBy = prismaMock.pricesOnTransactions.groupBy
    prisma.transaction.findMany = prismaMock.transaction.findMany
    prismaMock.price.findMany.mockResolvedValue([usd, cad])
    prismaMock.pricesOnTransactions.deleteMany.mockResolvedValue({ count: 0 })
    prismaMock.pricesOnTransactions.createMany.mockResolvedValue({ count: 0 })
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock))
  })

  it('writes each chunk of txs in its own DB transaction', async () => {
    const linked = await transactionService.connectTransactionsListToPrices(makeTxs(501))

    expect(linked).toHaveLength(501)
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(2)
    const createManyCalls = prismaMock.pricesOnTransactions.createMany.mock.calls as any[]
    expect(createManyCalls[0][0].data).toHaveLength(1000)
    expect(createManyCalls[1][0].data).toHaveLength(2)
  })

  it('keeps linking the remaining chunks when one chunk fails', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    prismaMock.$transaction
      .mockRejectedValueOnce(new Error('Transaction already closed'))
      .mockImplementation(async (fn: any) => fn(prismaMock))

    const linked = await transactionService.connectTransactionsListToPrices(makeTxs(501))

    expect(linked).toEqual(['tx-500'])
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(2)
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Transaction already closed'))
    errorSpy.mockRestore()
  })

  it('only unlinks existing prices when skipUnlink is not set', async () => {
    await transactionService.connectTransactionsListToPrices(makeTxs(2), { skipUnlink: true })
    expect(prismaMock.pricesOnTransactions.deleteMany).not.toHaveBeenCalled()

    await transactionService.connectTransactionsListToPrices(makeTxs(2))
    expect(prismaMock.pricesOnTransactions.deleteMany).toHaveBeenCalledWith({
      where: { transactionId: { in: ['tx-0', 'tx-1'] } }
    })
  })

  it('records txs whose link replacement failed so a later run relinks them', async () => {
    await clearPendingRelinks()
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    prismaMock.$transaction.mockRejectedValue(new Error('Transaction already closed'))

    await transactionService.connectTransactionsListToPrices(makeTxs(2))

    expect((await redis.smembers(PRICE_RELINK_PENDING_KEY)).sort((a, b) => a.localeCompare(b))).toEqual(['tx-0', 'tx-1'])
    await clearPendingRelinks()
    errorSpy.mockRestore()
  })

  it('does not record failed txs that had no links (the no-prices pass finds them)', async () => {
    await clearPendingRelinks()
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    prismaMock.$transaction.mockRejectedValue(new Error('Transaction already closed'))

    await transactionService.connectTransactionsListToPrices(makeTxs(2), { skipUnlink: true })

    expect(await redis.smembers(PRICE_RELINK_PENDING_KEY)).toEqual([])
    errorSpy.mockRestore()
  })
})

describe('connectAllTransactionsToPrices', () => {
  const dayTs = moment.utc('2026-08-02').unix()
  const usd = { ...mockedUSDPriceOnTransaction.price, id: 11, timestamp: dayTs, networkId: 1 }
  const cad = { ...mockedCADPriceOnTransaction.price, id: 12, timestamp: dayTs, networkId: 1 }
  const page = [
    { id: 'a', timestamp: dayTs + 60, address: { networkId: 1, address: 'ecash:addr-a' } },
    { id: 'b', timestamp: dayTs + 120, address: { networkId: 1, address: 'ecash:addr-b' } }
  ]
  let invalidate: jest.SpyInstance

  beforeEach(() => {
    prisma.$transaction = prismaMock.$transaction
    prisma.price.findMany = prismaMock.price.findMany
    prisma.pricesOnTransactions.deleteMany = prismaMock.pricesOnTransactions.deleteMany
    prisma.pricesOnTransactions.createMany = prismaMock.pricesOnTransactions.createMany
    prisma.pricesOnTransactions.groupBy = prismaMock.pricesOnTransactions.groupBy
    prisma.transaction.findMany = prismaMock.transaction.findMany
    prismaMock.price.findMany.mockResolvedValue([usd, cad])
    prismaMock.pricesOnTransactions.createMany.mockResolvedValue({ count: 0 })
    ;(prismaMock.pricesOnTransactions.groupBy as unknown as jest.Mock).mockResolvedValue([])
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock))
    prismaMock.transaction.findMany
      .mockResolvedValueOnce(page as any)
      .mockResolvedValue([])
    invalidate = jest.spyOn(CacheSet, 'addressesSynced').mockResolvedValue()
  })

  afterEach(() => {
    invalidate.mockRestore()
  })

  it('pages through unpriced txs by id and links them without unlinking', async () => {
    await transactionService.connectAllTransactionsToPrices()

    const firstQuery = prismaMock.transaction.findMany.mock.calls[0][0] as any
    const secondQuery = prismaMock.transaction.findMany.mock.calls[1][0] as any
    expect(firstQuery.where).toEqual({ prices: { none: {} } })
    expect(firstQuery.orderBy).toEqual({ id: 'asc' })
    expect(secondQuery.where).toEqual({ prices: { none: {} }, id: { gt: 'b' } })
    expect(prismaMock.pricesOnTransactions.createMany).toHaveBeenCalledWith({
      data: [
        { transactionId: 'a', priceId: 11 }, { transactionId: 'a', priceId: 12 },
        { transactionId: 'b', priceId: 11 }, { transactionId: 'b', priceId: 12 }
      ],
      skipDuplicates: true
    })
    expect(prismaMock.pricesOnTransactions.deleteMany).not.toHaveBeenCalled()
  })

  it('invalidates the caches of addresses whose txs got linked', async () => {
    await transactionService.connectAllTransactionsToPrices()

    expect(invalidate).toHaveBeenCalledWith(['ecash:addr-a', 'ecash:addr-b'])
  })

  it('does not invalidate caches when no tx could be linked', async () => {
    prismaMock.price.findMany.mockResolvedValue([])
    const fetchMissing = jest.spyOn(priceService, 'fetchAndStoreMissingPrices').mockResolvedValue([])

    await transactionService.connectAllTransactionsToPrices()

    expect(invalidate).not.toHaveBeenCalled()
    fetchMissing.mockRestore()
  })

  it('still invalidates addresses linked before a later page query fails', async () => {
    prismaMock.transaction.findMany.mockReset()
    prismaMock.transaction.findMany
      .mockResolvedValueOnce(page as any)
      .mockRejectedValueOnce(new Error('db down'))

    await expect(transactionService.connectAllTransactionsToPrices()).rejects.toThrow('db down')

    expect(invalidate).toHaveBeenCalledWith(['ecash:addr-a', 'ecash:addr-b'])
  })

  it('retries a failed cache invalidation on the next run', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    invalidate.mockRejectedValueOnce(new Error('redis down'))

    await transactionService.connectAllTransactionsToPrices()
    // Nothing left to link on the second run; the pending addresses are retried.
    await transactionService.connectAllTransactionsToPrices()

    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(invalidate.mock.calls[1][0]).toEqual(['ecash:addr-a', 'ecash:addr-b'])
    errorSpy.mockRestore()
  })

  it('relinks txs recorded as pending and clears them from the pending set', async () => {
    await clearPendingRelinks()
    await redis.sadd(PRICE_RELINK_PENDING_KEY, 'r1', 'deleted-tx')
    const pendingTx = { id: 'r1', timestamp: dayTs + 60, address: { networkId: 1, address: 'ecash:addr-r' } }
    prismaMock.pricesOnTransactions.deleteMany.mockResolvedValue({ count: 2 })
    prismaMock.transaction.findMany.mockReset()
    prismaMock.transaction.findMany
      .mockResolvedValueOnce([]) // no unpriced txs
      .mockResolvedValueOnce([]) // no irregular txs
      .mockResolvedValueOnce([pendingTx] as any) // pending relinks (deleted-tx no longer exists)

    await transactionService.connectAllTransactionsToPrices()

    expect(prismaMock.pricesOnTransactions.deleteMany).toHaveBeenCalledWith({ where: { transactionId: { in: ['r1'] } } })
    expect(prismaMock.pricesOnTransactions.createMany).toHaveBeenCalledWith({
      data: [{ transactionId: 'r1', priceId: 11 }, { transactionId: 'r1', priceId: 12 }],
      skipDuplicates: true
    })
    expect(await redis.smembers(PRICE_RELINK_PENDING_KEY)).toEqual([])
    expect(invalidate).toHaveBeenCalledWith(['ecash:addr-r'])
  })

  it('makes a concurrent call wait for the run in progress instead of starting another', async () => {
    await Promise.all([
      transactionService.connectAllTransactionsToPrices(),
      transactionService.connectAllTransactionsToPrices()
    ])

    expect(prismaMock.pricesOnTransactions.groupBy).toHaveBeenCalledTimes(1)
  })
})

describe('retryOnTransactionTimeout', () => {
  let timeoutSpy: jest.SpyInstance
  let warnSpy: jest.SpyInstance

  beforeEach(() => {
    timeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0 }) as any)
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    timeoutSpy.mockRestore()
    warnSpy.mockRestore()
  })

  it('retries once when the DB transaction timed out', async () => {
    const timeout = new Prisma.PrismaClientKnownRequestError('Transaction already closed', { code: 'P2028', clientVersion: 'test' })
    const fn = jest.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce('ok')

    await expect(transactionService.retryOnTransactionTimeout(fn)).resolves.toBe('ok')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('does not retry other errors', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('unique constraint'))

    await expect(transactionService.retryOnTransactionTimeout(fn)).rejects.toThrow('unique constraint')
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

describe('createManyTransactionsForSync with an overlapping sync', () => {
  const row = (hash: string): any => ({ hash, addressId: 'addr-1', amount: new Prisma.Decimal(1), timestamp: 1700000000, confirmed: true })

  beforeEach(() => {
    prisma.$transaction = prismaMock.$transaction
    prisma.transaction.findMany = prismaMock.transaction.findMany
    prisma.transaction.createMany = prismaMock.transaction.createMany
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock))
    prismaMock.transaction.createMany.mockResolvedValue({ count: 1 })
  })

  it('only reports the rows this call created, identified by the ids it generated', async () => {
    prismaMock.transaction.findMany
      .mockResolvedValueOnce([]) // neither tx existed when checked
      .mockImplementationOnce((async (args: any) => {
        // A concurrent sync inserted h2 first, so only our h1 row exists with one of our ids.
        const ourIds: string[] = args.where.id.in
        return [{ id: ourIds[0], hash: 'h1', addressId: 'addr-1', amount: new Prisma.Decimal(1), timestamp: 1700000000, confirmed: true }]
      }) as any)

    const result = await transactionService.createManyTransactionsForSync([row('h1'), row('h2')])

    const createManyData = (prismaMock.transaction.createMany.mock.calls[0][0] as any).data
    expect(createManyData).toHaveLength(2)
    expect(createManyData.every((r: any) => typeof r.id === 'string' && r.id.length > 0)).toBe(true)
    const lookup = prismaMock.transaction.findMany.mock.calls[1][0] as any
    expect(lookup.where).toEqual({ id: { in: createManyData.map((r: any) => r.id) } })
    expect(result.inserted.map(t => t.hash)).toEqual(['h1'])
    expect(result.insertedCount).toBe(1)
  })
})

describe('invalidateCachesForAddresses', () => {
  it('keeps addresses whose invalidation failed and retries them on the next call', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const invalidate = jest.spyOn(CacheSet, 'addressesSynced')
      .mockRejectedValueOnce(new Error('redis down'))
      .mockResolvedValue()

    await transactionService.invalidateCachesForAddresses(['ecash:a'])
    await transactionService.invalidateCachesForAddresses(['ecash:b'])

    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(invalidate.mock.calls[1][0]).toEqual(['ecash:a', 'ecash:b'])
    invalidate.mockRestore()
    errorSpy.mockRestore()
  })
})

describe('fetchUnconfirmedTransactionsToRecheck', () => {
  it('queries unconfirmed, non-orphaned txs seen before the cutoff, oldest first, capped', async () => {
    prismaMock.transaction.findMany.mockResolvedValue([])
    prisma.transaction.findMany = prismaMock.transaction.findMany

    await transactionService.fetchUnconfirmedTransactionsToRecheck(1000, 50)

    expect(prismaMock.transaction.findMany).toHaveBeenCalledWith({
      where: { confirmed: false, orphaned: false, timestamp: { lte: 1000 } },
      select: { hash: true, timestamp: true, address: { select: { networkId: true } } },
      orderBy: { timestamp: 'asc' },
      take: 50
    })
  })

  it('returns one entry per tx and network, with its earliest timestamp', async () => {
    prismaMock.transaction.findMany.mockResolvedValue([
      { hash: 'a', timestamp: 10, address: { networkId: 1 } },
      { hash: 'a', timestamp: 12, address: { networkId: 1 } },
      { hash: 'b', timestamp: 11, address: { networkId: 2 } },
      { hash: 'a', timestamp: 13, address: { networkId: 2 } }
    ] as any)
    prisma.transaction.findMany = prismaMock.transaction.findMany

    const result = await transactionService.fetchUnconfirmedTransactionsToRecheck(1000, 50)

    expect(result).toEqual([
      { hash: 'a', networkId: 1, timestamp: 10 },
      { hash: 'b', networkId: 2, timestamp: 11 },
      { hash: 'a', networkId: 2, timestamp: 13 }
    ])
  })
})
