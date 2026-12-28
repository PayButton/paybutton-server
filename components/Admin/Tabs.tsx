import { KeyboardEvent, ReactNode, useRef } from 'react'
import style from './admin.module.css'

export interface TabBadge {
  text: string
  title?: string
  tone?: 'running' | 'ok' | 'error'
}

export interface Tab {
  id: string
  title: string
  badge?: TabBadge
  content: ReactNode
}

interface IProps {
  tabs: Tab[]
  activeId: string
  onChange: (id: string) => void
}

export default function Tabs ({ tabs, activeId, onChange }: IProps): JSX.Element {
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({})

  const onKeyDown = (e: KeyboardEvent, index: number): void => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    e.preventDefault()
    const next = tabs[(index + step + tabs.length) % tabs.length]
    onChange(next.id)
    buttons.current[next.id]?.focus()
  }

  return <>
    <div role="tablist" aria-label="Admin sections" className={style.tabs}>
      {tabs.map(({ id, title, badge }, index) => (
        <button
          key={id}
          ref={el => { buttons.current[id] = el }}
          type="button"
          role="tab"
          id={`admin-tab-${id}`}
          aria-selected={id === activeId}
          aria-controls={`admin-panel-${id}`}
          tabIndex={id === activeId ? 0 : -1}
          className={style.tab}
          onClick={() => onChange(id)}
          onKeyDown={e => onKeyDown(e, index)}
        >
          {title}
          {badge !== undefined && (
            <span className={style.tab_badge} title={badge.title}>
              {badge.tone !== undefined && <span className={`${style.tab_dot} ${style[`tab_dot_${badge.tone}`]}`} />}
              {badge.text}
            </span>
          )}
        </button>
      ))}
    </div>
    {/* Every section stays mounted, so that switching tabs keeps its filters, page and loaded data */}
    {tabs.map(({ id, content }) => (
      <div key={id} role="tabpanel" id={`admin-panel-${id}`} aria-labelledby={`admin-tab-${id}`} hidden={id !== activeId}>
        {content}
      </div>
    ))}
  </>
}
