import { Check, ExternalLink, LifeBuoy, Plus, X } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'

import { api } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { TICKET_KIND, ticketLines, ticketStore, useTickets, type Ticket } from '../lib/tickets'
import './termin-digest.css'
import './tickets.css'

/**
 * Tickets (owner, 14.12.2026): Auftrag that were not read or kept a red address, and what the dispatchers report by
 * hand. The figure «тикетов» over the map opens the list; every dispatcher sees it, reports a problem and closes one.
 */
export function Tickets() {
  const { tickets, open } = useTickets()
  const [reporting, setReporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const result = await api.tickets()
      // An answer of another shape (an older server during a rollout) is an empty list, never a broken page.
      ticketStore.set(Array.isArray(result?.tickets) ? result.tickets : [], typeof result?.open === 'number' ? result.open : 0)
    } catch { /* the figure keeps its last value; the next round reads again */ }
  }, [])
  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { void load() }, 60_000)
    const onChange = () => { void load() }
    window.addEventListener('ops:data-changed', onChange)
    return () => { window.clearInterval(timer); window.removeEventListener('ops:data-changed', onChange) }
  }, [load])
  useEffect(() => { if (open) void load() }, [load, open])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') ticketStore.close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) return null
  const waiting = tickets.filter((ticket) => ticket.status === 'OPEN')
  const done = tickets.filter((ticket) => ticket.status === 'RESOLVED')
  async function resolve(id: string) {
    setError(null)
    try { await api.resolveTicket(id); await load() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Тикет не закрыт.') }
  }
  return <section className="termin-digest tickets" role="dialog" aria-labelledby="tickets-title">
    <header className="termin-digest-head tickets-head">
      <LifeBuoy className="h-4 w-4" aria-hidden="true" />
      <h2 id="tickets-title">Тикеты{waiting.length ? `: ${waiting.length}` : ''}</h2>
      <button type="button" className="secondary-button compact-button" aria-expanded={reporting} onClick={() => setReporting((value) => !value)}><Plus className="h-4 w-4" aria-hidden="true" />Сообщить о проблеме</button>
      <button type="button" className="icon-button icon-button-compact" onClick={ticketStore.close} aria-label="Закрыть"><X className="h-4 w-4" /></button>
    </header>
    <div className="tickets-body">
      {reporting ? <ReportForm onDone={async () => { setReporting(false); await load() }} /> : null}
      {error ? <p role="alert" className="termin-digest-error">{error}</p> : null}
      {waiting.length ? <ul className="termin-digest-list">{waiting.map((ticket) => <TicketRow key={ticket.id} ticket={ticket} onResolve={() => void resolve(ticket.id)} />)}</ul>
        : <p className="termin-digest-empty">Открытых тикетов нет.</p>}
      {done.length ? <details className="tickets-done"><summary>Закрыты за неделю: {done.length}</summary>
        <ul className="termin-digest-list">{done.map((ticket) => <TicketRow key={ticket.id} ticket={ticket} />)}</ul>
      </details> : null}
    </div>
  </section>
}

function TicketRow({ ticket, onResolve }: { ticket: Ticket; onResolve?: () => void }) {
  return <li className="tickets-row">
    <p className="tickets-kind">{TICKET_KIND[ticket.kind]}<span>{formatDateTime(ticket.createdAt)}{ticket.createdBy ? ` · ${ticket.createdBy}` : ''}</span></p>
    <strong>{ticket.title}</strong>
    {ticketLines(ticket).map((line) => <p key={line} className="tickets-line">{line}</p>)}
    <div className="tickets-actions">
      {ticket.githubIssueUrl ? <a className="secondary-button compact-button" href={ticket.githubIssueUrl} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4" aria-hidden="true" />GitHub</a> : null}
      {onResolve ? <button type="button" className="secondary-button compact-button" onClick={onResolve}><Check className="h-4 w-4" aria-hidden="true" />Закрыть тикет</button> : null}
    </div>
  </li>
}

function ReportForm({ onDone }: { onDone: () => Promise<void> }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  async function submit(event: FormEvent) {
    event.preventDefault()
    setState({ busy: true, error: null })
    try {
      await api.reportTicket({ title: title.trim(), ...(description.trim() ? { description: description.trim() } : {}) })
      await onDone()
    } catch (cause) { setState({ busy: false, error: cause instanceof Error ? cause.message : 'Тикет не сохранён.' }) }
  }
  return <form className="termin-digest-letter tickets-form" onSubmit={(event) => void submit(event)}>
    <label><span>Что</span><input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={140} placeholder="Коротко: что не работает" autoFocus /></label>
    <label><span className="sr-only">Подробности</span><textarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} placeholder="Подробности: машина, Auftrag, что ожидали" /></label>
    {state.error ? <p role="alert" className="termin-digest-error">{state.error}</p> : null}
    <div className="termin-digest-actions"><button type="submit" className="primary-button compact-button" disabled={state.busy || title.trim().length < 3}>Создать тикет</button></div>
  </form>
}
