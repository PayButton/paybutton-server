import React, { useEffect, useState } from 'react'
import moment from 'moment'
import type { HealthReport, NetworkHealth } from 'services/healthService'
import style from './status.module.css'

const POLL_INTERVAL_MS = 30000

const NETWORK_TITLES: Record<string, string> = {
  ecash: 'eCash (XEC)',
  bitcoincash: 'Bitcoin Cash (BCH)'
}

interface Row {
  name: string
  state: 'ok' | 'down' | 'maintenance'
  detail?: string
}

function networkRow (slug: string, n: NetworkHealth): Row {
  const name = NETWORK_TITLES[slug] ?? slug
  if (n.maintenance) return { name, state: 'maintenance', detail: 'Under maintenance' }
  if (n.chronik?.ok !== true) return { name, state: 'down', detail: 'Blockchain indexer unreachable' }
  if (n.websocket?.ok !== true) return { name, state: 'down', detail: 'Not receiving live updates' }
  if (n.ingestion?.ok !== true) return { name, state: 'down', detail: 'New transactions are delayed' }
  return { name, state: 'ok', detail: n.chronik.tipHeight !== undefined ? `Block ${n.chronik.tipHeight.toLocaleString()}` : undefined }
}

function rows (report: HealthReport): Row[] {
  return [
    { name: 'Database', state: report.checks.database.ok ? 'ok' : 'down' },
    { name: 'Cache', state: report.checks.redis.ok ? 'ok' : 'down' },
    ...Object.entries(report.checks.networks).map(([slug, n]) => networkRow(slug, n))
  ]
}

const STATE_LABELS = {
  ok: 'Operational',
  down: 'Outage',
  maintenance: 'Maintenance'
}

export default function Status (): JSX.Element {
  const [report, setReport] = useState<HealthReport | undefined>()
  const [error, setError] = useState(false)

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      try {
        // A failing check answers 503 with the same body, so don't use res.ok here.
        const res = await fetch('/api/health')
        const json = await res.json()
        if (cancelled) return
        if (json.checks === undefined) throw new Error('incomplete health report')
        setReport(json)
        setError(false)
      } catch {
        if (!cancelled) setError(true)
      } finally {
        if (!cancelled) timer = setTimeout(() => { void load() }, POLL_INTERVAL_MS)
      }
    }
    void load()
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [])

  return (
    <div className={style.status_ctn}>
      <h2>PayButton Status</h2>
      {report === undefined && !error && <p>Loading…</p>}
      {report === undefined && error && <p className={`${style.summary} ${style.down}`}>Unable to reach the server.</p>}
      {report !== undefined && <>
        <p className={`${style.summary} ${report.status === 'ok' ? style.ok : style.down}`}>
          {report.status === 'ok' ? 'All systems operational' : 'Some systems are experiencing problems'}
        </p>
        {error && <p className={style.down}>Last refresh failed, showing the previous result.</p>}
        <table className={style.status_table}>
          <tbody>
            {rows(report).map(r => (
              <tr key={r.name}>
                <td>{r.name}</td>
                <td className={style[r.state]}>{STATE_LABELS[r.state]}</td>
                <td className={style.meta}>{r.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={style.meta}>Checked {moment(report.checkedAt).fromNow()}. Refreshes every {POLL_INTERVAL_MS / 1000}s.</p>
      </>}
    </div>
  )
}
