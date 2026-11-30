import { CalendarDays, Download } from 'lucide-react'
import { useState } from 'react'
import { berlinDayKey, shiftDay, type AnalyticsPeriod } from '../../lib/analytics'

const PRESETS = [
  { label: '7 дней', days: 7 },
  { label: '30 дней', days: 30 },
  { label: '90 дней', days: 90 }
]

/** The period of a report in Berlin days: the usual spans one click away, own dates beside them, and the Excel of what is shown. */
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
  return <>
    <div className="analytics-segment" role="group" aria-label="Период">
      {PRESETS.map((preset) => <button key={preset.days} type="button" aria-pressed={active === preset}
        onClick={() => onChange({ from: shiftDay(today, -(preset.days - 1)), to: today })}>{preset.label}</button>)}
    </div>
    <div className="analytics-dates">
      <CalendarDays className="h-4 w-4" aria-hidden="true" />
      <input type="date" aria-label="С" value={period.from} max={period.to} onChange={(event) => event.target.value && onChange({ ...period, from: event.target.value })} />
      <span aria-hidden="true">–</span>
      <input type="date" aria-label="По" value={period.to} min={period.from} max={today} onChange={(event) => event.target.value && onChange({ ...period, to: event.target.value })} />
    </div>
    {onDownload ? <button type="button" className="analytics-excel" disabled={busy} onClick={() => void download()}>
      <Download className="h-4 w-4" aria-hidden="true" />{busy ? 'Готовлю…' : 'Excel'}
    </button> : null}
    {error ? <p className="analytics-error" role="alert">{error}</p> : null}
  </>
}
