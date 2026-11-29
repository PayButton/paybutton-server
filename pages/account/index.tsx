import React, { useState } from 'react'
import useSWR from 'swr'
import Image from 'next/image'
import ChangePassword from 'components/Account/ChangePassword'
import ChangeFiatCurrency from 'components/Account/ChangeFiatCurrency'
import CsvRowCollapsing from 'components/Account/CsvRowCollapsing'
import style from './account.module.css'
import { UserWithSupertokens } from 'services/userService'
import CopyIcon from '../../assets/copy-black.png'
import { ViewOrganization } from 'components/Organization'
import { Organization, UserProfile } from '@prisma/client'
import TopBar from 'components/TopBar'
import TimezoneSelector from 'components/Timezone Selector'
import moment from 'moment-timezone'
import config from 'config'
import ProDisplay from 'components/Account/ProDisplay'
import Loading from 'components/Loading'
import { API_KEYS } from 'utils/fetcher'
import { useUser } from 'utils/useUser'

interface IProps {
  user: UserWithSupertokens
  userPublicKey: string
  organization: Organization | null
  orgMembersProps: UserProfile[]
  userProfile: UserProfile
}

interface OrganizationData {
  organization: Organization | null
  members: UserProfile[]
}

export default function AccountPage (): React.ReactElement {
  const user = useUser()
  const { data: organizationData } = useSWR<OrganizationData>(API_KEYS.organization)
  const { data: publicKeyData } = useSWR<{ publicKey: string }>(API_KEYS.publicKey)
  if (user === undefined || organizationData === undefined || publicKeyData === undefined) {
    return (
      <>
        <TopBar title="Account" user={user?.stUser?.email} />
        <Loading />
      </>
    )
  }
  // Keyed by organization because the page keeps it in local state: if the
  // cached one turns out to be outdated, start over from the fresh one.
  return <Account
    key={organizationData.organization?.id ?? 'no-organization'}
    user={user}
    userProfile={user.userProfile}
    userPublicKey={publicKeyData.publicKey}
    organization={organizationData.organization}
    orgMembersProps={organizationData.members}
  />
}

function Account ({ user, userPublicKey, organization, orgMembersProps, userProfile }: IProps): React.ReactElement {
  const [changePassword, setChangePassword] = useState(false)
  const [publicKeyInfo, setPublicKeyInfo] = useState(false)
  const [isCopied, setIsCopied] = useState(false)
  const [orgMembers, setOrgMembers] = useState(orgMembersProps)
  const [timezone, setTimezone] = useState(userProfile?.preferredTimezone !== '' ? userProfile?.preferredTimezone : moment.tz.guess())

  const handleTimezoneChange = (selectedOption: any): void => {
    setTimezone(selectedOption)
  }

  const toggleChangePassword = (): void => {
    setChangePassword(!changePassword)
  }

  const togglePublicKeyInfo = (): void => {
    setPublicKeyInfo(!publicKeyInfo)
  }

  const handleCopyClick = async (): Promise<void> => {
    const textToCopy = userPublicKey
    try {
      await navigator.clipboard.writeText(textToCopy)
      setIsCopied(true)
      setTimeout(() => {
        setIsCopied(false)
      }, 1000)
    } catch (error) {
      console.error('Copy failed:', error)
    }
  }

  return (
    <div className={style.account_ctn}>
      <TopBar title="Account" user={user.stUser?.email} />
      <div className={style.account_columns}>
      <div className={style.account_column}>
      <h4 className={style.section_header}>General</h4>
      <div className={style.account_card}>
        <div className={style.account_row}>
          <div className={style.label}>Email</div>
          <div className={style.value}>{user.stUser?.email}</div>
        </div>

        <div className={style.account_row}>
          <div className={style.label}>{changePassword ? 'Update ' : ''}Password</div>
          {changePassword
            ? null
            : <div className={style.value}>••••••••</div>}
          <div
            onClick={() => setChangePassword(!changePassword)}
            className={style.change_pw_btn}
          >
            {changePassword ? 'Cancel' : 'Update'}
          </div>
          {changePassword && <ChangePassword toggleChangePassword={toggleChangePassword} /> }
        </div>

        <div className={style.account_row}>
          <div className={style.label}>Currency</div>
          <div className={style.value}>
            <ChangeFiatCurrency
              preferredCurrencyId={userProfile.preferredCurrencyId}
            />
          </div>
        </div>

        <div className={style.account_row}>
          <div className={style.label}>Timezone</div>
          <TimezoneSelector
            value={timezone}
            onChange={handleTimezoneChange}
          />
        </div>

        <div className={style.account_row}>
          <div className={style.label}>CSV Row Collapsing</div>
          <div className={style.value}>
            <CsvRowCollapsing
              initialValue={userProfile.csvRowCollapsing}
            />
          </div>
        </div>

        <div className={style.account_row}>
          <div className={style.label}>
            Public Key{' '}
            <div
              onClick={() => togglePublicKeyInfo()}
              className={style.whats_this_btn}
            >
              {publicKeyInfo ? 'Close' : 'What is this?'}
            </div>
          </div>
          <div className={style.pk_ctn}>
            <div className={style.pk_card}>
              {userPublicKey}
              {isCopied && (
                <div className={style.copied_confirmation}>Copied!</div>
              )}
            </div>
            <div
              className={style.pk_copy}
              onClick={() => {
                void handleCopyClick()
              }}
            >
              <Image src={CopyIcon} alt="copy" width={20} height={20} />
            </div>
          </div>

          {publicKeyInfo && (
          <div className={style.public_key_info_ctn}>
            This can be used to verify the authenticity of a message received from a paybutton trigger.
            <br/>
            <br/>
            To verify, check variable &lt;signature&gt; variable. It should contain two keys:
            <br/>
            - payload: The transaction data variables present in the POST request concatenated using the plus (+) symbol as a separator.
            <br/>
            - signature: The signature of the payload.
            <br/>
            <br/>
            Check if the payload's signature came from the private key paired to this public key using your preferred method.
          </div>
          )}

        </div>
      </div>
      </div>

      <div className={style.account_column}>
        {config.proSettings.enabled && <ProDisplay/>}
        <ViewOrganization user={user} orgMembers={orgMembers} setOrgMembers={setOrgMembers} organization={organization}/>
      </div>
      </div>
    </div>)
}
