import { AbbreviationQuestion } from './AbbreviationQuestion'
import { copyIntoMemory, UNREADABLE_FILE_TEXT } from '../lib/file-copy'
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, FileText, FileUp, LoaderCircle, MapPin, Pencil, Plus, RefreshCw, Route, Search, Trash2, X } from 'lucide-react'
import type { ChangeEvent, DragEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { api } from '../lib/api'
import { formatAppointment } from '../lib/format'
import type { MapRoutePreview } from '../lib/route-preview'
import { vehicleMatch } from '../lib/vehicle-match'
import { RouteBuilder } from './RouteBuilder'
import { AddressInput } from './AddressInput'
import { suggestionAddress, suggestionResolution, type AddressSuggestion } from '../lib/address-book'
import { AppointmentReview } from './AppointmentReview'
import { CopyForDriver } from './CopyForDriver'
import { ImportCustomerNote, ImportCustomerSelect } from './ImportCustomer'
import { ConfidenceSummary, FieldNote, FieldNotes } from './FieldConfidence'
import { addressAlertOf, openCounts, orderViews, stateClass, stopViews, type StopField } from '../lib/field-confidence'
import { useImportCustomers } from '../hooks/useImportCustomers'
import { PendingAppointments } from './PendingAppointments'
import { PostcodeField } from './PostcodeField'
import { missingPostcodeText, stopsWithoutPostcode } from '../lib/postcodes'
import { pendingToDocument } from '../lib/appointments'
import type { AddressResolution, AppointmentDocument, AppointmentMatch, Coordinate, CreateTourStopInput, DashboardVehicle, ImportedOrderDraft, ImportedStopDraft, OrderImportPreview, ReadStats, PendingAppointment, Vehicle } from '../types/domain'
import { createImportAttemptId, importFingerprint } from '../lib/import-fingerprint'
import { berlinLocalToIso } from '../lib/berlin-time'
import { currentDispatcherRole } from '../lib/auth'
import { readStatsLine, waitedMs } from '../lib/import-stats'

type DockTab = 'search' | 'route' | 'order'
/** What the main screen shows of an Auftrag under review: its stops on the map and «Если взять LKW …». */
export type AuftragDraftSummary = {
  orderNumber: string
  vehicleId: string
  stops: Array<{ address: string; company: string; city: string; type: 'LOAD' | 'UNLOAD'; coords: { latitude: number; longitude: number } | null; appointmentAt: string | null }>
}
/** A file dropped on the map of the main screen goes here (owner, 18.11.2026: Auftrag на главной). */
export const AUFTRAG_DROP_EVENT = 'ops:auftrag-drop'
/** How many Auftrag windows of the main screen are mounted: while there is one, every dropped file is read there. */
let mapDocks = 0
type TerminReview = { document: AppointmentDocument; fingerprint: string; match: AppointmentMatch; pendingId: string | null; alreadyApplied: boolean; fileName: string }
type DraftStop = ImportedStopDraft & { city: string; company: string; address: string; appointmentLocal: string; loadingMetersText: string; referenceText: string; instructionsText: string; resolution?: AddressResolution | null
  /** What the import recognised, to notice the dispatcher's correction. */
  original?: { company: string; address: string; city: string; type?: string; time?: string; loadingMeters?: string; references?: string }
  /** Position in the recognised draft; stops the dispatcher added have none. */
  draftStopIndex?: number | null }

export function QuickOrderPanel({
  row,
  vehicles,
  onCreated,
  onAddressFound,
  onRoutePreview,
  importOnly = false,
  onImportActivity,
  onDraftChange
}: {
  onDraftChange?: (draft: AuftragDraftSummary | null) => void
  importOnly?: boolean
  onImportActivity?: () => void
  row?: DashboardVehicle | null
  vehicles: Vehicle[]
  onCreated: (vehicleId: string) => Promise<void> | void
  onAddressFound?: (coordinate: Coordinate) => void
  onRoutePreview?: (preview: MapRoutePreview | null) => void
}) {
  const cachedImport = useMemo(() => { if (!importOnly) return null; try { return JSON.parse(sessionStorage.getItem('ops-assistant-import-v1') ?? 'null') as { draft: ImportedOrderDraft | null; stops: DraftStop[]; vehicleId: string; orderNumber: string; fileName: string; pendingDrafts: Array<{ draft: ImportedOrderDraft; fileName: string }>; editing: boolean; createVehicle: boolean; newVehicleNumber: string; newLicensePlate: string; importAttemptId?: string } | null } catch { return null } }, [importOnly])
  const [tab, setTab] = useState<DockTab | null>(importOnly ? 'order' : null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  // Reading an Auftrag can take minutes: the seconds shown tell the dispatcher it is still going, not stuck.
  const [readingSince, setReadingSince] = useState<number | null>(null)
  const [readingSeconds, setReadingSeconds] = useState(0)
  const [readMs, setReadMs] = useState<number | null>(null)
  const [readStats, setReadStats] = useState<ReadStats | null>(null)
  const [error, setError] = useState('')
  // The last confirmed Auftrag stays here with «Для водителя», so its text can go to the driver right away.
  const [createdTour, setCreatedTour] = useState<{ id: string; orderNumber: string } | null>(null)
  const [fileName, setFileName] = useState(cachedImport?.fileName ?? '')
  const [draft, setDraft] = useState<ImportedOrderDraft | null>(cachedImport?.draft ?? null)
  const [pendingDrafts, setPendingDrafts] = useState<Array<{ draft: ImportedOrderDraft; fileName: string }>>(cachedImport?.pendingDrafts ?? [])
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
  const [termin, setTermin] = useState<TerminReview | null>(null)
  const [pendingVersion, setPendingVersion] = useState(0)
  const [stops, setStops] = useState<DraftStop[]>(cachedImport?.stops ?? [])
  const [vehicleId, setVehicleId] = useState(cachedImport?.vehicleId ?? '')
  const [orderNumber, setOrderNumber] = useState(cachedImport?.orderNumber ?? '')
  const [editing, setEditing] = useState(cachedImport?.editing ?? false)
  const [createVehicle, setCreateVehicle] = useState(cachedImport?.createVehicle ?? false)
  const [newVehicleNumber, setNewVehicleNumber] = useState(cachedImport?.newVehicleNumber ?? '')
  const [newLicensePlate, setNewLicensePlate] = useState(cachedImport?.newLicensePlate ?? '')
  const [importAttemptId, setImportAttemptId] = useState(cachedImport?.importAttemptId ?? createImportAttemptId())
  /** Fields in doubt the dispatcher confirmed with «Верно» (key: recognised stop index and field). */
  const [verified, setVerified] = useState<string[]>([])
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResult, setSearchResult] = useState('')
  const selectedVehicleNumber = row?.vehicle.vehicleNumber
  const importCustomers = useImportCustomers(row?.customer?.id ?? null)
  const addressRequest = useRef(0)
  const [taught, setTaught] = useState('')
  const [looking, setLooking] = useState<Set<number>>(new Set())
  const matchState = useMemo(() => vehicleMatch(draft?.vehiclePlate || draft?.vehicleNumber, vehicles), [draft?.vehiclePlate, draft?.vehicleNumber, vehicles])
  const verifiedSet = useMemo(() => new Set(verified), [verified])
  const stopFieldViews = useMemo(() => stopViews(stops.map((stop) => ({
    draftStopIndex: stop.draftStopIndex, fieldConfidence: stop.fieldConfidence, geocodePrecision: stop.resolution?.precision, addressAlert: addressAlertOf(stop.resolution),
    values: { type: stop.type, company: stop.company, address: stop.address, city: stop.city, time: stop.appointmentLocal || stop.appointmentWindowStartLocal || '', loadingMeters: stop.loadingMetersText, references: stop.referenceText },
    original: stop.original
  })), verifiedSet), [stops, verifiedSet])
  const orderFieldViews = useMemo(() => orderViews(draft?.orderConfidence, { orderNumber }, { orderNumber: draft?.orderNumber ?? '' }, verifiedSet), [draft, orderNumber, verifiedSet])
  const fieldCounts = openCounts([...stopFieldViews.flat(), ...orderFieldViews])
  // Every stop carries a postcode (owner, 02.12.2026): one without is not saved, whatever the fields say.
  const noPostcode = stopsWithoutPostcode(stops)
  const postcodeOptions = (stop: DraftStop) => draft?.warnings.find((warning) => warning.code === 'POSTCODE_AMBIGUOUS' && warning.stopIndex === stop.draftStopIndex)?.options ?? []
  const foundBy = (stop: DraftStop) => stop.resolution?.postcode && stop.resolution.postcode.source !== 'PRINTED' ? stop.resolution.postcode.source : null
  const fieldView = (index: number, field: StopField) => stopFieldViews[index]?.find((view) => view.field === field)
  const verify = (key: string) => setVerified((current) => current.includes(key) ? current : [...current, key])

  useEffect(() => {
    if (readingSince === null) { setReadingSeconds(0); return }
    const timer = setInterval(() => setReadingSeconds(Math.floor((Date.now() - readingSince) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [readingSince])

  useEffect(() => {
    if (!importOnly) return
    try { sessionStorage.setItem('ops-assistant-import-v1', JSON.stringify({ draft, stops, vehicleId, orderNumber, fileName, pendingDrafts, editing, createVehicle, newVehicleNumber, newLicensePlate, importAttemptId })) } catch { /* Storage may be unavailable. */ }
  }, [importOnly, draft, stops, vehicleId, orderNumber, fileName, pendingDrafts, editing, createVehicle, newVehicleNumber, newLicensePlate, importAttemptId])

  // Only stops the server sent without coordinates are looked up, three at a time; the check stays usable meanwhile.
  useEffect(() => {
    if (!draft || !stops.length) return
    const requestId = ++addressRequest.current
    const todo = stops.map((stop, index) => ({ stop, index })).filter(({ stop }) => stop.address.trim() && stop.resolution?.sourceAddress !== stop.address.trim())
    setLooking(new Set(todo.map((item) => item.index)))
    if (!todo.length) return
    const failures: string[] = []
    let next = 0
    const worker = async () => {
      while (next < todo.length) {
        const { stop, index } = todo[next++]
        let resolution: AddressResolution | null = null
        try { resolution = await api.resolveAddress({ address: stop.address.trim(), city: stop.city.trim() || null, company: stop.company.trim() || null }) }
        catch (cause) { failures.push(`Точка ${index + 1}: ${cause instanceof Error ? cause.message : 'адрес не найден'}`) }
        if (requestId !== addressRequest.current) return
        // The dispatcher may have edited the stop meanwhile: an answer for the old address is dropped.
        // A postcode OPS found for the address is written into it, so the tour is saved with it.
        setStops((current) => current.map((item, position) => position === index && item.address.trim() === stop.address.trim()
          ? { ...item, resolution, ...(resolution?.postcode && resolution.postcode.source !== 'PRINTED' ? { address: resolution.sourceAddress } : {}) } : item))
        setLooking((current) => { const left = new Set(current); left.delete(index); return left })
      }
    }
    void Promise.all([worker(), worker(), worker()]).then(() => { if (requestId === addressRequest.current && failures.length) setError(failures.join(' · ')) })
    return () => { addressRequest.current += 1; setLooking(new Set()) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])

  useEffect(() => {
    function preventFileNavigation(event: DragEvent | globalThis.DragEvent) {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    function onWindowDrop(event: globalThis.DragEvent) {
      // A drop the page already took (the map of the main screen reads it in its own window) is not read a second time.
      if (!event.dataTransfer?.files.length || event.defaultPrevented) return
      event.preventDefault()
      setDragging(false)
      // On the main screen a file dropped beside the map (list, menu, top bar) goes to the same window as one dropped
      // on the map: one Auftrag, one window (owner, 19.11).
      if (mapDocks > 0) { window.dispatchEvent(new CustomEvent(AUFTRAG_DROP_EVENT, { detail: Array.from(event.dataTransfer.files) })); return }
      setTab('order')
      queueFiles(Array.from(event.dataTransfer.files))
    }
    if (!importOnly) return
    window.addEventListener('dragover', preventFileNavigation as EventListener)
    window.addEventListener('drop', onWindowDrop)
    return () => {
      window.removeEventListener('dragover', preventFileNavigation as EventListener)
      window.removeEventListener('drop', onWindowDrop)
    }
  })

  useEffect(() => {
    if (importOnly) return
    mapDocks += 1
    return () => { mapDocks -= 1 }
  }, [importOnly])
  useEffect(() => {
    if (importOnly) return
    const onDropped = (event: Event) => {
      const files = (event as CustomEvent<File[]>).detail
      if (!Array.isArray(files) || !files.length) return
      setTab('order'); setError('')
      queueFiles(files)
    }
    window.addEventListener(AUFTRAG_DROP_EVENT, onDropped)
    return () => window.removeEventListener(AUFTRAG_DROP_EVENT, onDropped)
  })
  const draftChange = useRef(onDraftChange)
  draftChange.current = onDraftChange
  useEffect(() => {
    if (importOnly) return
    draftChange.current?.(draft ? {
      orderNumber: orderNumber.trim(),
      vehicleId,
      stops: stops.map((stop) => ({ address: [stop.company, stop.address].filter(Boolean).join(', ') || stop.city, company: stop.company, city: stop.city, type: stop.type === 'LOAD' ? 'LOAD' : 'UNLOAD',
        coords: stop.resolution ? { latitude: stop.resolution.latitude, longitude: stop.resolution.longitude } : null,
        appointmentAt: stop.appointmentLocal ? berlinLocalToIso(stop.appointmentLocal) ?? null : null }))
    } : null)
  }, [draft, importOnly, orderNumber, stops, vehicleId])
  useEffect(() => () => { draftChange.current?.(null) }, [])

  function queueFiles(files: File[]) {
    // Read the bytes now: a file dragged from Outlook may be gone by the time it is uploaded.
    void copyIntoMemory(files).then(({ files: copies, unreadable }) => {
      if (unreadable.length && !copies.length) { setError(UNREADABLE_FILE_TEXT); return }
      queueCopies(copies)
    })
  }

  function queueCopies(files: File[]) {
    onImportActivity?.()
    const supported = files.filter((file) => classifyFile(file) !== 'UNKNOWN')
    if (!supported.length) { setError('Поддерживаются PDF, XLSX, PNG, JPG и WEBP.'); return }
    if (draft || termin || busy) setPendingFiles((current) => [...current, ...supported])
    else { void analyze(supported[0]); setPendingFiles((current) => [...current, ...supported.slice(1)]) }
  }

  async function analyze(file: File) {
    const startedAt = Date.now()
    setError(''); setBusy(true); setFileName(file.name); setReadingSince(startedAt)
    try {
      const kind = classifyFile(file)
      const customerId = importCustomers.customerId
      const result = kind === 'PDF' ? await api.importPdf(file, customerId) : kind === 'EXCEL' ? await api.importExcel(file, customerId) : kind === 'IMAGE' ? await api.importImage(file, customerId) : null
      // A Termin slip goes to its own review: it changes the time of an existing stop, it creates no tour.
      if (result?.documentKind === 'APPOINTMENT' && result.appointment?.fingerprint && result.match) {
        setTermin({ document: result.appointment, fingerprint: result.appointment.fingerprint, match: result.match, pendingId: result.previous?.status === 'PENDING' ? result.previous.id : null,
          alreadyApplied: result.previous?.status === 'ATTACHED', fileName: file.name })
        setTab('order')
        return
      }
      if (!result?.drafts.length) throw new Error('В файле не найден ни Auftrag, ни термин.')
      // The browser's clock: the dispatcher's whole wait, with the upload and the queue, not only the server's part.
      setReadMs(waitedMs(startedAt))
      setReadStats(result.readStats ?? null)
      const drafts = draftsOf(result)
      setPendingDrafts((current) => [...current, ...drafts.slice(1).map((item) => ({ draft: item, fileName: file.name }))])
      openDraft(drafts[0])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось распознать Auftrag.')
    } finally { setBusy(false); setReadingSince(null) }
  }

  function openDraft(next: ImportedOrderDraft) {
    const match = vehicleMatch(next.vehiclePlate || next.vehicleNumber, vehicles)
    setImportAttemptId(createImportAttemptId()); setTaught('')
    setDraft(next); setOrderNumber(next.orderNumber ?? ''); setVehicleId(match.id ?? ''); setVerified([])
    setCreateVehicle(false)
    setNewVehicleNumber(next.vehicleNumber && !looksLikePlate(next.vehicleNumber) ? next.vehicleNumber : '')
    setNewLicensePlate(next.vehiclePlate || (next.vehicleNumber && looksLikePlate(next.vehicleNumber) ? next.vehicleNumber : ''))
    setStops(next.stops.slice().sort((a, b) => a.sequence - b.sequence).map((item, index) => toDraftStop(item, index)))
    setEditing(false); setTab('order')
  }

  /** «Что значит SZ?» answered: the town is remembered and the stored answer of the AI is worked out again. */
  async function teachCityCode(code: string, city: string) {
    const documentId = draft?.documentId
    if (editing && !window.confirm('Auftrag будет пересчитан, ваши правки точек пропадут. Продолжить?')) return
    setError(''); setTaught(''); setBusy(true)
    try {
      await api.learnCityCode(code, city)
      if (!documentId) { setTaught(`Запомнено: ${code} = ${city}. Исправьте город этой точки вручную.`); return }
      const result = await api.refreshDocument(documentId, draft?.customer?.source === 'SELECTED' ? draft.customer.id : null)
      const drafts = draftsOf(result)
      if (!drafts.length) throw new Error('В файле не найден Auftrag.')
      const index = Math.max(0, drafts.findIndex((item) => item.orderNumber && item.orderNumber === draft?.orderNumber))
      setPendingDrafts((current) => [...current.filter((item) => item.draft.documentId !== documentId), ...drafts.filter((_, position) => position !== index).map((item) => ({ draft: item, fileName }))])
      openDraft(drafts[index])
      setTaught(`Запомнено: ${code} = ${city}. Auftrag пересчитан.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось запомнить расшифровку.')
    } finally { setBusy(false) }
  }

  /** The stored file read again for another customer; the other Auftrag of the same file follow in the queue. */
  async function reparse(customerId: string | null) {
    const documentId = draft?.documentId
    if (!documentId) return
    const startedAt = Date.now()
    setError(''); setBusy(true)
    try {
      const result = await api.reparseDocument(documentId, customerId)
      const drafts = draftsOf(result)
      setReadMs(waitedMs(startedAt)); setReadStats(result.readStats ?? null)
      if (!drafts.length) throw new Error('В файле не найден Auftrag.')
      const index = Math.max(0, drafts.findIndex((item) => item.orderNumber && item.orderNumber === draft?.orderNumber))
      setPendingDrafts((current) => [...current.filter((item) => item.draft.documentId !== documentId), ...drafts.filter((_, position) => position !== index).map((item) => ({ draft: item, fileName }))])
      openDraft(drafts[index])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось разобрать Auftrag заново.')
    } finally { setBusy(false) }
  }

  function nextFile() {
    setDraft(null); setTermin(null); setEditing(false); setImportAttemptId(createImportAttemptId()); setVerified([])
    const queued = pendingDrafts[0]
    if (queued) {
      setPendingDrafts((current) => current.slice(1)); setDraft(queued.draft); setFileName(queued.fileName); setOrderNumber(queued.draft.orderNumber ?? ''); setVehicleId(vehicleMatch(queued.draft.vehiclePlate || queued.draft.vehicleNumber, vehicles).id ?? ''); setStops(queued.draft.stops.slice().sort((a, b) => a.sequence - b.sequence).map((item, index) => toDraftStop(item, index))); setCreateVehicle(false); setNewVehicleNumber(queued.draft.vehicleNumber ?? ''); setNewLicensePlate(queued.draft.vehiclePlate ?? ''); return
    }
    const next = pendingFiles[0]
    setPendingFiles((current) => current.slice(1))
    if (next) queueMicrotask(() => void analyze(next))
  }

  async function resolveStops(input: Array<{ type: 'LOAD' | 'UNLOAD'; address: string; city?: string; company?: string; appointmentLocal: string; appointmentWindowStartLocal?: string | null; appointmentWindowEndLocal?: string | null; loadingMetersText?: string; referenceText?: string; instructionsText?: string }>): Promise<CreateTourStopInput[]> {
    const resolved: CreateTourStopInput[] = []
    for (const [index, stop] of input.entries()) {
      const cached = 'resolution' in stop ? (stop as DraftStop).resolution : undefined
      const place = cached?.sourceAddress === stop.address.trim()
        ? cached
        : await api.resolveAddress({ address: stop.address.trim(), city: stop.city?.trim() || null, company: stop.company?.trim() || null })
      resolved.push({
        sequence: index + 1,
        type: stop.type,
        company: stop.company?.trim() || undefined,
        address: stop.address.trim(),
        sourceAddress: stop.address.trim(),
        resolvedAddress: place.resolvedAddress,
        geocodePrecision: place.precision,
        geocodeProvider: place.provider || null,
        city: stop.city?.trim() || place.city || undefined,
        latitude: place.latitude,
        longitude: place.longitude,
        appointmentAt: stop.appointmentLocal ? berlinLocalToIso(stop.appointmentLocal) : null,
        appointmentWindowStartAt: stop.appointmentWindowStartLocal ? berlinLocalToIso(stop.appointmentWindowStartLocal) : null,
        appointmentWindowEndAt: stop.appointmentWindowEndLocal ? berlinLocalToIso(stop.appointmentWindowEndLocal) : null,
        plannedAt: 'plannedLocal' in stop && stop.plannedLocal && !stop.appointmentLocal ? berlinLocalToIso(stop.plannedLocal as string) : null,
        learnLabel: correctedLabel(stop as DraftStop),
        draftStopIndex: 'draftStopIndex' in stop ? (stop as DraftStop).draftStopIndex ?? null : null,
        loadingMeters: stop.loadingMetersText ? Number(stop.loadingMetersText.replace(',', '.')) : null,
        referenceNumbers: splitReferences(stop.referenceText ?? ''),
        instructions: stop.instructionsText?.trim() || null,
        serviceMinMinutes: 60,
        serviceMaxMinutes: 120
      })
    }
    return resolved
  }

  async function confirm() {
    if (fieldCounts.doubt) { setError(`Под сомнением: ${fieldCounts.doubt}. Исправьте эти поля или отметьте «Верно».`); return }
    if (noPostcode.length) { setEditing(true); setError(missingPostcodeText(noPostcode)); return }
    if ((!vehicleId && !createVehicle) || (createVehicle && !newVehicleNumber.trim()) || !orderNumber.trim() || stops.length < 2 || stops.some((stop) => !stop.address.trim())) {
      setEditing(true); setError('Выберите или создайте LKW, укажите номер Auftrag и заполните адреса минимум двух точек.'); return
    }
    const planProblem = stops[0]?.type !== 'LOAD' ? 'Первая точка тура должна быть загрузкой.'
      : !stops.some((stop) => stop.type === 'UNLOAD') ? 'В туре нет ни одной выгрузки.'
        : stops.some((stop) => !stop.city.trim()) ? 'У каждой точки должен быть город.' : ''
    if (planProblem) { setEditing(true); setError(planProblem); return }
    setBusy(true); setError('')
    try {
      const resolved = await resolveStops(stops)
      const metadata = { trailerPlate: draft?.trailerPlate || undefined, tourRemarks: draft?.tourRemarks || undefined, documentId: draft?.documentId ?? null }
      const saved = createVehicle
        ? await api.createTourWithVehicle({ vehicle: { vehicleNumber: newVehicleNumber.trim(), licensePlate: newLicensePlate.trim() || undefined }, tour: { orderNumber: orderNumber.trim(), stops: resolved, ...metadata } })
        : await api.confirmImportedTour({ vehicleId, orderNumber: orderNumber.trim(), stops: resolved, ...metadata, importAttemptId,
          importFingerprint: await createImportFingerprint({ fileName, orderNumber: orderNumber.trim(), stops, trailerPlate: draft?.trailerPlate }) })
      setCreatedTour({ id: saved.tour.id, orderNumber: saved.tour.orderNumber })
      await onCreated('vehicle' in saved ? saved.vehicle.id : vehicleId)
      nextFile()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось создать Auftrag.') }
    finally { setBusy(false) }
  }

  async function findAddress() {
    if (!searchQuery.trim()) return
    setBusy(true); setError(''); setSearchResult('')
    try {
      const place = await api.geocode(searchQuery.trim())
      setSearchResult(place.address)
      onAddressFound?.([place.longitude, place.latitude])
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Адрес не найден') }
    finally { setBusy(false) }
  }

  // The dispatcher completes the recognised plan: add, remove, reorder a stop or switch it between loading and unloading.
  function addStop(type: 'LOAD' | 'UNLOAD') {
    setStops((current) => {
      const stop: DraftStop = { sequence: current.length + 1, type, company: '', address: '', city: '', appointmentLocal: '', loadingMetersText: '', referenceText: '', instructionsText: '', confidence: 1 }
      // A new loading goes after the last loading, a new unloading at the end.
      const at = type === 'LOAD' ? current.reduce((last, item, index) => item.type === 'LOAD' ? index + 1 : last, 0) : current.length
      return renumber([...current.slice(0, at), stop, ...current.slice(at)])
    })
  }
  function removeStop(index: number) { setStops((current) => renumber(current.filter((_, stopIndex) => stopIndex !== index))) }
  function moveStop(index: number, delta: -1 | 1) {
    setStops((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = current.slice()
      ;[next[index], next[target]] = [next[target], next[index]]
      return renumber(next)
    })
  }
  function pickAddress(index: number, item: AddressSuggestion) {
    const resolution = suggestionResolution(item)
    setStops((current) => current.map((stop, stopIndex) => stopIndex === index
      ? { ...stop, company: item.company ?? stop.company, address: resolution.sourceAddress, city: item.city ?? stop.city, resolution } : stop))
  }
  function updateStop(index: number, patch: Partial<DraftStop>) { setStops((current) => current.map((stop, stopIndex) => stopIndex === index ? { ...stop, ...patch, ...(('address' in patch || 'city' in patch) ? { resolution: undefined } : {}) } : stop)) }
  function toggleTab(next: DockTab) { setTab((current) => current === next ? null : next); setError('') }
  function onFileInput(event: ChangeEvent<HTMLInputElement>) { const files = Array.from(event.target.files ?? []); event.target.value = ''; queueFiles(files) }
  function onDrop(event: DragEvent<HTMLDivElement>) { event.preventDefault(); event.stopPropagation(); setDragging(false); queueFiles(Array.from(event.dataTransfer.files)) }

  return <>
    <aside className={importOnly ? "dispatcher-import" : "map-action-dock"} aria-label="Действия с картой и Auftrag">
      {!importOnly ? <div className="map-action-bar">
        <button type="button" className={tab === 'search' ? 'active' : ''} onClick={() => toggleTab('search')} aria-expanded={tab === 'search'}><Search className="h-4 w-4" />Адрес</button>
        <button type="button" className={tab === 'route' ? 'active' : ''} onClick={() => toggleTab('route')} aria-expanded={tab === 'route'}><Route className="h-4 w-4" />Маршрут</button>
        <button type="button" className={tab === 'order' ? 'active' : ''} onClick={() => toggleTab('order')} aria-expanded={tab === 'order'} title="PDF, Excel или фото Auftrag: можно перетащить прямо на карту"><FileText className="h-4 w-4" />Auftrag</button>

      </div> : null}
      {tab ? <div className="map-action-body">
        <div className="map-action-heading"><strong>{tab === 'search' ? 'Найти адрес' : tab === 'route' ? 'Новый маршрут' : 'Добавить Auftrag'}</strong><button type="button" className="icon-button icon-button-compact" onClick={() => setTab(null)} aria-label="Свернуть"><X className="h-4 w-4" /></button></div>
        {tab === 'search' ? <div className="map-action-content"><label className="field-label" htmlFor="map-search-address">Полный адрес или город</label><div className="flex gap-2"><AddressInput id="map-search-address" className="field-input min-w-0" value={searchQuery} onChange={setSearchQuery} onKeyDown={(event) => { if (event.key === 'Enter') void findAddress() }} placeholder="Фирма, улица или город"
              onPick={(item) => { setSearchQuery(item.label); setSearchResult(`${item.label}, ${suggestionAddress(item)}`); setError(''); onAddressFound?.([item.longitude, item.latitude]) }} onFreeSearch={() => void findAddress()} /><button type="button" className="primary-button" onClick={() => void findAddress()} disabled={busy}><Search className="h-4 w-4" /></button></div>{searchResult ? <p className="map-action-result"><MapPin className="h-4 w-4" />{searchResult}</p> : null}</div> : null}
        {tab === 'route' ? <RouteBuilder vehicles={vehicles} selectedVehicleNumber={selectedVehicleNumber} onPreview={(preview) => onRoutePreview?.(preview)} /> : null}
        {tab === 'order' ? <div className="map-action-content"><ImportCustomerSelect customers={importCustomers.customers} value={importCustomers.customerId} onChange={importCustomers.setCustomerId} disabled={busy} /><div className={'quick-order-drop ' + (dragging ? 'dragging' : '')} onDragEnter={(event) => { event.preventDefault(); setDragging(true) }} onDragOver={(event) => event.preventDefault()} onDragLeave={() => setDragging(false)} onDrop={onDrop}><FileUp className="h-7 w-7" /><strong>{readingSince ? `Распознаём Auftrag… ${readingSeconds} с` : busy ? 'Подождите…' : 'Перетащите Auftrag сюда'}</strong><span>{readingSince ? 'Обычно до 10 секунд. Страницу не обновляйте.' : 'PDF, Excel или скриншот'}</span><label className="secondary-button cursor-pointer">Выбрать файлы<input className="sr-only" type="file" multiple accept=".pdf,.xlsx,.png,.jpg,.jpeg,.webp" onChange={onFileInput} disabled={busy} /></label></div><p className="quick-order-hint">Каждый заказ проверяется отдельно. В очереди: {pendingDrafts.length + pendingFiles.length}. Файл сохраняется вместе с туром.</p><PendingAppointments version={pendingVersion} onReview={(item: PendingAppointment) => { if (!draft && !termin) setTermin({ document: pendingToDocument(item), fingerprint: item.fingerprint, match: item.match, pendingId: item.id, alreadyApplied: false, fileName: 'Ожидающий термин' }) }} /></div> : null}
        {tab === 'order' && createdTour ? <div className="quick-order-created">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" /><span role="status">Тур {createdTour.orderNumber} создан</span>
          <CopyForDriver tourId={createdTour.id} />
          <button type="button" className="icon-button icon-button-compact" onClick={() => setCreatedTour(null)} aria-label="Скрыть"><X className="h-4 w-4" /></button>
        </div> : null}
        {error && !draft ? <p className="quick-order-error"><AlertTriangle className="h-4 w-4" />{error}</p> : null}
      </div> : null}
    </aside>
    {termin ? <AppointmentReview key={termin.fingerprint} document={termin.document} fingerprint={termin.fingerprint} match={termin.match} pendingId={termin.pendingId}
      alreadyApplied={termin.alreadyApplied} fileName={termin.fileName}
      onApplied={(appliedVehicleId) => { setPendingVersion((value) => value + 1); void onCreated(appliedVehicleId); nextFile() }}
      onSaved={() => { setPendingVersion((value) => value + 1); nextFile() }} onSkip={nextFile} /> : null}
    {draft ? <div className="dispatcher-review"><section aria-label="Проверка Auftrag"><header><div className="min-w-0"><p>Проверка распознавания{readMs ? ` · распознан за ${Math.max(1, Math.round(readMs / 1000))} с` : ''}</p><h2>{fileName}</h2>{readStats && currentDispatcherRole() === 'admin' ? <p className="read-stats-line">{readStatsLine(readStats)}</p> : null}</div><button type="button" className="icon-button" onClick={nextFile} aria-label="Пропустить текущий заказ"><X className="h-4 w-4" /></button></header><div className="quick-order-modal-body"><ImportCustomerNote customer={draft.customer} customers={importCustomers.customers} busy={busy} canReparse={Boolean(draft.documentId)} onReparse={(customerId) => void reparse(customerId)} /><ConfidenceSummary doubt={fieldCounts.doubt} check={fieldCounts.check} /><FieldNotes views={orderFieldViews} onVerify={verify} /><div className="quick-order-meta"><label><span className="field-label">LKW из документа: {draft.vehiclePlate || draft.vehicleNumber || 'не указан'}</span><select className="field-input" value={vehicleId} onChange={(event) => { setVehicleId(event.target.value); setCreateVehicle(false) }} disabled={createVehicle}><option value="">Выберите машину</option>{vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>LKW {vehicle.vehicleNumber}{vehicle.licensePlate ? ' · ' + vehicle.licensePlate : ''}</option>)}</select></label><label className={stateClass(orderFieldViews.find((view) => view.field === 'orderNumber'))}><span className="field-label">Номер Auftrag</span><input className="field-input" value={orderNumber} onChange={(event) => setOrderNumber(event.target.value)} readOnly={!editing} /></label></div>{matchState.status !== 'MATCHED' ? <p className="quick-order-warning"><AlertTriangle className="h-4 w-4" />{matchState.status === 'AMBIGUOUS' ? 'Номер найден у нескольких машин.' : 'Машина из Auftrag не найдена.'} Выберите LKW или создайте новую.</p> : null}<label className="quick-create-vehicle"><input type="checkbox" checked={createVehicle} onChange={(event) => { setCreateVehicle(event.target.checked); if (event.target.checked) setVehicleId('') }} />Создать новую машину из Auftrag</label>{createVehicle ? <div className="quick-order-meta mt-2"><label><span className="field-label">Внутренний номер LKW</span><input className="field-input" value={newVehicleNumber} onChange={(event) => setNewVehicleNumber(event.target.value)} /></label><label><span className="field-label">Госномер</span><input className="field-input" value={newLicensePlate} onChange={(event) => setNewLicensePlate(event.target.value)} /></label></div> : null}{draft.trailerPlate ? <p className="quick-order-source">Прицеп: <strong>{draft.trailerPlate}</strong></p> : null}{draft.tourRemarks ? <p className="quick-order-source">Tourbemerkung{draft.tourRemarksSourcePage ? ' · стр. ' + draft.tourRemarksSourcePage : ''}: <strong>{draft.tourRemarks}</strong></p> : null}<div className="quick-order-stop-list">{stops.map((stop, index) => <article key={index} className={'quick-order-review-stop' + (stopFieldViews[index]?.some((view) => view.state === 'DOUBT') ? ' field-stop-doubt' : '')}><div className="quick-order-review-title"><span>{index + 1}</span>{editing ? <select className="field-input quick-stop-type" aria-label={`Тип точки ${index + 1}`} value={stop.type} onChange={(event) => updateStop(index, { type: event.target.value as 'LOAD' | 'UNLOAD' })}><option value="LOAD">Загрузка</option><option value="UNLOAD">Выгрузка</option></select> : <strong>{stop.type === 'LOAD' ? 'Загрузка' : 'Выгрузка'}</strong>}{stop.sourcePage ? <small>Стр. {stop.sourcePage}</small> : null}{editing ? <span className="quick-stop-tools"><button type="button" className="icon-button icon-button-compact" onClick={() => moveStop(index, -1)} disabled={index === 0} aria-label={`Точку ${index + 1} выше`}><ArrowUp className="h-3.5 w-3.5" /></button><button type="button" className="icon-button icon-button-compact" onClick={() => moveStop(index, 1)} disabled={index === stops.length - 1} aria-label={`Точку ${index + 1} ниже`}><ArrowDown className="h-3.5 w-3.5" /></button></span> : null}</div>{editing ? <FieldNote view={fieldView(index, 'type')} onVerify={verify} /> : null}{editing ? <div className="grid gap-3 md:grid-cols-2"><div className={'md:col-span-2 ' + stateClass(fieldView(index, 'company'))}><label className="block"><span className="field-label">Фирма</span><input className="field-input" value={stop.company} onChange={(event) => updateStop(index, { company: event.target.value })} placeholder="Например, BLG Industrielogistik" /></label><FieldNote view={fieldView(index, 'company')} onVerify={verify} withLabel={false} /></div><div className={'md:col-span-2 ' + stateClass(fieldView(index, 'address'))}><label className="block"><span className="field-label">Полный адрес</span><AddressInput value={stop.address} onChange={(value) => updateStop(index, { address: value })} placeholder="Фирма, улица или город"
            onPick={(item) => pickAddress(index, item)} /></label><FieldNote view={fieldView(index, 'address')} onVerify={verify} withLabel={false} /></div><div className={stateClass(fieldView(index, 'city'))}><label className="block"><span className="field-label">Город</span><input className="field-input" value={stop.city} onChange={(event) => updateStop(index, { city: event.target.value })} /></label><FieldNote view={fieldView(index, 'city')} onVerify={verify} withLabel={false} /></div><PostcodeField address={stop.address} city={stop.city} onChange={(address) => updateStop(index, { address })} foundBy={foundBy(stop)} candidates={postcodeOptions(stop)} stopNumber={index + 1} /><div className={stateClass(fieldView(index, 'time'))}><label className="block"><span className="field-label">Термин</span><input className="field-input" type="datetime-local" value={stop.appointmentLocal} onChange={(event) => updateStop(index, event.target.value ? { appointmentLocal: event.target.value, appointmentWindowStartLocal: null, appointmentWindowEndLocal: null } : { appointmentLocal: '' })} /></label><FieldNote view={fieldView(index, 'time')} onVerify={verify} withLabel={false} /></div><div className={stateClass(fieldView(index, 'loadingMeters'))}><label className="block"><span className="field-label">LM, погрузочные метры</span><input className="field-input" value={stop.loadingMetersText} onChange={(event) => updateStop(index, { loadingMetersText: event.target.value })} /></label><FieldNote view={fieldView(index, 'loadingMeters')} onVerify={verify} withLabel={false} /></div><div className={stateClass(fieldView(index, 'references'))}><label className="block"><span className="field-label">Референсы</span><input className="field-input" value={stop.referenceText} onChange={(event) => updateStop(index, { referenceText: event.target.value })} /></label><FieldNote view={fieldView(index, 'references')} onVerify={verify} withLabel={false} /></div><label className="md:col-span-2"><span className="field-label">Примечания</span><textarea className="field-input min-h-20" value={stop.instructionsText} onChange={(event) => updateStop(index, { instructionsText: event.target.value })} /></label><div className="md:col-span-2"><button type="button" className="danger-button" onClick={() => removeStop(index)} aria-label={`Удалить точку ${index + 1}`}><Trash2 className="h-4 w-4" />Удалить {stop.type === 'LOAD' ? 'загрузку' : 'выгрузку'}</button></div></div> : <><p className="font-bold text-slate-900">{stop.address || 'Адрес не распознан'}</p><p className="text-sm text-slate-500">{[stop.company, stop.city || 'Город не указан'].filter(Boolean).join(' · ')} · {stop.appointmentLocal ? formatAppointment(stop.appointmentLocal) : stop.plannedLocal ? `план ${formatAppointment(stop.plannedLocal)}, не Termin` : sharesTermin(stops, index) ? `Общий Termin с точкой ${index}${stops[index - 1]?.appointmentLocal ? ` · ${formatAppointment(stops[index - 1]!.appointmentLocal)}` : ''}` : formatAppointment(stop.appointmentLocal)}</p>{stop.terminRequired && !stop.appointmentLocal && !stop.appointmentWindowStartLocal ? <p className="termin-needed">Termin нужен — придёт отдельно</p> : null}{looking.has(index) && !stop.resolution ? <p className="quick-order-source" role="status"><LoaderCircle className="inline h-3.5 w-3.5 animate-spin" /> Ищу адрес на карте…</p> : null}{stop.resolution ? <p className={stop.resolution.precision === 'EXACT' && !stop.resolution.researchUsed ? 'quick-order-source' : 'quick-order-warning'}>{resolutionLabel(stop.resolution)}</p> : null}{noPostcode.includes(index + 1) ? <PostcodeField address={stop.address} city={stop.city} onChange={(address) => updateStop(index, { address })} candidates={postcodeOptions(stop)} stopNumber={index + 1} /> : null}{stop.resolution?.check?.message ? <p className="quick-order-warning" role="note"><AlertTriangle className="inline h-3.5 w-3.5" /> Справочник адресов: {stop.resolution.check.message}</p> : null}{stop.appointmentWindowStartLocal && stop.appointmentWindowEndLocal ? <p className="text-xs text-slate-600">Окно: {formatAppointment(stop.appointmentWindowStartLocal)} — {formatAppointment(stop.appointmentWindowEndLocal)}</p> : null}<FieldNotes views={stopFieldViews[index] ?? []} onVerify={verify} />{stop.sourceExcerpt ? <p className="quick-order-source">Источник: {stop.sourceExcerpt}</p> : null}{cargoSummary(stop.loadingMeters, stop.referenceNumbers, stop.instructions)}</>}</article>)}</div>{editing ? <div className="quick-stop-add"><button type="button" className="secondary-button" onClick={() => addStop('LOAD')}><Plus className="h-4 w-4" />Загрузка</button><button type="button" className="secondary-button" onClick={() => addStop('UNLOAD')}><Plus className="h-4 w-4" />Выгрузка</button></div> : null}{draft.warnings.filter((warning) => warning.code === 'UNKNOWN_ABBREVIATION' && warning.abbreviation).map((warning) => <AbbreviationQuestion key={warning.abbreviation} code={warning.abbreviation!} options={warning.options ?? []} busy={busy} onAnswer={(city) => void teachCityCode(warning.abbreviation!, city)} />)}{taught ? <p className="abbreviation-done" role="status">{taught}</p> : null}{draft.warnings.some((warning) => warning.code !== 'UNKNOWN_ABBREVIATION') ? <div className="quick-order-warning"><AlertTriangle className="h-4 w-4" /><span>{draft.warnings.filter((warning) => warning.code !== 'UNKNOWN_ABBREVIATION').map((warning) => warning.message).join(' · ')}</span></div> : null}{canReadAgain(draft) ? <button type="button" className="secondary-button mt-2" disabled={busy} onClick={() => void reparse(draft.customer?.source === 'SELECTED' ? draft.customer.id : null)}><RefreshCw className="h-4 w-4" />Прочитать заново ИИ</button> : null}{error ? <p className="quick-order-error"><AlertTriangle className="h-4 w-4" />{error}</p> : null}</div><footer><button type="button" className="secondary-button" onClick={() => setEditing((value) => !value)}><Pencil className="h-4 w-4" />{editing ? 'Завершить правки' : 'Редактировать'}</button>{fieldCounts.doubt ? <p className="field-gate">Под сомнением: {fieldCounts.doubt}. Исправьте или отметьте «Верно».</p> : noPostcode.length ? <p className="field-gate">{missingPostcodeText(noPostcode)}</p> : null}<button type="button" className="primary-button" disabled={busy || fieldCounts.doubt > 0 || noPostcode.length > 0} onClick={() => void confirm()}>{busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}{busy ? 'Проверяем…' : 'Подтвердить'}</button></footer></section></div> : null}
  </>
}

/** A reading taken from the store can be asked from the model again, as long as no tour was saved from the file. */
function canReadAgain(draft: ImportedOrderDraft): boolean {
  const codes = draft.warnings.map((warning) => warning.code)
  return Boolean(draft.documentId) && codes.includes('DOCUMENT_REUSED') && !codes.includes('DOCUMENT_ALREADY_ATTACHED')
}

/** Drafts of one upload with the file and customer they belong to; the file-level notes go with the first one. */
function draftsOf(result: OrderImportPreview): ImportedOrderDraft[] {
  const documentId = result.documentId ?? null
  const customer = result.customer ?? null
  const shared = result.warnings.filter((warning) => warning.code === 'DOCUMENT_ALREADY_ATTACHED' || warning.code === 'DOCUMENT_REUSED' || warning.code.startsWith('CUSTOMER_'))
  return result.drafts.map((item, index) => ({ ...item, documentId, customer, warnings: index === 0 ? [...shared, ...item.warnings] : item.warnings }))
}

function toDraftStop(stop: ImportedStopDraft, draftStopIndex: number): DraftStop { return { ...stop, draftStopIndex, city: stop.city ?? '', company: stop.company ?? '', address: stop.address ?? '', appointmentLocal: stop.appointmentLocal ?? '', loadingMetersText: stop.loadingMeters?.toString() ?? '', referenceText: stop.referenceNumbers?.join(', ') ?? '', instructionsText: stop.instructions ?? '',
  original: { company: stop.company ?? '', address: stop.address ?? '', city: stop.city ?? '', type: stop.type, time: stop.appointmentLocal || stop.appointmentWindowStartLocal || '', loadingMeters: stop.loadingMeters?.toString() ?? '', references: stop.referenceNumbers?.join(', ') ?? '' } } }

/** The imported label when the dispatcher changed the place: the server remembers the corrected address for it. */
function correctedLabel(stop: DraftStop): string | null {
  if (!stop.sourceLabel || !stop.original) return null
  const changed = (left: string, right: string) => left.trim().toLocaleLowerCase('de-DE') !== right.trim().toLocaleLowerCase('de-DE')
  return changed(stop.address, stop.original.address) || changed(stop.company, stop.original.company) || changed(stop.city, stop.original.city) ? stop.sourceLabel : null
}
function splitReferences(value: string) { return value.split(/[,;\n]+/).map((item) => item.trim()).filter(Boolean).slice(0, 20) }
function normalizeVehicle(value: string) { return value.toLocaleUpperCase('de-DE').replace(/[^A-ZА-Я0-9]/g, '') }
function looksLikePlate(value: string) { return /[A-ZА-Я]+[- ]?[A-ZА-Я0-9]+[- ]?[0-9]+/i.test(value) }
function classifyFile(file: File): 'PDF' | 'EXCEL' | 'IMAGE' | 'UNKNOWN' {
  const name = file.name.toLowerCase()
  if (name.endsWith('.pdf')) return 'PDF'
  if (name.endsWith('.xlsx')) return 'EXCEL'
  if (/[.](png|jpe?g|webp)$/.test(name)) return 'IMAGE'
  return 'UNKNOWN'
}
async function createImportFingerprint(input: { fileName: string; orderNumber: string; trailerPlate?: string | null; stops: DraftStop[] }) {
  return importFingerprint({
    fileName: input.fileName.trim().toLocaleLowerCase('de-DE'),
    orderNumber: input.orderNumber.trim().toLocaleUpperCase('de-DE'),
    trailerPlate: normalizeVehicle(input.trailerPlate ?? ''),
    stops: input.stops.map((stop) => ({
      type: stop.type,
      address: stop.address.trim().toLocaleLowerCase('de-DE').replace(/\s+/g, ' '),
      appointment: stop.appointmentLocal || stop.appointmentWindowStartLocal || null,
      references: splitReferences(stop.referenceText).map((value) => value.toLocaleUpperCase('de-DE'))
    }))
  })
}
function resolutionLabel(resolution: AddressResolution) {
  if (resolution.second?.status === 'DIFFER') return `Сервисы адресов расходятся на ${resolution.second.meters < 1000 ? `${Math.round(resolution.second.meters / 10) * 10} м` : `${(resolution.second.meters / 1000).toFixed(1).replace('.', ',')} км`}: на карте ${resolution.resolvedAddress}, ${(resolution.provider ?? '').startsWith('tomtom') ? 'OpenStreetMap' : 'TomTom'} — ${resolution.second.label}. Проверьте точку.`
  if (resolution.check && resolution.check.status !== 'OK' && resolution.check.message) return resolution.check.message
  if (resolution.researchUsed) return `ИИ нашёл вероятный полный адрес: ${resolution.resolvedAddress}. Проверьте перед подтверждением.`
  if (resolution.provider === 'tomtom-search') return `Фирма найдена в справочнике TomTom: ${resolution.resolvedAddress}`
  if (resolution.precision === 'EXACT') return `Точный адрес подтверждён: ${resolution.resolvedAddress}`
  if (resolution.precision === 'STREET') return `Найдена улица без подтверждённого номера дома: ${resolution.resolvedAddress}`
  if (resolution.precision === 'POSTCODE_CITY') return `Найдены только индекс и город: ${resolution.resolvedAddress}. ETA предварительная.`
  return `Используется центр города: ${resolution.resolvedAddress}. ETA предварительная.`
}
function cargoSummary(meters?: number | null, references?: string[] | null, instructions?: string | null) {
  if (!meters && !references?.length && !instructions) return null
  return <div className="quick-cargo"><span>{meters ? meters + ' LM' : 'LM не указан'}</span>{references?.length ? <span>Ref: {references.join(', ')}</span> : null}{instructions ? <p>{instructions}</p> : null}</div>
}

function renumber<T extends { sequence: number }>(stops: T[]): T[] { return stops.map((stop, index) => ({ ...stop, sequence: index + 1 })) }
/** Served under the Termin of the stop before it: the other operation at the same address, as the import marked it. */
function sharesTermin(stops: DraftStop[], index: number): boolean {
  const stop = stops[index], lead = stops[index - 1]
  if (!stop?.samePlaceAsPrevious || !lead || lead.type === stop.type) return false
  const key = (value: string) => value.trim().toLocaleLowerCase('de-DE')
  return !stop.appointmentLocal && !stop.appointmentWindowStartLocal && key(lead.address) === key(stop.address)
}
