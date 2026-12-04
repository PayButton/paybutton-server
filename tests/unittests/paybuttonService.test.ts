import prisma from 'prisma-local/clientInstance'
import * as paybuttonService from 'services/paybuttonService'
import { CacheSet } from 'redis/index'
import { prismaMock } from 'prisma-local/mockedClient'
import { mockedPaybutton, mockedPaybuttonList, mockedNetwork, mockedWalletsOnUserProfile, mockedXECAddress, mockedWallet } from '../mockedObjects'
import { RESPONSE_MESSAGES } from 'constants/index'

describe('Fetch services', () => {
  it('Should fetch paybutton by id', async () => {
    prismaMock.paybutton.findUniqueOrThrow.mockResolvedValue(mockedPaybutton)
    prisma.paybutton.findUniqueOrThrow = prismaMock.paybutton.findUniqueOrThrow

    const result = await paybuttonService.fetchPaybuttonById(mockedPaybutton.id)
    expect(result).toEqual(mockedPaybutton)
  })

  it('Should fetch all paybuttons by userId', async () => {
    prismaMock.paybutton.findMany.mockResolvedValue(mockedPaybuttonList)
    prisma.paybutton.findMany = prismaMock.paybutton.findMany

    const result = await paybuttonService.fetchPaybuttonArrayByUserId('mocked-uid')
    expect(result).toEqual(mockedPaybuttonList)
  })
})

describe('Create services', () => {
  it('Should return paybutton nested', async () => {
    prismaMock.paybutton.create.mockResolvedValue(mockedPaybutton)
    prisma.paybutton.create = prismaMock.paybutton.create
    prismaMock.address.findMany.mockResolvedValue([])
    prisma.address.findMany = prismaMock.address.findMany
    prismaMock.address.update.mockResolvedValue(mockedXECAddress)
    prisma.address.update = prismaMock.address.update
    prismaMock.addressesOnUserProfiles.upsert.mockResolvedValue(mockedWalletsOnUserProfile)
    prisma.addressesOnUserProfiles.upsert = prismaMock.addressesOnUserProfiles.upsert

    prismaMock.$transaction.mockImplementation(
      (fn: (prisma: any) => any) => {
        return fn(prisma)
      }
    )
    prisma.$transaction = prismaMock.$transaction

    prismaMock.address.upsert.mockResolvedValue(mockedPaybutton.addresses[0].address)
    prisma.address.upsert = prismaMock.address.upsert

    prismaMock.network.findUnique.mockResolvedValue(mockedNetwork)
    prisma.network.findUnique = prismaMock.network.findUnique
    const createPaybuttonInput = {
      userId: 'mocked-uid',
      name: 'mocked-name',
      prefixedAddressList: ['mockednetwork:mockaddress'],
      buttonData: '',
      url: '',
      description: '',
      walletId: 'mocked-wallet-uuid'
    }
    const result = await paybuttonService.createPaybutton(createPaybuttonInput)
    expect(result.paybutton).toEqual(mockedPaybutton)
    expect(result.createdAddresses).toEqual([mockedPaybutton.addresses[0].address.address])

    // Once the button is saved, a failure to clear the dashboard cache must not
    // fail the creation: the caller still has to sync and subscribe its addresses.
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const clearCache = jest.spyOn(CacheSet, 'paybuttonCreation').mockRejectedValueOnce(new Error('redis down'))
    const resultWithoutCacheClear = await paybuttonService.createPaybutton(createPaybuttonInput)
    expect(clearCache).toHaveBeenCalledWith({ userId: 'mocked-uid' })
    expect(resultWithoutCacheClear.paybutton).toEqual(mockedPaybutton)
    jest.restoreAllMocks()
  })
})

describe('Delete services', () => {
  it('Should delete paybutton', async () => {
    prismaMock.paybutton.delete.mockResolvedValue(mockedPaybutton)
    prisma.paybutton.delete = prismaMock.paybutton.delete

    prismaMock.paybutton.findUniqueOrThrow.mockResolvedValue(mockedPaybutton)
    prisma.paybutton.findUniqueOrThrow = prismaMock.paybutton.findUniqueOrThrow

    prismaMock.address.findMany.mockResolvedValue([])
    prisma.address.findMany = prismaMock.address.findMany
    prismaMock.addressesOnUserProfiles.delete.mockResolvedValue(mockedWalletsOnUserProfile)
    prisma.addressesOnUserProfiles.delete = prismaMock.addressesOnUserProfiles.delete
    prismaMock.$transaction.mockImplementation(
      (fn: (prisma: any) => any) => {
        return fn(prisma)
      }
    )
    prisma.$transaction = prismaMock.$transaction

    const deletePaybuttonInput = {
      userId: 'mocked-uid',
      paybuttonId: 'mocked-uuid'
    }
    const result = await paybuttonService.deletePaybutton(deletePaybuttonInput)
    expect(result).toEqual(mockedPaybutton)
  })
})

