import { AddressPaymentInfo, generateAddressPaymentInfo } from 'services/addressService'
import { TransactionWithAddressAndPrices } from 'services/transactionService'
import { redis } from './clientInstance'
import { bumpCacheGeneration, getCacheGeneration, setIfGenerationUnchanged } from './cacheGeneration'

// ADDRESS:balance
export const getBalanceKey = (addressString: string): string => {
  return `${addressString}:balance`
}

export const cacheBalanceForAddress = async (info: AddressPaymentInfo, addressString: string): Promise<void> => {
  const balanceKey = getBalanceKey(addressString)
  await redis.set(balanceKey, JSON.stringify(info))
}

export const getCachedBalanceForAddress = async (addressString: string): Promise<AddressPaymentInfo | null> => {
  const balanceKey = getBalanceKey(addressString)
  const paymentInfoString = await redis.get(balanceKey)
  const paymentInfo: AddressPaymentInfo | null = (paymentInfoString === null) ? null : JSON.parse(paymentInfoString)
  return paymentInfo
}

// One round trip for all the addresses; null for those not cached.
export const getCachedBalancesForAddresses = async (addressStrings: string[]): Promise<Array<AddressPaymentInfo | null>> => {
  if (addressStrings.length === 0) return []
  const values = await redis.mget(addressStrings.map(getBalanceKey))
  return values.map(v => (v === null ? null : JSON.parse(v)))
}

export const getBalanceForAddress = async (addressString: string): Promise<AddressPaymentInfo> => {
  let paymentInfo = await getCachedBalanceForAddress(addressString)
  if (paymentInfo === null) {
    // Read before the DB so an invalidation during the read discards the result.
    const generation = await getCacheGeneration(addressString)
    paymentInfo = await generateAddressPaymentInfo(addressString)
    await setIfGenerationUnchanged(addressString, generation, [
      [getBalanceKey(addressString), JSON.stringify(paymentInfo)]
    ])
  }
  return paymentInfo
}

export const updateBalanceCacheFromTx = async (tx: TransactionWithAddressAndPrices): Promise<void> => {
  const addressString = tx.address.address
  const cached = await getCachedBalanceForAddress(addressString)
  if (cached === null) {
    return
  }
  cached.balance = tx.amount.plus(cached.balance)
  cached.paymentCount += 1
  await cacheBalanceForAddress(cached, addressString)
}

export const clearBalanceCache = async (addressString: string): Promise<void> => {
  await bumpCacheGeneration(addressString)
  const key = getBalanceKey(addressString)
  await redis.del(key, () => {})
}
