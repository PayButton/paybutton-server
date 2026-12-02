import { AddressPaymentInfo, generateAddressPaymentInfo } from 'services/addressService'
import { redis } from './clientInstance'
import { bumpCacheGeneration, getCacheGeneration, setIfGenerationUnchanged } from './cacheGeneration'

// ADDRESS:balance
export const getBalanceKey = (addressString: string): string => {
  return `${addressString}:balance`
}

export const getCachedBalanceForAddress = async (addressString: string): Promise<AddressPaymentInfo | null> => {
  const balanceKey = getBalanceKey(addressString)
  const paymentInfoString = await redis.get(balanceKey)
  const paymentInfo: AddressPaymentInfo | null = (paymentInfoString === null) ? null : JSON.parse(paymentInfoString)
  return paymentInfo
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

export const clearBalanceCache = async (addressString: string): Promise<void> => {
  await bumpCacheGeneration(addressString)
  const key = getBalanceKey(addressString)
  await redis.del(key, () => {})
}
