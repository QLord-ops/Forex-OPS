import { CheckCircle2, MapPin, Plus, Save, Trash2 } from 'lucide-react'
import type { FormEvent } from 'react'
import { AddressInput } from '../components/AddressInput'
import { suggestionAddress, suggestionProvider } from '../lib/address-book'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'

import { ErrorState, LoadingState } from '../components/States'
import { usePolling } from '../hooks/usePolling'
import { api } from '../lib/api'
import type { CreateTourStopInput, GeocodeResult, StopType, Tour } from '../types/domain'
import { berlinLocalToIso, isoToBerlinLocal } from '../lib/berlin-time'
import { sharedTerminLeadIndex } from '../lib/tours'
import { PostcodeField } from '../components/PostcodeField'
import { missingPostcodeText, postcodeOf } from '../lib/postcodes'

interface StopDraft {
  id: string
  type: StopType
  company: string
  address: string
  city: string
  appointmentAt: string
  serviceMinMinutes: number
  serviceMaxMinutes: number
  geocode?: GeocodeResult
  geocodeError?: string
  terminSharedWithStopId?: string | null
  /** Where OPS took the postcode from when the address had none. */
  foundBy?: string | null
}

/** Unloading and loading at one plant go under one Termin: the second stop says whose Termin it follows. */
function SharedTerminHint({ stops, index }: { stops: StopDraft[]; index: number }) {
  // A retyped or re-picked address is no longer known to be the same place.
  const lead = sharedTerminLeadIndex(stops.map((stop) => ({ ...stop, moved: stop.geocode?.provider !== 'saved' })), index)
  if (lead < 0) return null
  const at = stops[lead].appointmentAt
  return <p className="mb-2 text-sm text-slate-600">Общий Termin с точкой {lead + 1}{at ? ` · ${at.slice(8, 10)}.${at.slice(5, 7)} ${at.slice(11, 16)}` : ''} — одно место, свой срок нужен только при отдельном окне.</p>
}

