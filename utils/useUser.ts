import useSWR, { mutate } from 'swr'
import { UserProfile } from '@prisma/client'
import { UserWithSupertokens } from 'services/userService'
import { API_KEYS } from 'utils/fetcher'

// The logged user, loaded once and shared by the app shell and every page.
// Undefined while loading or when there is no session.
export const useUser = (): UserWithSupertokens | undefined => {
  // The app shell keeps it loaded, so pages don't refetch it as they mount.
  const { data } = useSWR<UserWithSupertokens>(API_KEYS.user, { revalidateIfStale: false })
  return data
}

// Applies a just-saved settings change to the cached user, so pages opened next
// use it without waiting for a refetch.
export const updateCachedUserProfile = (changes: Partial<UserProfile>): void => {
  void mutate<UserWithSupertokens>(
    API_KEYS.user,
    current => current === undefined ? current : { ...current, userProfile: { ...current.userProfile, ...changes } },
    { revalidate: false }
  )
}