describe('Update services', () => {
  it('Should return paybutton nested', async () => {
    prismaMock.paybutton.update.mockResolvedValue(mockedPaybutton)
    prisma.paybutton.update = prismaMock.paybutton.update
    prismaMock.addressesOnButtons.deleteMany.mockResolvedValue({ count: 0 })
    prismaMock.address.findMany.mockResolvedValue([])
    prisma.address.findMany = prismaMock.address.findMany
    prisma.addressesOnButtons.deleteMany = prismaMock.addressesOnButtons.deleteMany
    prisma.addressesOnButtons.deleteMany = prismaMock.addressesOnButtons.deleteMany
    prismaMock.$transaction.mockImplementation(
      (fn: (prisma: any) => any) => {
        return fn(prisma)
      }
    )
    prisma.$transaction = prismaMock.$transaction

    prismaMock.network.findUnique.mockResolvedValue(mockedNetwork)
    prisma.network.findUnique = prismaMock.network.findUnique
    prismaMock.wallet.findUnique.mockResolvedValue(mockedWallet)
    prisma.wallet.findUnique = prismaMock.wallet.findUnique
    prismaMock.addressesOnUserProfiles.updateMany.mockResolvedValue({ count: 0 })
    prisma.addressesOnUserProfiles.updateMany = prismaMock.addressesOnUserProfiles.updateMany
    prismaMock.paybutton.findUnique.mockResolvedValue({ ...mockedPaybutton, providerUserId: 'mocked-uid' })
    prisma.paybutton.findUnique = prismaMock.paybutton.findUnique
    const updatePaybuttonInput = {
      userId: 'mocked-uid',
      name: 'mocked-name',
      paybuttonId: 'mocked-uuid',
      walletId: 'mocked-wallet-uuid',
      prefixedAddressList: ['ecash:mockaddress']
    }
    const result = await paybuttonService.updatePaybutton(updatePaybuttonInput)
    expect(result.paybutton).toEqual(mockedPaybutton)
    expect(result.createdAddresses).toEqual([])
  })

  describe('Changing the wallet', () => {
    const baseInput = {
      userId: 'mocked-uid',
      name: 'mocked-name',
      paybuttonId: 'mocked-uuid'
    }
    const buttonAddresses = mockedPaybutton.addresses.map(conn => conn.address)

    beforeEach(() => {
      prismaMock.paybutton.update.mockResolvedValue(mockedPaybutton)
      prisma.paybutton.update = prismaMock.paybutton.update
      prismaMock.address.findMany.mockResolvedValue(buttonAddresses)
      prisma.address.findMany = prismaMock.address.findMany
      prismaMock.$transaction.mockImplementation(
        (fn: (prisma: any) => any) => {
          return fn(prisma)
        }
      )
      prisma.$transaction = prismaMock.$transaction
      prismaMock.addressesOnUserProfiles.updateMany.mockReset()
      prismaMock.addressesOnUserProfiles.updateMany.mockResolvedValue({ count: buttonAddresses.length })
      prisma.addressesOnUserProfiles.updateMany = prismaMock.addressesOnUserProfiles.updateMany
      prisma.wallet.findUnique = prismaMock.wallet.findUnique
      prismaMock.paybutton.findUnique.mockResolvedValue({ ...mockedPaybutton, providerUserId: 'mocked-uid' })
      prisma.paybutton.findUnique = prismaMock.paybutton.findUnique
    })

    it('Moves all of the button addresses to the wallet', async () => {
      prismaMock.wallet.findUnique.mockResolvedValue(mockedWallet)
      await paybuttonService.updatePaybutton({ ...baseInput, walletId: mockedWallet.id })
      expect(prismaMock.addressesOnUserProfiles.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'mocked-uid',
          addressId: { in: buttonAddresses.map(a => a.id) }
        },
        data: { walletId: mockedWallet.id }
      })
    })

    it('Does not touch wallets if none was sent', async () => {
      await paybuttonService.updatePaybutton(baseInput)
      expect(prismaMock.addressesOnUserProfiles.updateMany).not.toHaveBeenCalled()
    })

    it('Throws if the wallet does not exist', async () => {
      prismaMock.wallet.findUnique.mockResolvedValue(null)
      await expect(paybuttonService.updatePaybutton({ ...baseInput, walletId: 'nope' }))
        .rejects.toThrow(RESPONSE_MESSAGES.NO_WALLET_FOUND_404.message)
      expect(prismaMock.addressesOnUserProfiles.updateMany).not.toHaveBeenCalled()
    })

    it('Throws if the wallet belongs to another user', async () => {
      prismaMock.wallet.findUnique.mockResolvedValue({ ...mockedWallet, providerUserId: 'other-uid' })
      await expect(paybuttonService.updatePaybutton({ ...baseInput, walletId: mockedWallet.id }))
        .rejects.toThrow(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400.message)
      expect(prismaMock.addressesOnUserProfiles.updateMany).not.toHaveBeenCalled()
    })
  })

  it('Should refuse to update a paybutton that belongs to another user', async () => {
    prismaMock.paybutton.findUnique.mockResolvedValue({ ...mockedPaybutton, providerUserId: 'other-uid' })
    prisma.paybutton.findUnique = prismaMock.paybutton.findUnique
    prismaMock.paybutton.update.mockClear()
    await expect(paybuttonService.updatePaybutton({
      userId: 'mocked-uid',
      name: 'hijacked',
      paybuttonId: 'mocked-uuid'
    })).rejects.toThrow(RESPONSE_MESSAGES.RESOURCE_DOES_NOT_BELONG_TO_USER_400.message)
    expect(prismaMock.paybutton.update).not.toHaveBeenCalled()
  })

  it('Should fail to update a paybutton that does not exist', async () => {
    prismaMock.paybutton.findUnique.mockResolvedValue(null)
    prisma.paybutton.findUnique = prismaMock.paybutton.findUnique
    await expect(paybuttonService.updatePaybutton({
      userId: 'mocked-uid',
      paybuttonId: 'nonexistent-uuid'
    })).rejects.toThrow(RESPONSE_MESSAGES.NO_BUTTON_FOUND_404.message)
  })
})
