import { log } from './logger'
import { contextFromSuperTokensReq, emailDomain, emailFromFormFields } from './requestContext'

interface SuperTokensLikeReq {
  getHeaderValue: (key: string) => string | undefined
  getMethod: () => string
  getOriginalURL: () => string
  original?: any
}

interface AuthApiInput {
  formFields?: Array<{ id: string, value: unknown }>
  options: { req: SuperTokensLikeReq }
}

const authFields = (input: AuthApiInput, extra: Record<string, unknown> = {}): Record<string, unknown> => {
  const email = emailFromFormFields(input.formFields)
  const context = contextFromSuperTokensReq(input.options.req)
  return {
    ...context,
    ...(email !== undefined ? { email, emailDomain: emailDomain(email) } : {}),
    ...extra
  }
}

export const logSignUpResult = (input: AuthApiInput, response: { status: string, user?: { id: string }, reason?: string }): void => {
  const fields = authFields(input, {
    status: response.status,
    ...(response.user?.id !== undefined ? { userId: response.user.id } : {}),
    ...(response.reason !== undefined ? { reason: response.reason } : {})
  })
  if (response.status === 'OK') {
    log.security('auth.signup.ok', 'Account created', fields, 'info')
    return
  }
  log.security('auth.signup.failed', 'Account signup failed', fields)
}

export const logSignInResult = (input: AuthApiInput, response: { status: string, user?: { id: string }, reason?: string }): void => {
  const fields = authFields(input, {
    status: response.status,
    ...(response.user?.id !== undefined ? { userId: response.user.id } : {}),
    ...(response.reason !== undefined ? { reason: response.reason } : {})
  })
  if (response.status === 'OK') {
    log.security('auth.signin.ok', 'User signed in', fields, 'info')
    return
  }
  log.security('auth.signin.failed', 'Sign-in failed', fields)
}

export const logPasswordResetRequest = (input: AuthApiInput, response: { status: string, reason?: string }): void => {
  const fields = authFields(input, {
    status: response.status,
    ...(response.reason !== undefined ? { reason: response.reason } : {})
  })
  if (response.status === 'OK') {
    log.security('auth.password_reset_request.ok', 'Password reset requested', fields, 'info')
    return
  }
  log.security('auth.password_reset_request.failed', 'Password reset request failed', fields)
}

export const logPasswordResetResult = (
  input: AuthApiInput,
  response: { status: string, email?: string, user?: { id: string }, failureReason?: string }
): void => {
  const email = response.email ?? emailFromFormFields(input.formFields)
  const fields = {
    ...authFields(input, {
      status: response.status,
      ...(response.user?.id !== undefined ? { userId: response.user.id } : {}),
      ...(response.failureReason !== undefined ? { reason: response.failureReason } : {})
    }),
    ...(email !== undefined ? { email, emailDomain: emailDomain(email) } : {})
  }
  if (response.status === 'OK') {
    log.security('auth.password_reset.ok', 'Password reset completed', fields, 'info')
    return
  }
  log.security('auth.password_reset.failed', 'Password reset failed', fields)
}

export const logEmailVerificationResult = (
  req: SuperTokensLikeReq,
  response: { status: string, user?: { email?: string, id?: string } }
): void => {
  const email = response.user?.email?.trim().toLowerCase()
  const fields = {
    ...contextFromSuperTokensReq(req),
    status: response.status,
    ...(email !== undefined ? { email, emailDomain: emailDomain(email) } : {}),
    ...(response.user?.id !== undefined ? { userId: response.user.id } : {})
  }
  if (response.status === 'OK') {
    log.security('auth.email_verify.ok', 'Email verified', fields, 'info')
    return
  }
  log.security('auth.email_verify.failed', 'Email verification failed', fields)
}

export const logSignOut = (req: SuperTokensLikeReq, userId: string | undefined, status: string): void => {
  log.security('auth.signout', 'User signed out', {
    ...contextFromSuperTokensReq(req),
    status,
    ...(userId !== undefined ? { userId } : {})
  }, 'info')
}

export const logDashboardAccess = (
  req: SuperTokensLikeReq,
  allowed: boolean
): void => {
  const context = contextFromSuperTokensReq(req)
  if (!allowed) {
    log.security('auth.dashboard.denied', 'SuperTokens dashboard access denied', context)
    return
  }
  if (context.method !== 'GET' && context.method !== 'get') {
    log.security('auth.dashboard.write', 'SuperTokens dashboard write', context, 'info')
  }
}
