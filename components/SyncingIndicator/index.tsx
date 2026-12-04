import React from 'react'
import style from './syncing-indicator.module.css'

interface IProps {
  text?: string
  variant?: 'badge' | 'notice'
}

export default ({ text = 'Syncing...', variant = 'badge' }: IProps): JSX.Element => {
  return (
    <div
      className={variant === 'notice' ? style.notice : style.badge}
      role="status"
      aria-live="polite"
    >
      <span className={style.spinner} aria-hidden="true" />
      <span>{text}</span>
    </div>
  )
}
