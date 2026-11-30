import { Download } from 'lucide-react'
import { useState } from 'react'
import { berlinDayKey, shiftDay, type AnalyticsPeriod } from '../../lib/analytics'

const PRESETS = [
  { label: '7 дней', days: 7 },
  { label: '30 дней', days: 30 },
  { label: '90 дней', days: 90 }
]

/** The period of a report in Berlin days, with the usual spans one click away and the Excel of what is shown. */
export function PeriodPicker({ period, onChange, onDownload }: { period: AnalyticsPeriod; onChange: (period: AnalyticsPeriod) => void; onDownload?: () => Promise<void> }) {
  const today = berlinDayKey()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = PRESETS.find((preset) => period.to === today && period.from === shiftDay(today, -(preset.days - 1)))
  async function download() {
    if (!onDownload) return
    setBusy(true); setError(null)
    try { await onDownload() } catch (cause) { setError(cause instanceof Error ? cause.message : 'Excel не скачался.') } finally { setBusy(false) }
  }
  return <div className="analytics-period">
    <div className="analytics-presets" role="group" aria-label="Период">
      {PRESETS.map((preset) => <button key={preset.days} type="button" aria-pressed={active === preset}
        className={active === preset ? 'analytics-preset analytics-preset-active' : 'analytics-preset'}
        onClick={() => onChange({ from: shiftDay(today, -(preset.days - 1)), to: today })}>{preset.label}</button>)}
    </div>
    <label className="analytics-date"><span className="field-label">С</span>
      <input className="field-input" type="date" value={period.from} max={period.to} onChange={(event) => event.target.value && onChange({ ...period, from: event.target.value })} />
    </label>
    <label className="analytics-date"><span className="field-label">По</span>
      <input className="field-input" type="date" value={period.to} min={period.from} max={today} onChange={(event) => event.target.value && onChange({ ...period, to: event.target.value })} />
    </label>
    {onDownload ? <button type="button" className="secondary-button analytics-download" disabled={busy} onClick={() => void download()}>
      <Download className="h-4 w-4" aria-hidden="true" />{busy ? 'Готовлю Excel…' : 'Скачать Excel'}
    </button> : null}
    {error ? <p className="analytics-error" role="alert">{error}</p> : null}
  </div>
}
