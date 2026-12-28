import React, { useEffect, useState } from 'react'
import style from '../Paybutton/paybutton.module.css'
import { PaybuttonTriggerPOSTParameters } from 'utils/validators'
import { useForm } from 'react-hook-form'
import axios from 'axios'
import type { PaybuttonTrigger, UserProfile } from '@prisma/client' // type-only import
import TriggerLogs from './TriggerLogs'
import { canUserCreateTriggers, getUserTriggerCreditsUsage } from 'services/userService'
import { TriggerLogActionType } from 'services/triggerService'
import { RESPONSE_MESSAGES } from 'constants/index'

interface IProps {
  paybuttonId: string
  userProfile: UserProfile
}

type TriggerType = 'poster' | 'email'

export function renderCreditsInfo (
  user: UserProfile,
  actionType: TriggerLogActionType
): JSX.Element {
  const { limit, remaining, sentToday } = getUserTriggerCreditsUsage(user, actionType)
  const label = actionType === 'SendEmail' ? 'emails' : 'requests'

  return (
    <span>
      {limit === undefined
        ? <>Sent today: {sentToday} {label}. <b>Unlimited.</b></>
        : <>Sent today: {sentToday}/{limit} {label}. <b>{remaining} remaining.</b></>}
      {' '}Resets daily at 00:00 UTC.
    </span>
  )
}

function TriggerStatus ({ exists, disabled }: { exists: boolean, disabled: boolean }): JSX.Element {
  if (disabled) return <div className={style.inactive_label}>Disabled</div>
  return exists
    ? <div className={style.active_label}>Active</div>
    : <div className={style.inactive_label}>Inactive</div>
}

