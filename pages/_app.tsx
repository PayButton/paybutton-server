import 'simpledotcss/simple.min.css'
import 'styles/variables.css'
import 'styles/global.css'
import React, { useEffect, useState } from 'react'
import useSWR, { SWRConfig } from 'swr'
import type { AppProps } from 'next/app'
import SuperTokensWebJs from 'supertokens-web-js'
import * as SuperTokensConfig from '../config/frontendConfig'
import ErrorBoundary from 'components/ErrorBoundary'
import Head from 'next/head'
import Page from 'components/Page'
import SessionJS from 'supertokens-web-js/recipe/session'
import { EmailVerificationClaim } from 'supertokens-web-js/recipe/emailverification'
import RouteProgress from 'components/RouteProgress'
import { UserWithSupertokens } from 'services/userService'
import { API_KEYS, fetcher } from 'utils/fetcher'

if (typeof window !== 'undefined') {
  SuperTokensWebJs.init(SuperTokensConfig.frontendConfig())
}

const AUTHORIZED_UNLOGGED_URLS = [
  '/signin',
  '/signup',
  '/reset-password',
  '/auth/reset-password',
  '/app'
]

// Cached data is shown at once when a page is revisited and refreshed in the
// background; failed requests surface as errors instead of being retried.
const SWR_OPTIONS = {
  fetcher,
  revalidateOnFocus: false,
  shouldRetryOnError: false
}

function App ({ Component, pageProps }: AppProps): React.ReactElement | null {
  const [chart, setChart] = useState(true)
  const { data: user } = useSWR<UserWithSupertokens>(API_KEYS.user, fetcher, SWR_OPTIONS)

  useEffect(() => {
    void (async () => {
      if (await SessionJS.doesSessionExist()) {
        const validationErrors = await SessionJS.validateClaims()
        if (validationErrors.length === 0) {
          // Verified address user
          if (AUTHORIZED_UNLOGGED_URLS.includes(window.location.pathname)) {
            window.location.href = '/dashboard'
          }
        } else {
          for (const err of validationErrors) {
            if (err.validatorId === EmailVerificationClaim.id) {
              // email is not verified
              if (window.location.pathname !== '/verify') window.location.href = '/verify'
            }
          }
        }
      } else if (!AUTHORIZED_UNLOGGED_URLS.includes(window.location.pathname) && window.location.pathname !== '/') {
        window.location.href = '/signin'
      }
    })()
  }, [])

  return (
    <>
      <Head>
        <title>PayButton</title>
        <link rel="icon" href="/favicon.ico" />
      </Head>
      <RouteProgress />
      <ErrorBoundary>
        <SWRConfig value={SWR_OPTIONS}>
          <Page chart={chart} setChart={setChart} loggedUser={user?.userProfile}>
            <Component {...pageProps} />
          </Page>
        </SWRConfig>
      </ErrorBoundary>
    </>
  )
}

export default App
