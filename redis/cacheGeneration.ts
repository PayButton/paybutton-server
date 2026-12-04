import { redis } from './clientInstance'

// Per-address counter, bumped whenever the address's balance cache is
// invalidated (or a tx for it is created). A balance computed from the DB is
// cached only if the counter is still what it was before the read, so one that
// started before an invalidation can't publish data that predates it.
const getGenerationKey = (addressString: string): string => {
  return `${addressString}:cacheGeneration`
}

export const getCacheGeneration = async (addressString: string): Promise<string> => {
  return (await redis.get(getGenerationKey(addressString))) ?? '0'
}

export const bumpCacheGeneration = async (addressString: string): Promise<void> => {
  await redis.incr(getGenerationKey(addressString))
}

// KEYS[1]: generation key, KEYS[2..n]: cache keys.
// ARGV[1]: generation the writer read, ARGV[2..n]: values for KEYS[2..n].
// The check and the writes run atomically, so no invalidation can land in between.
const SET_IF_GENERATION_UNCHANGED_SCRIPT = `
if (redis.call('GET', KEYS[1]) or '0') ~= ARGV[1] then
  return 0
end
for i = 2, #KEYS do
  redis.call('SET', KEYS[i], ARGV[i])
end
return 1
`

/**
 * Writes the given cache entries only if the address's cache generation is still
 * `generation`. Returns false (and writes nothing) if the address was invalidated
 * since, in which case the result is stale and the next read rebuilds it.
 */
export const setIfGenerationUnchanged = async (
  addressString: string,
  generation: string,
  entries: Array<[key: string, value: string]>
): Promise<boolean> => {
  const result = await redis.eval(
    SET_IF_GENERATION_UNCHANGED_SCRIPT,
    entries.length + 1,
    getGenerationKey(addressString),
    ...entries.map(([key]) => key),
    generation,
    ...entries.map(([, value]) => value)
  )
  return Number(result) === 1
}