export default function PaybuttonTriggerComponent ({ paybuttonId, userProfile }: IProps): JSX.Element {
  const [posterError, setPosterError] = useState('')
  const [emailError, setEmailError] = useState('')
  const [posterSuccessText, setPosterSuccessText] = useState('')
  const [emailSuccessText, setEmailSuccessText] = useState('')
  const [clearModal, setClearModal] = useState<TriggerType | undefined>()
  const [currentPosterTriggerId, setCurrentPosterTriggerId] = useState<string | undefined>(undefined)
  const [currentEmailTriggerId, setCurrentEmailTriggerId] = useState<string | undefined>(undefined)

  const {
    register: registerPosterTrigger,
    handleSubmit: handleSubmitPosterTrigger,
    reset: resetPosterTrigger,
    setValue: setValuePosterTrigger,
    watch: watchPosterTrigger
  } = useForm<PaybuttonTriggerPOSTParameters>()

  const {
    register: registerEmailTrigger,
    handleSubmit: handleSubmitEmailTrigger,
    reset: resetEmailTrigger,
    setValue: setValueEmailTrigger,
    watch: watchEmailTrigger
  } = useForm<PaybuttonTriggerPOSTParameters>()

  const accountDisabled = userProfile.triggersDisabledAt != null
  const [posterDisabled, setPosterDisabled] = useState(accountDisabled)
  const [emailDisabled, setEmailDisabled] = useState(accountDisabled)
  const canCreate = canUserCreateTriggers(userProfile)

  const [initialStateURL, setInitialStateURL] = useState<string>()
  const [initialStateData, setInitialStateData] = useState<string>()
  const [initialStateEmails, setInitialStateEmails] = useState<string>()
  const [disablePosterSubmit, setDisablePosterSubmit] = useState(false)
  const [disableEmailSubmit, setDisableEmailSubmit] = useState(false)

  const getTriggers = async (): Promise<void> => {
    const response = await axios.get(`/api/paybutton/triggers/${paybuttonId}`)
    const triggers = response.data as PaybuttonTrigger[]
    for (const trigger of triggers) {
      const isEmailTrigger = trigger.postURL === ''
      if (isEmailTrigger) {
        setValueEmailTrigger('emails', trigger.emails)
        setCurrentEmailTriggerId(trigger.id)
        setInitialStateEmails(trigger.emails)
        setEmailDisabled(accountDisabled || trigger.disabledAt != null)
      } else {
        setValuePosterTrigger('postData', trigger.postData)
        setValuePosterTrigger('postURL', trigger.postURL)
        setInitialStateData(trigger.postData)
        setInitialStateURL(trigger.postURL)
        setCurrentPosterTriggerId(trigger.id)
        setPosterDisabled(accountDisabled || trigger.disabledAt != null)
      }
    }
  }

  const [watchPostData, watchPostURL] = watchPosterTrigger(['postData', 'postURL'])
  const [watchEmails] = watchEmailTrigger(['emails'])

  useEffect(() => {
    setValuePosterTrigger('isEmailTrigger', false)
    setValueEmailTrigger('isEmailTrigger', true)
    void getTriggers()
  }, [])

  useEffect(() => {
    const samePosterData =
      (watchPostData ?? '') === (initialStateData ?? '') &&
      (watchPostURL ?? '') === (initialStateURL ?? '')
    const emptyPosterFields =
      (watchPostData ?? '') === '' || (watchPostURL ?? '') === ''
    const disablePoster = samePosterData || emptyPosterFields
    setDisablePosterSubmit(disablePoster)

    const disableEmail =
      (watchEmails ?? '') === (initialStateEmails ?? '') || (watchEmails ?? '') === ''
    setDisableEmailSubmit(disableEmail)
  }, [initialStateURL, initialStateData, watchPostData, watchPostURL, initialStateEmails, watchEmails])

  function getDeleteTriggerHandler (triggerType: TriggerType): () => Promise<void> {
    let triggerToDelete: string | undefined
    let setError: (msg: string) => void
    let setSuccess: (msg: string) => void
    let setCurrentTriggerId: (id?: string) => void
    let resetForm: () => void

    if (triggerType === 'email') {
      triggerToDelete = currentEmailTriggerId
      setError = setEmailError
      setSuccess = setEmailSuccessText
      setCurrentTriggerId = setCurrentEmailTriggerId
      resetForm = resetEmailTrigger
    } else {
      triggerToDelete = currentPosterTriggerId
      setError = setPosterError
      setSuccess = setPosterSuccessText
      setCurrentTriggerId = setCurrentPosterTriggerId
      resetForm = resetPosterTrigger
    }

    return async () => {
      try {
        const response = await axios.delete(`/api/paybutton/triggers/${paybuttonId}`, {
          data: { triggerId: triggerToDelete }
        })
        if (response.status === 200) {
          resetForm()
          setError('')
          setSuccess('Cleared trigger')
          setCurrentTriggerId(undefined)
        }
      } catch (err: any) {
        setSuccess('')
        setError(err.response?.data?.message ?? 'Unknown error')
      } finally {
        setClearModal(undefined)
        setTimeout(() => {
          setSuccess('')
          setError('')
        }, 3000)
      }
    }
  }

  function getSubmitTriggerHandler (triggerType: TriggerType): (params: PaybuttonTriggerPOSTParameters) => Promise<void> {
    let currentTriggerId: string | undefined
    let setError: (msg: string) => void
    let setSuccess: (msg: string) => void

    if (triggerType === 'email') {
      currentTriggerId = currentEmailTriggerId
      setError = setEmailError
      setSuccess = setEmailSuccessText
    } else {
      currentTriggerId = currentPosterTriggerId
      setError = setPosterError
      setSuccess = setPosterSuccessText
    }

    return async (params: PaybuttonTriggerPOSTParameters) => {
      try {
        params.currentTriggerId = currentTriggerId
        const response = await axios.post(`/api/paybutton/triggers/${paybuttonId}`, params)
        if (response.status === 200) {
          setError('')
          setSuccess('Trigger set successfully')
          void getTriggers()
        }
      } catch (err: any) {
        setSuccess('')
        setError(err.response?.data?.message ?? 'Unknown error')
      } finally {
        setTimeout(() => {
          setSuccess('')
          setError('')
        }, 3000)
      }
    }
  }

  return (
    <div>
      <div>
        <h4>When a Payment is Received...</h4>
        {(posterDisabled || emailDisabled) && (
          <p>
            {accountDisabled
              ? 'Payment triggers were disabled for this account by an administrator.'
              : 'A payment trigger of this button was disabled by an administrator.'}
          </p>
        )}
        {!canCreate && !accountDisabled && <p>{RESPONSE_MESSAGES.NEW_ACCOUNT_TRIGGERS_403.message}</p>}
        <div className={style.trigger_ctn}>
          <div className={style.form_ctn}>
            <div className={style.trigger_header}>
              <h5>Send Request</h5>
              <div>
                <TriggerStatus exists={currentPosterTriggerId !== undefined} disabled={posterDisabled} />
                <div className={style.credits_info}>{renderCreditsInfo(userProfile, 'PostData')}</div>
              </div>
            </div>

            <form
              onSubmit={(e) => { void handleSubmitPosterTrigger(getSubmitTriggerHandler('poster'))(e) }}
              method="post"
            >
              <div>
                <label htmlFor="postURL">URL</label>
                <input
                  {...registerPosterTrigger('postURL')}
                  type="text"
                  id="postURL"
                  name="postURL"
                  placeholder="The URL that will receive the request"
                />
              </div>

              <div>
                <label htmlFor="postData">Post Data</label>
                <textarea
                  {...registerPosterTrigger('postData')}
                  className={style.post_data_area}
                  id="postData"
                  name="postData"
                  placeholder={`{
  "myButtonName": <buttonName>,
  "txId": <txId>,
  "...
}`}
                ></textarea>
                <p>Available variables:</p>
                <div className={style.variables_list}>
                  <div>&lt;buttonName&gt;</div>
                  <div>&lt;address&gt;</div>
                  <div>&lt;currency&gt;</div>
                  <div>&lt;amount&gt;</div>
                  <div>&lt;timestamp&gt;</div>
                  <div>&lt;txId&gt;</div>
                  <div>&lt;opReturn&gt;</div>
                  <div>&lt;signature&gt;</div>
                  <div>&lt;inputAddresses&gt;</div>
                  <div>&lt;outputAddresses&gt;</div>
                  <div>&lt;value&gt;</div>
                </div>
              </div>

              <div className={style.trigger_btn_row}>
                {posterError !== '' && <div className={style.error_message_}>{posterError}</div>}
                {posterSuccessText !== '' && <div className={style.success_message_}>{posterSuccessText}</div>}
                {currentPosterTriggerId !== undefined && !posterDisabled && (
                  <button
                    type="button"
                    onClick={() => setClearModal('poster')}
                    className={style.trigger_delete_btn}
                  >
                    Delete
                  </button>
                )}
                <button disabled={disablePosterSubmit || posterDisabled || (!canCreate && currentPosterTriggerId === undefined)} type="submit" className="button_main">
                  {currentPosterTriggerId === undefined ? 'Create Send Request' : 'Update Send Request'}
                </button>
              </div>
            </form>
          </div>

          <div className={style.form_ctn}>
            <div className={style.trigger_header}>
              <h5>Send Email</h5>
              <div>
                <TriggerStatus exists={currentEmailTriggerId !== undefined} disabled={emailDisabled} />
                <div className={style.credits_info}>{renderCreditsInfo(userProfile, 'SendEmail')}</div>
              </div>
            </div>

            <form
              onSubmit={(e) => { void handleSubmitEmailTrigger(getSubmitTriggerHandler('email'))(e) }}
              method="post"
            >
              <label htmlFor="emails">Email</label>
              <input {...registerEmailTrigger('emails')} type="text" id="emails" name="emails" />

              <div className={style.trigger_btn_row}>
                {emailError !== '' && <div className={style.error_message_}>{emailError}</div>}
                {emailSuccessText !== '' && <div className={style.success_message_}>{emailSuccessText}</div>}
                {currentEmailTriggerId !== undefined && !emailDisabled && (
                  <button
                    type="button"
                    onClick={() => setClearModal('email')}
                    className={style.trigger_delete_btn}
                  >
                    Delete
                  </button>
                )}
                <button disabled={disableEmailSubmit || emailDisabled || (!canCreate && currentEmailTriggerId === undefined)} type="submit" className="button_main">
                  {currentEmailTriggerId === undefined ? 'Create Send Email' : 'Update Send Email'}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>

      <div style={{ marginTop: '28px' }}>
        <h4>Activity Log</h4>
        <TriggerLogs paybuttonId={paybuttonId} />
      </div>

      {Boolean(clearModal) && (
        <div className={style.form_ctn_outer}>
          <div className={style.form_ctn_inner}>
            <h4>Clear Payment Trigger?</h4>
            <div className={`${style.form_ctn} ${style.delete_button_form_ctn}`}>
              <label>
                Are you sure you want to clear this payment trigger? <br />
                This action cannot be undone.
              </label>
              <div className={style.btn_row}>
                <button
                  type="button"
                  onClick={() => { void getDeleteTriggerHandler(clearModal!)() }}
                  className={style.delete_confirm_btn}
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setClearModal(undefined)}
                  className={style.cancel_btn}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
