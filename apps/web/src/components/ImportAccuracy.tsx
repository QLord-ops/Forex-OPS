import { useCallback, useEffect, useState } from 'react'

import { api, type ImportAccuracySummary } from '../lib/api'
import { FIELD_LABEL } from '../lib/field-confidence'
import { SettingsSection } from './SettingsSection'

const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–')

/**
 * Admin card: what the dispatchers changed in the readings before saving them (owner, 02.12.2026). The share saved
 * untouched, the fields corrected most, how the postcodes OPS found held up, and the customers edited most.
 */
export function ImportAccuracy() {
  const [summary, setSummary] = useState<ImportAccuracySummary | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setBusy(true); setError('')
    try { setSummary(await api.importAccuracy()) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Точность не загружена.') }
    finally { setBusy(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const postcodes = summary?.postcodes
  return <SettingsSection id="import-accuracy" titleId="settings-import-accuracy" title="Точность распознавания" scope="admin"
    subtitle={summary?.documents
      ? `По последним ${summary.documents} сохранённым Auftrag: что диспетчеры исправили перед сохранением.`
      : 'Что диспетчеры исправляют в распознанных Auftrag: считается по последним 100 сохранённым.'}>
    {summary?.documents ? <>
      <p className="speed-verdict" role="status">Без правок сохранено {percent(summary.withoutEdits, summary.documents)} — {summary.withoutEdits} из {summary.documents}</p>
      <h4 className="settings-subtitle">Что правят чаще всего</h4>
      <dl className="speed-rows">{summary.fields.slice(0, 6).map((row) => <div key={row.field} className="contents">
        <dt>{(FIELD_LABEL as Record<string, string>)[row.field] ?? row.field}</dt><dd>{percent(row.changed, row.shown)} · {row.changed} из {row.shown}</dd>
      </div>)}</dl>
      {postcodes ? <>
        <h4 className="settings-subtitle">Индексы</h4>
        <dl className="speed-rows">
          <div className="contents"><dt>Найдено OPS (не напечатаны в Auftrag)</dt><dd>{postcodes.foundByOps}</dd></div>
          <div className="contents"><dt>Из них диспетчер исправил</dt><dd>{postcodes.foundByOps ? `${postcodes.changedByDispatcher} · ${percent(postcodes.changedByDispatcher, postcodes.foundByOps)}` : '–'}</dd></div>
          <div className="contents"><dt>Вписаны диспетчером</dt><dd>{postcodes.addedByDispatcher}</dd></div>
        </dl>
      </> : null}
      {summary.customers.length ? <>
        <h4 className="settings-subtitle">Заказчики с правками</h4>
        <dl className="speed-rows">{summary.customers.map((customer) => <div key={customer.name} className="contents">
          <dt>{customer.name}</dt><dd>{percent(customer.edited, customer.documents)} · {customer.edited} из {customer.documents}</dd>
        </div>)}</dl>
      </> : null}
    </> : null}
    {summary && !summary.documents ? <p className="page-subtitle" role="status">Сохранённых Auftrag с разбором пока нет.</p> : null}
    {error ? <p className="quick-order-error" role="alert">{error}</p> : null}
    <div><button type="button" className="secondary-button" onClick={() => void load()} disabled={busy}>{busy ? 'Считаем…' : 'Обновить'}</button></div>
  </SettingsSection>
}
