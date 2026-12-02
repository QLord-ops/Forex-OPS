import { AlertTriangle } from 'lucide-react'
import { useEffect, useId, useState } from 'react'

import { addressWithPostcode, postcodeOf, POSTCODE_SOURCE_LABEL } from '../lib/postcodes'

/**
 * The postcode of a stop as its own field (owner, 02.12.2026): read from the address, written back into it. Empty is
 * red and blocks saving; one OPS found itself is yellow until the dispatcher has seen it; several candidates are buttons.
 */
export function PostcodeField({ address, city, onChange, foundBy, candidates = [], label = 'Индекс', stopNumber, required = true, inputClassName = 'field-input' }: {
  address: string
  city?: string | null
  onChange: (address: string) => void
  /** Where OPS took the postcode from when the Auftrag did not print it (REGISTER, ADDRESS_BOOK, …). */
  foundBy?: string | null
  candidates?: string[]
  label?: string
  stopNumber?: number
  /** A saved stop nobody changed may stay without one for now: a yellow hint instead of a block. */
  required?: boolean
  inputClassName?: string
}) {
  const id = useId()
  const current = postcodeOf(address, city) ?? ''
  const [text, setText] = useState(current)
  useEffect(() => { setText(current) }, [current])
  const missing = !current
  const offered = missing ? candidates.filter((code) => /^\d{5}$/.test(code)) : []
  const name = stopNumber ? `${label} точки ${stopNumber}` : label

  function type(value: string) {
    const digits = value.replace(/\D/g, '').slice(0, 5)
    setText(digits)
    if (digits.length === 5 || (!digits && current)) onChange(addressWithPostcode(address, digits, city))
  }

  return <div className={missing ? (required ? 'field-state-doubt' : 'field-state-check') : foundBy ? 'field-state-check' : ''}>
    <label className="block" htmlFor={id}><span className="field-label">{label}</span></label>
    <input id={id} className={inputClassName} inputMode="numeric" autoComplete="postal-code" maxLength={5} value={text} placeholder="5 цифр"
      aria-label={name} aria-invalid={missing && required} onChange={(event) => type(event.target.value)} />
    {missing ? <span className={`field-note ${required ? 'field-note-doubt' : 'field-note-check'}`} role="note">{required ? <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> : null}
      <span>{!required ? 'Нет индекса — старый адрес, лучше вписать' : offered.length ? 'Нет индекса: выберите или впишите' : 'Нет индекса: впишите 5 цифр'}</span></span>
      : foundBy ? <span className="field-note field-note-check" role="note"><span>Не напечатан — найден {POSTCODE_SOURCE_LABEL[foundBy] ?? 'OPS'}; проверьте</span></span> : null}
    {offered.length ? <div className="postcode-options" role="group" aria-label={`Подходящие индексы${stopNumber ? ` для точки ${stopNumber}` : ''}`}>
      {offered.map((code) => <button key={code} type="button" className="secondary-button" onClick={() => onChange(addressWithPostcode(address, code, city))}>{code}</button>)}
    </div> : null}
  </div>
}