export function EditTourPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  // Back to where the editor was opened from (the truck card), else the tour list.
  const back = typeof (location.state as { back?: unknown } | null)?.back === 'string' && (location.state as { back: string }).back.startsWith('/') ? (location.state as { back: string }).back : '/tours'
  const vehicles = usePolling(api.vehicles, 0)
  const [tour, setTour] = useState<Tour | null>(null)
  const [vehicleId, setVehicleId] = useState('')
  const [orderNumber, setOrderNumber] = useState('')
  const [trailerPlate, setTrailerPlate] = useState('')
  const [tourRemarks, setTourRemarks] = useState('')
  const [stops, setStops] = useState<StopDraft[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [geocodingStopId, setGeocodingStopId] = useState<string | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const geocodeGeneration = useRef(new Map<string, number>())

  useEffect(() => {
    let active = true
    setLoading(true)
    api.tour(id)
      .then((loaded) => {
        if (!active) return
        setTour(loaded)
        setVehicleId(loaded.vehicleId)
        setOrderNumber(loaded.orderNumber)
        setTrailerPlate(loaded.trailerPlate ?? '')
        setTourRemarks(loaded.tourRemarks ?? '')
        setStops(
          (loaded.stops ?? []).map((stop) => ({
            id: stop.id,
            type: stop.type,
            company: stop.company ?? '',
            address: stop.address,
            city: stop.city ?? '',
            appointmentAt: isoToBerlinLocal(stop.appointmentAt),
            terminSharedWithStopId: stop.terminSharedWithStopId ?? null,
            serviceMinMinutes: stop.serviceMinMinutes ?? 60,
            serviceMaxMinutes: stop.serviceMaxMinutes ?? 120,
            geocode: {
              address: stop.address,
              latitude: stop.latitude,
              longitude: stop.longitude,
              provider: 'saved'
            }
          }))
        )
      })
      .catch((cause) => active && setError(cause as Error))
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [id])

  const savedStopIds = useMemo(() => new Set((tour?.stops ?? []).map((stop) => stop.id)), [tour])
  // A new stop, or a saved one whose place changed, needs its postcode (owner, 02.12.2026); an old one nobody touched may wait.
  const changedPlace = (stop: StopDraft) => {
    const saved = tour?.stops?.find((item) => item.id === stop.id)
    return !saved || saved.address.trim() !== stop.address.trim() || (saved.city ?? '').trim() !== stop.city.trim()
  }
  const noPostcode = stops.flatMap((stop, index) => changedPlace(stop) && !postcodeOf(stop.address, stop.city) ? [index + 1] : [])
  const canSubmit = useMemo(
    () => noPostcode.length === 0 && Boolean(vehicleId && orderNumber.trim() && stops.length >= 2 && stops.every((stop) =>
      stop.geocode
      && stop.serviceMinMinutes >= 0
      && stop.serviceMaxMinutes >= stop.serviceMinMinutes
    )),
    [orderNumber, stops, vehicleId, noPostcode.length]
  )

  function updateStop(stopId: string, patch: Partial<StopDraft>) {
    if (patch.address !== undefined) geocodeGeneration.current.set(stopId, (geocodeGeneration.current.get(stopId) ?? 0) + 1)
    setStops((current) =>
      current.map((stop) =>
        stop.id === stopId
          ? { ...stop, ...patch, geocode: patch.address !== undefined || patch.city !== undefined ? undefined : stop.geocode, geocodeError: undefined }
          : stop
      )
    )
  }

  function addStop(type: StopType) {
    setStops((current) => [
      ...current,
      { id: crypto.randomUUID(), type, company: '', address: '', city: '', appointmentAt: '', serviceMinMinutes: 60, serviceMaxMinutes: 120 }
    ])
  }

  async function handleGeocode(stopId: string) {
    const stop = stops.find((item) => item.id === stopId)
    if (!stop?.address.trim()) return
    const generation = (geocodeGeneration.current.get(stopId) ?? 0) + 1
    geocodeGeneration.current.set(stopId, generation)
    setGeocodingStopId(stopId)
    setError(null)
    try {
      // The same lookup as the Auftrag window, with the town, the company and the postcode (owner, 02.12.2026).
      const result = await api.resolveAddress({ address: stop.address.trim(), city: stop.city.trim() || null, company: stop.company.trim() || null })
      if (geocodeGeneration.current.get(stopId) !== generation) return
      const address = result.postcode && result.postcode.source !== 'PRINTED' ? result.sourceAddress : stop.address
      setStops((current) => current.map((item) => (item.id === stopId && item.address === stop.address
        ? { ...item, address, geocode: { ...result, address: result.resolvedAddress }, foundBy: result.postcode?.source === 'PRINTED' ? null : result.postcode?.source ?? null } : item)))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Адрес не найден.'
      if (geocodeGeneration.current.get(stopId) !== generation) return
      setStops((current) => current.map((item) => (item.id === stopId ? { ...item, geocodeError: message } : item)))
    } finally {
      setGeocodingStopId(null)
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (noPostcode.length) { setError(new Error(missingPostcodeText(noPostcode))); return }
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      await api.updateTour(id, {
        vehicleId,
        orderNumber: orderNumber.trim(),
        trailerPlate: trailerPlate.trim() || null,
        tourRemarks: tourRemarks.trim() || null,
        // The server keeps fields this form does not show (LDM, references, windows) by stop id.
        version: tour?.planVersion,
        stops: stops.map((stop, index): CreateTourStopInput => ({
          id: savedStopIds.has(stop.id) ? stop.id : undefined,
          sequence: index + 1,
          type: stop.type,
          company: stop.company.trim() || undefined,
          // The dispatcher's address, not the map's label of it.
          address: stop.address.trim(),
          city: stop.city.trim() || undefined,
          latitude: stop.geocode!.latitude,
          longitude: stop.geocode!.longitude,
          appointmentAt: stop.appointmentAt ? berlinLocalToIso(stop.appointmentAt) : null,
          serviceMinMinutes: stop.serviceMinMinutes,
          serviceMaxMinutes: stop.serviceMaxMinutes
        }))
      })
      navigate(back)
    } catch (cause) {
      setError(cause as Error)
    } finally {
      setSubmitting(false)
    }
  }

  if (loading || (vehicles.loading && !vehicles.data)) return <LoadingState label="План маршрута загружается" />
  if (error && !tour) return <ErrorState error={error} />
  if (!tour) return <ErrorState error={new Error('Маршрут не найден.')} />

  return (
    <form className="space-y-5 pb-56" onSubmit={handleSubmit}>
      <div className="min-w-0">
        <h2 className="page-title">Изменить маршрут</h2>
        <p className="page-subtitle">Тур в очереди можно менять, пока по нему нет событий. Следующий тур машины поедет от новой последней точки.</p>
      </div>

      <section className="work-surface p-4">
        <div className="grid gap-4 md:grid-cols-[220px_1fr]">
          <label>
            <span className="field-label">Грузовик</span>
            <select className="field-input" value={vehicleId} onChange={(event) => setVehicleId(event.target.value)} required>
              {vehicles.data?.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>{vehicle.vehicleNumber}</option>
              ))}
            </select>
          </label>
          <label>
            <span className="field-label">Номер заказа</span>
            <input className="field-input" value={orderNumber} onChange={(event) => setOrderNumber(event.target.value)} required />
          </label>
          <label>
            <span className="field-label">Прицеп</span>
            <input className="field-input" value={trailerPlate} maxLength={100} onChange={(event) => setTrailerPlate(event.target.value)} placeholder="Номер прицепа" />
          </label>
          <label className="md:col-span-2">
            <span className="field-label">Tourbemerkung</span>
            <textarea className="field-input" rows={3} value={tourRemarks} maxLength={4000} onChange={(event) => setTourRemarks(event.target.value)} />
          </label>
        </div>
      </section>

      <section className="work-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div>
            <h3 className="font-semibold">Будущие точки</h3>
            <p className="text-sm text-slate-500">Повторно проверьте изменённые адреса перед сохранением. Сроки необязательны.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="secondary-button" onClick={() => addStop('LOAD')}><Plus className="h-4 w-4" /> Добавить загрузку</button>
            <button type="button" className="secondary-button" onClick={() => addStop('UNLOAD')}><Plus className="h-4 w-4" /> Добавить выгрузку</button>
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          {stops.map((stop, index) => (
            <div key={stop.id} className="grid gap-3 px-4 py-4 xl:grid-cols-[72px_130px_1fr_1fr_170px_110px_150px_120px_120px_44px]">
              <div><span className="field-label">№</span><div className="flex h-10 items-center text-lg font-bold">{index + 1}</div></div>
              <label><span className="field-label">Тип</span><select className="field-input" value={stop.type} onChange={(event) => updateStop(stop.id, { type: event.target.value as StopType })}><option value="LOAD">Загрузка</option><option value="UNLOAD">Выгрузка</option></select></label>
              <label><span className="field-label">Компания</span><input className="field-input" value={stop.company} onChange={(event) => updateStop(stop.id, { company: event.target.value })} /></label>
              <label><span className="field-label">Адрес</span><AddressInput value={stop.address} onChange={(value) => updateStop(stop.id, { address: value })} required placeholder="Фирма, улица или город"
                onPick={(item) => setStops((current) => current.map((entry) => entry.id === stop.id ? { ...entry, company: entry.company.trim() || item.company || '', address: suggestionAddress(item), city: item.city ?? entry.city, geocode: { address: suggestionAddress(item), latitude: item.latitude, longitude: item.longitude, city: item.city, provider: suggestionProvider(item) }, geocodeError: undefined } : entry))} /></label>
              <label><span className="field-label">Город</span><input className="field-input" value={stop.city} onChange={(event) => updateStop(stop.id, { city: event.target.value })} placeholder="Город неизвестен" /></label>
              <PostcodeField address={stop.address} city={stop.city} onChange={(address) => updateStop(stop.id, { address })} foundBy={stop.foundBy} stopNumber={index + 1} required={changedPlace(stop)} />
              <label><span className="field-label">Срок</span><input className="field-input" type="datetime-local" value={stop.appointmentAt} onChange={(event) => updateStop(stop.id, { appointmentAt: event.target.value })} /></label>
              <label><span className="field-label">Стоянка мин.</span><input className="field-input" type="number" min={0} step={5} value={stop.serviceMinMinutes} onChange={(event) => updateStop(stop.id, { serviceMinMinutes: Number(event.target.value) })} /></label>
              <label><span className="field-label">Стоянка макс.</span><input className="field-input" type="number" min={0} step={5} value={stop.serviceMaxMinutes} onChange={(event) => updateStop(stop.id, { serviceMaxMinutes: Number(event.target.value) })} /></label>
              <div><span className="field-label">Координаты</span><button type="button" className="secondary-button w-full" onClick={() => void handleGeocode(stop.id)} disabled={!stop.address.trim() || geocodingStopId === stop.id}><MapPin className="h-4 w-4" /> Проверить</button></div>
              <div className="flex items-end"><button type="button" className="danger-button min-h-10 px-2" onClick={() => setStops((current) => current.filter((item) => item.id !== stop.id))} disabled={stops.length <= 2} aria-label="Удалить точку"><Trash2 className="h-4 w-4" /></button></div>
              <div className="xl:col-start-3 xl:col-end-11">
                <SharedTerminHint stops={stops} index={index} />
                {stop.geocode ? <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"><CheckCircle2 className="h-4 w-4" />{stop.geocode.address} · {stop.geocode.latitude.toFixed(5)}, {stop.geocode.longitude.toFixed(5)}</div> : stop.geocodeError ? <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{stop.geocodeError}</div> : <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">Проверьте адрес повторно.</div>}
              </div>
            </div>
          ))}
        </div>
      </section>

      {error ? <ErrorState error={error} /> : null}
      <div className="flex justify-end gap-2">
        <button type="button" className="secondary-button" onClick={() => navigate('/tours')}>Отмена</button>
        <button className="primary-button" disabled={!canSubmit || submitting}><Save className="h-4 w-4" /> Сохранить изменения</button>
      </div>
    </form>
  )
}
