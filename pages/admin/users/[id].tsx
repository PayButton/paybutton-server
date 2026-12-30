import React, { useEffect } from 'react'
import supertokensNode from 'supertokens-node'
import * as SuperTokensConfig from '../../../config/backendConfig'
import Session from 'supertokens-node/recipe/session'
import { GetServerSideProps } from 'next'
import { useRouter } from 'next/router'
import Page from 'components/Page'
import ManageUser from 'components/Admin/ManageUser'
import adminStyle from 'components/Admin/admin.module.css'
import { isUserAdmin } from 'services/userService'

export const getServerSideProps: GetServerSideProps = async (context) => {
  // this runs on the backend, so we must call init on supertokens-node SDK
  supertokensNode.init(SuperTokensConfig.backendConfig())
  let session
  try {
    session = await Session.getSession(context.req, context.res)
  } catch (err: any) {
    if (err.type === Session.Error.TRY_REFRESH_TOKEN) {
      return { props: { fromSupertokens: 'needs-refresh' } }
    } else if (err.type === Session.Error.UNAUTHORISED) {
      return { props: {} }
    } else {
      throw err
    }
  }
  if (session === undefined) return
  const userId = session.getUserId()
  return {
    props: {
      userId,
      isAdmin: await isUserAdmin(userId),
      managedUserId: context.params?.id
    }
  }
}

interface IProps {
  userId: string
  isAdmin: boolean
  managedUserId: string
}

export default function AdminUser ({ userId, isAdmin, managedUserId }: IProps): JSX.Element {
  const router = useRouter()

  useEffect(() => {
    if (userId !== undefined && !isAdmin) void router.push('/dashboard')
  }, [userId, isAdmin])

  if (userId === undefined || !isAdmin) return <Page/>
  return (
    <div className={adminStyle.tables}>
      <ManageUser userId={managedUserId} adminId={userId} />
    </div>
  )
}
