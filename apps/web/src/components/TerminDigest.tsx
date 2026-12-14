import { CalendarClock, Check, Copy, Mail, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { api, customersApi } from '../lib/api'
import { byTruck, draftTerminRequest, dueDigestSlot, terminMissingStore, terminPlace, useMissingTermins, type MissingTermin } from '../lib/termin-missing'
import './termin-digest.css'

const SEEN_KEY = 'ops-termin-digest-seen'
const seenSlot = () => { try { return localStorage.getItem(SEEN_KEY) } catch { return null } }

/**
 * The trucks that still wait for a required Termin (owner, 14.12.2026). The window comes up by itself at 16:15, 16:30,
 * 16:45 and 17:00 on weekdays while any is left, top centre on every page; the figure «Termin нет» over the map opens
 * the same list at any time. «Понятно» puts it away until the next slot.
 */
export function TerminDigest() {
  const { items, slots, open } = useMissingTermins()
  const [slot, setSlot] = useState<string | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()

  const load = useCallback(async () => {
    try {
      const answer = await api.missingTermins()
      // An answer of another shape (an older server during a rollout) is an empty list, never a broken page.
      const result = { items: Array.isArray(answer?.items) ? answer.items : [], slots: Array.isArray(answer?.slots) ? answer.slots : [] }
      terminMissingStore.set(result.items, result.slots)
      return result
    } catch { return null }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { void load() }, 60_000)
    const onChange = () => { void load() }
    window.addEventListener('ops:data-changed', onChange)
    return () => { window.clearInterval(timer); window.removeEventListener('ops:data-changed', onChange) }
  }, [load])

  // The slot is checked against the clock twice a minute; the list is read again at that moment, so a Termin that came
  // a minute ago no longer brings the window up.
  useEffect(() => {
    if (!slots.length) return
    const check = () => {
      const due = dueDigestSlot(slots)
      if (!due || due === slot || due === seenSlot()) return
      void load().then((result) => { if (result?.items.length) setSlot(due); else if (result) setSlot(null) })
    }
    check()
    const timer = window.setInterval(check, 20_000)
    return () => window.clearInterval(timer)
  }, [load, slot, slots])

  // The push of a slot opens the page with the list.
  useEffect(() => {
    if (searchParams.get('termin') !== 'missing') return
    terminMissingStore.open()
    const next = new URLSearchParams(searchParams)
    next.delete('termin')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  const shown = open || (slot !== null && slot !== seenSlot())
  const close = useCallback(() => {
    if (slot) { try { localStorage.setItem(SEEN_KEY, slot) } catch { /* the window then comes back at the next check */ } }
    setSlot(null)
    terminMissingStore.close()
  }, [slot])
  useEffect(() => {
    if (!shown) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close, shown])

  if (!shown) return null
  const trucks = byTruck(items)
  return <section className="termin-digest" role="dialog" aria-labelledby="termin-digest-title">
    <header className="termin-digest-head">
      <CalendarClock className="h-4 w-4" aria-hidden="true" />
      <h2 id="termin-digest-title">{trucks.length ? `Termin нет: ${trucks.length} ${trucks.length === 1 ? 'машина' : 'маш.'}` : 'Все Termin на месте'}</h2>
      {slot ? <span className="termin-digest-slot">сводка {slot.slice(11)}</span> : null}
      <button type="button" className="icon-button icon-button-compact" onClick={close} aria-label="Закрыть"><X className="h-4 w-4" /></button>
    </header>
    {trucks.length ? <ul className="termin-digest-list">
      {trucks.map((truck) => <li key={truck.vehicleId}>
        <button type="button" className="termin-digest-truck" onClick={() => navigate(`/?vehicleId=${encodeURIComponent(truck.vehicleId)}&card=${encodeURIComponent(truck.vehicleId)}`)} title="Открыть машину">
          LKW {truck.vehicleNumber}{truck.licensePlate ? <span>{truck.licensePlate}</span> : null}
        </button>
        {truck.stops.map((item) => <TerminRequest key={item.stopId} item={item} />)}
      </li>)}
    </ul> : <p className="termin-digest-empty">У ваших машин нет точек, которые ждут обязательный Termin.</p>}
    <footer className="termin-digest-foot">
      <p>Только точки заказчиков, которые всегда присылают Termin, до конца следующего рабочего дня.</p>
      <button type="button" className="primary-button compact-button" onClick={close}>Понятно</button>
    </footer>
  </section>
}

/** One waiting stop and its letter: the German text opens under the line, to copy or to send from the dispatcher's mail. */
function TerminRequest({ item }: { item: MissingTermin }) {
  const [writing, setWriting] = useState(false)
  const [to, setTo] = useState('')
  const [draft, setDraft] = useState(() => draftTerminRequest(item))
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!writing || !item.customerId) return
    let alive = true
    customersApi.get(item.customerId).then((customer) => { if (alive) setTo((current) => current || (customer.profile.notify?.emails ?? []).join(', ')) }).catch(() => undefined)
    return () => { alive = false }
  }, [item.customerId, writing])

  const recipients = to.split(/[,;\s]+/).map((value) => value.trim()).filter(Boolean)
  async function copy() {
    try {
      await navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`)
      setNote({ error: false, text: 'Текст скопирован' })
    } catch { setNote({ error: true, text: 'Браузер не дал скопировать: выделите текст и скопируйте сами.' }) }
  }
  function openMail() {
    window.location.href = `mailto:${recipients.map(encodeURIComponent).join(',')}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`
  }

  return <div className="termin-digest-stop">
    <p>
      <strong>{item.type === 'LOAD' ? 'Загрузка' : 'Выгрузка'} · {terminPlace(item)}</strong>
      <span>Auftrag {item.orderNumber}{item.customerName ? ` · ${item.customerName}` : ''}{item.tourStatus === 'QUEUED' ? ' · в очереди' : ''}</span>
    </p>
    <button type="button" className="secondary-button compact-button" aria-expanded={writing} onClick={() => setWriting((value) => !value)}>
      <Mail className="h-4 w-4" aria-hidden="true" />Запросить Termin
    </button>
    {writing ? <div className="termin-digest-letter">
      <label><span>Кому</span><input type="text" inputMode="email" value={to} onChange={(event) => setTo(event.target.value)} placeholder="dispo@kunde.de" /></label>
      <label><span>Тема</span><input value={draft.subject} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} /></label>
      <label><span className="sr-only">Текст</span><textarea rows={8} value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} /></label>
      {note ? <p role={note.error ? 'alert' : 'status'} className={note.error ? 'termin-digest-error' : 'termin-digest-done'}>{note.error ? null : <Check className="h-3.5 w-3.5" aria-hidden="true" />}{note.text}</p> : null}
      <div className="termin-digest-actions">
        <button type="button" className="secondary-button compact-button" onClick={() => void copy()}><Copy className="h-4 w-4" aria-hidden="true" />Копировать</button>
        <button type="button" className="primary-button compact-button" onClick={openMail} disabled={!recipients.length} title={recipients.length ? undefined : 'Впишите адрес заказчика'}><Mail className="h-4 w-4" aria-hidden="true" />Открыть в почте</button>
      </div>
    </div> : null}
  </div>
}
