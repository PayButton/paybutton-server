import { useEffect, useState } from 'react'
import { useRouter } from 'next/router'
import style from './routeprogress.module.css'

// Only shown if a navigation takes longer than this, so instant ones don't flash it.
const SHOW_AFTER_MS = 150

export default function RouteProgress (): JSX.Element | null {
  const router = useRouter()
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const start = (_url: string, { shallow }: { shallow: boolean }): void => {
      if (shallow) return
      clearTimeout(timer)
      timer = setTimeout(() => setVisible(true), SHOW_AFTER_MS)
    }
    const done = (): void => {
      clearTimeout(timer)
      setVisible(false)
    }
    router.events.on('routeChangeStart', start)
    router.events.on('routeChangeComplete', done)
    router.events.on('routeChangeError', done)
    return () => {
      clearTimeout(timer)
      router.events.off('routeChangeStart', start)
      router.events.off('routeChangeComplete', done)
      router.events.off('routeChangeError', done)
    }
  }, [router.events])

  if (!visible) return null
  return <div className={style.bar} role="progressbar" aria-label="Loading page" />
}
