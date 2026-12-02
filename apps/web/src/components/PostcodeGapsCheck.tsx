import { useState } from 'react'

import { api, type PostcodeGap } from '../lib/api'
import { POSTCODE_SOURCE_LABEL } from '../lib/postcodes'
import { SettingsSection } from './SettingsSection'

const KIND_LABEL: Record<PostcodeGap['kind'], string> = { RULE: 'Правило адреса', PLACE: 'Адресная книга', STOP: 'Точка тура' }
const keyOf = (gap: PostcodeGap) => `${gap.kind}:${gap.id}`

/**
 * Admin check for addresses saved before every address had to carry its postcode (owner, 02.12.2026): learned places,
 * the fleet's own address book and stops not yet begun. OPS proposes a postcode; nothing is written before «Дополнить».
 */
export function PostcodeGapsCheck() {
  const [gaps, setGaps] = useState<PostcodeGap[] | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<'check' | 'fill' | null>(null)
  const [error, setError] = useState('')
  const [report, setReport] = useState('')

  async function check() {
    setBusy('check'); setError(''); setReport('')
    try {
      const found = await api.checkPostcodeGaps()
      setGaps(found)
      setValues(Object.fromEntries(found.map((gap) => [keyOf(gap), gap.proposal?.postalCode ?? ''])))
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Проверка не удалась.') }
    finally { setBusy(null) }
  }
  async function fill(chosen: PostcodeGap[]) {
    const items = chosen.flatMap((gap) => /^\d{5}$/.test(values[keyOf(gap)] ?? '') ? [{ kind: gap.kind, id: gap.id, postalCode: values[keyOf(gap)]! }] : [])
    if (!items.length) { setError('Впишите индекс из 5 цифр.'); return }
    setBusy('fill'); setError('')
    try {
      const result = await api.fillPostcodes(items)
      const skipped = new Set(result.skipped.map((item) => item.id))
      const done = new Set(items.filter((item) => !skipped.has(item.id)).map((item) => `${item.kind}:${item.id}`))
      setGaps((current) => current?.filter((gap) => !done.has(keyOf(gap))) ?? null)
      setReport([result.filled ? `Дополнено адресов: ${result.filled}.` : '', result.skipped.length ? `Не дополнено: ${result.skipped.length} (${[...new Set(result.skipped.map((item) => item.reason))].join(', ')}).` : ''].filter(Boolean).join(' '))
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Дополнить не удалось.') }
    finally { setBusy(null) }
  }

  const ready = gaps?.filter((gap) => /^\d{5}$/.test(values[keyOf(gap)] ?? '')) ?? []
  return <SettingsSection id="postcode-gaps" titleId="settings-postcode-gaps" title="Адреса без индекса" scope="admin"
    subtitle="Каждый адрес должен быть с индексом. Проверка находит правила, адреса книги и ещё не начатые точки туров без индекса и предлагает индекс; записывается только то, что вы дополните. Точка на карте не сдвигается.">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="secondary-button" onClick={() => void check()} disabled={busy !== null}>{busy === 'check' ? 'Проверяем…' : 'Проверить адреса'}</button>
      {ready.length ? <button type="button" className="primary-button" onClick={() => void fill(ready)} disabled={busy !== null}>{busy === 'fill' ? 'Дополняем…' : `Дополнить все с индексом · ${ready.length}`}</button> : null}
    </div>
    {error ? <p className="quick-order-error" role="alert">{error}</p> : null}
    {report ? <p className="page-subtitle" role="status">{report}</p> : null}
    {gaps && !gaps.length && !report ? <p className="page-subtitle" role="status">У всех адресов есть индекс.</p> : null}
    {gaps?.length ? <table className="rules-table stop-coords-table postcode-gaps-table" role="table">
      <thead><tr role="row"><th role="columnheader">Где</th><th role="columnheader">Адрес</th><th role="columnheader">Индекс</th><th role="columnheader"><span className="sr-only">Действия</span></th></tr></thead>
      <tbody>{gaps.map((gap) => {
        const key = keyOf(gap)
        const value = values[key] ?? ''
        return <tr key={key} role="row">
          <td role="cell"><strong>{gap.title}</strong><span>{KIND_LABEL[gap.kind]}</span></td>
          <td role="cell">{gap.address}</td>
          <td role="cell">
            <input className="field-input postcode-gap-input" inputMode="numeric" maxLength={5} value={value} placeholder="5 цифр" aria-label={`Индекс: ${gap.title}`}
              onChange={(event) => { const digits = event.target.value.replace(/\D/g, '').slice(0, 5); setValues((current) => ({ ...current, [key]: digits })) }} />
            {gap.proposal ? <span>найден {POSTCODE_SOURCE_LABEL[gap.proposal.source] ?? 'OPS'}</span>
              : gap.candidates.length ? <div className="postcode-options" role="group" aria-label={`Подходящие индексы: ${gap.title}`}>{gap.candidates.map((code) =>
                <button key={code} type="button" className="secondary-button" onClick={() => setValues((current) => ({ ...current, [key]: code }))}>{code}</button>)}</div>
                : <span>не найден — впишите</span>}
          </td>
          <td role="cell"><button type="button" className="secondary-button" onClick={() => void fill([gap])} disabled={busy !== null || !/^\d{5}$/.test(value)}>Дополнить</button></td>
        </tr>
      })}</tbody>
    </table> : null}
  </SettingsSection>
}
