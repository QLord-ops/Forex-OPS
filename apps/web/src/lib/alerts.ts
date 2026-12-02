/**
 * Alerts that reach the dispatcher outside the OPS tab: a sound, a Windows notification and a count in the tab title.
 * They work while OPS is open in a browser tab, also in the background.
 */
import { isWorkTime, lastShiftEnd, type WorkHours } from './work-hours'
import { showWorkerNotification } from './pwa'

export type AlertPriority = 'ACTION' | 'RISK' | 'INFO'
export interface AlertNotification {
  id: string; vehicleId: string; stopId?: string | null; type: string; message: string; createdAt: string; payloadJson?: string | null
  /** The truck's number as the fleet writes it, «B WY 8242»; older servers send none. */
  vehicleNumber?: string | null
  /** Set by the server: decisions first, then risks, then information. */
  priority?: AlertPriority
  /** Rings also outside the working day: left without BELADEN/ENTLADEN, critical stop. */
  urgent?: boolean
  /** No longer applies (BELADEN done, a newer jam); stays until the dispatcher reads it. */
  resolved?: boolean
  resolvedReason?: string | null
  /** The notification that stands for this truck; the truck's others fold under it (one card per truck). */
  leadId?: string
  /** Open notifications of this truck, the lead included. */
  stackSize?: number
}

/** Counts in the title and on the bell: only what still asks for the dispatcher. */
export const needsAttention = (item: AlertNotification) => !item.resolved && item.priority !== 'INFO'

/** The card shown for a truck. Without stack data (an older server) every notification is its own card. */
export const isLead = (item: AlertNotification) => !item.leadId || item.leadId === item.id

/** Settled only by its own buttons (BELADEN/ENTLADEN, attaching a Termin): «Понятно» on another card never closes it. */
export const answerRequired = (item: AlertNotification) => !item.resolved && (item.type === 'STOP_DEPARTED' || item.type === 'APPOINTMENT_MATCH')

/** The other open notifications of the lead's truck, newest first. */
export function stackOf(items: AlertNotification[], lead: AlertNotification): AlertNotification[] {
  return items.filter((item) => item.leadId === lead.id && item.id !== lead.id).sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

/** What «Понятно» on a truck's card closes: the card and everything under it except decisions that wait for an answer. */
export function closableWith(items: AlertNotification[], lead: AlertNotification): string[] {
  return [lead.id, ...stackOf(items, lead).filter((item) => !answerRequired(item)).map((item) => item.id)]
}

const SEEN_KEY = 'ops-alerted-notifications'
const SOUND_KEY = 'ops-alert-sound'
const BANNER_KEY = 'ops-alert-banner-dismissed'
const DEFERRED_KEY = 'ops-deferred-alerts'
export const BASE_TITLE = 'OPS FOREX'

export type AlertPermission = 'granted' | 'denied' | 'default' | 'unsupported'

export function alertPermission(): AlertPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return window.Notification.permission
}

export async function requestAlertPermission(): Promise<AlertPermission> {
  if (alertPermission() === 'unsupported') return 'unsupported'
  unlockSound()
  try { return await window.Notification.requestPermission() } catch { return alertPermission() }
}

export function soundEnabled() {
  try { return window.localStorage.getItem(SOUND_KEY) !== 'off' } catch { return true }
}

export function setSoundEnabled(on: boolean) {
  try { window.localStorage.setItem(SOUND_KEY, on ? 'on' : 'off') } catch { /* per-viewer convenience only */ }
  if (on) unlockSound()
}

export function bannerDismissed() {
  try { return window.localStorage.getItem(BANNER_KEY) === '1' } catch { return false }
}

export function dismissBanner() {
  try { window.localStorage.setItem(BANNER_KEY, '1') } catch { /* per-viewer convenience only */ }
}

export function readSeen(): string[] | null {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(SEEN_KEY) ?? 'null')
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : null
  } catch { return null }
}

export function writeSeen(ids: string[]) {
  try { window.sessionStorage.setItem(SEEN_KEY, JSON.stringify(ids.slice(-300))) } catch { /* storage may be unavailable */ }
}

/**
 * Which notifications should ring now. On the first poll of a tab nothing older rings one by one:
 * the backlog becomes one summary, so a reload does not set off a dozen sounds.
 */
export function pickNewAlerts(items: AlertNotification[], seen: string[] | null) {
  if (seen === null) return { fresh: [] as AlertNotification[], summary: items.length, seen: items.map((item) => item.id) }
  const known = new Set(seen)
  const fresh = items.filter((item) => !known.has(item.id))
  return { fresh, summary: 0, seen: [...seen, ...fresh.map((item) => item.id)] }
}

export function readDeferred(): string[] {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(DEFERRED_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch { return [] }
}

export function writeDeferred(ids: string[]) {
  try { window.sessionStorage.setItem(DEFERRED_KEY, JSON.stringify(ids.slice(-300))) } catch { /* storage may be unavailable */ }
}

/** Notifications that came after the last working day ended, while the dispatcher was away. */
export function nightItems(items: AlertNotification[], hours: WorkHours, now = new Date()) {
  if (!isWorkTime(now, hours)) return []
  const since = lastShiftEnd(now, hours)
  return items.filter((item) => {
    const at = new Date(item.createdAt)
    return (!since || at > since) && !isWorkTime(at, hours)
  })
}

/** The first of each truck: one sound and one count per truck, the list already comes most important first. */
export function onePerTruck(items: AlertNotification[]) {
  const trucks = new Set<string>()
  return items.filter((item) => !trucks.has(item.vehicleId) && Boolean(trucks.add(item.vehicleId)))
}

export interface AlertPlan {
  ring: AlertNotification[]
  /** One summary instead of many sounds: the backlog on the first poll, or what waited through the night. */
  summary: { total: number; decisions: number; night: boolean } | null
  seen: string[]
  deferred: string[]
}

/**
 * Which notifications ring now. Outside the working day only urgent ones ring; the rest wait silently
 * and the first poll of the working day gives one summary of them. `items` is every open notification, not only the
 * card of each truck: a new one under an older open decision of the same truck rings too (owner, 26.11).
 */
export function planAlerts(items: AlertNotification[], seen: string[] | null, deferred: string[], now: Date, hours: WorkHours): AlertPlan {
  const working = isWorkTime(now, hours)
  const open = new Set(items.map((item) => item.id))
  const summaryOf = (all: AlertNotification[], night: boolean) => {
    const list = all.filter(isLead)
    return list.length ? { total: list.length, decisions: list.filter((item) => needsAttention(item) && item.priority === 'ACTION').length, night } : null
  }
  if (seen === null) {
    const ids = items.map((item) => item.id)
    if (working) return { ring: [], summary: summaryOf(items.filter(needsAttention), false), seen: ids, deferred: [] }
    const urgent = items.filter((item) => item.urgent && needsAttention(item))
    return { ring: [], summary: summaryOf(urgent, false), seen: ids, deferred: items.filter((item) => !urgent.includes(item)).map((item) => item.id) }
  }
  const known = new Set(seen)
  const fresh = items.filter((item) => !known.has(item.id) && !item.resolved)
  const nextSeen = [...seen, ...items.filter((item) => !known.has(item.id)).map((item) => item.id)]
  if (working) {
    const waited = items.filter((item) => deferred.includes(item.id))
    return { ring: onePerTruck(fresh), summary: summaryOf(waited, true), seen: nextSeen, deferred: [] }
  }
  const ring = onePerTruck(fresh.filter((item) => item.urgent))
  const quiet = fresh.filter((item) => !item.urgent).map((item) => item.id)
  return { ring, summary: null, seen: nextSeen, deferred: [...deferred.filter((id) => open.has(id)), ...quiet] }
}

/**
 * The newest information that just rang comes up on the right for a short while (owner, 26.11): it has no place over the
 * map and no toast of its own, so before this only the bell knew it.
 */
export function flashOf(ring: AlertNotification[]): AlertNotification | null {
  return ring.filter((item) => !needsAttention(item)).sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null
}

export function titleWithCount(count: number) {
  return count > 0 ? `(${count > 99 ? '99+' : count}) ${BASE_TITLE}` : BASE_TITLE
}

export function alertHeading(type: string) {
  if (type === 'AUTO_ARRIVAL') return 'Прибытие по GPS'
  if (type === 'AUTO_STOP_EVENT') return 'Выехала из города, отметка записана'
  if (type === 'TRAFFIC_DELAY') return 'Пробка на маршруте'
  if (type === 'LONG_DWELL') return 'Долгая стоянка'
  if (type === 'APPOINTMENT_MATCH') return 'Термин нашёл свой тур'
  if (type === 'STOP_DEPARTED') return 'Машина уехала с точки'
  if (type === 'ROUTE_DEVIATION') return 'Отклонение от маршрута'
  if (type === 'TERMIN_MET') return 'Прибытие к Termin'
  if (type === 'PREVIOUS_TOUR_OPEN') return 'Прошлый тур не закрыт'
  if (type === 'STOP_MOVED_TO_GATE') return 'Точка перенесена на ворота'
  if (type === 'DRIVER_ARRIVAL') return 'Водитель отметил прибытие'
  if (type === 'DRIVER_STOP_EVENT') return 'Отметка водителя'
  if (type === 'DRIVER_PROBLEM') return 'Проблема на точке'
  return 'Уведомление OPS'
}

export function cardLink(vehicleId: string) {
  const id = encodeURIComponent(vehicleId)
  return `/?vehicleId=${id}&card=${id}`
}

export function showSystemAlert(item: AlertNotification, onOpen: (path: string) => void) {
  if (alertPermission() !== 'granted') return
  const title = alertHeading(item.type)
  const url = cardLink(item.vehicleId)
  // One window per notification id; requireInteraction keeps it on screen until the dispatcher reacts.
  // The installed app and Android only allow notifications through the service worker; a desktop tab uses the page.
  void showWorkerNotification(title, { body: item.message, tag: item.id, requireInteraction: true, icon: '/icons/icon-192.png', data: { url } }).then((shown) => {
    if (shown) return
    try {
      const page = new window.Notification(title, { body: item.message, tag: item.id, requireInteraction: true })
      page.onclick = () => { window.focus(); onOpen(url); page.close() }
    } catch { /* notifications are optional */ }
  })
}

export function summaryText(summary: { total: number; decisions: number; night: boolean }) {
  const head = summary.night ? `За ночь: ${summary.total}` : `Непрочитанных уведомлений: ${summary.total}`
  return summary.decisions ? `${head} · требуют решения: ${summary.decisions}` : head
}

export function showSummaryAlert(summary: { total: number; decisions: number; night: boolean }) {
  if (alertPermission() !== 'granted' || summary.total <= 0) return
  void showWorkerNotification(BASE_TITLE, { body: summaryText(summary), tag: 'ops-summary', icon: '/icons/icon-192.png', data: { url: '/' } }).then((shown) => {
    if (shown) return
    try { new window.Notification(BASE_TITLE, { body: summaryText(summary), tag: 'ops-summary' }).onclick = () => window.focus() } catch { /* ignore */ }
  })
}

let audio: AudioContext | null = null

/** Browsers start audio only after a click; the first click in OPS prepares it. */
export function unlockSound() {
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context) return
    audio ??= new Context()
    if (audio.state === 'suspended') void audio.resume()
  } catch { /* sound is optional */ }
}

/** Two tones for an arrival, three lower ones for traffic or a long stop. Generated, so no sound file and no CSP change. */
export function playAlertSound(type: string) {
  if (!soundEnabled()) return
  unlockSound()
  if (!audio) return
  const tones = type === 'AUTO_ARRIVAL' || type === 'AUTO_STOP_EVENT' || type === 'DRIVER_ARRIVAL' || type === 'DRIVER_STOP_EVENT' ? [880, 1175] : type === 'STOP_DEPARTED' || type === 'DRIVER_PROBLEM' ? [1175, 880, 1175] : [660, 660, 520]
  const start = audio.currentTime + 0.02
  tones.forEach((frequency, index) => {
    const oscillator = audio!.createOscillator()
    const gain = audio!.createGain()
    const at = start + index * 0.22
    oscillator.type = 'sine'
    oscillator.frequency.value = frequency
    gain.gain.setValueAtTime(0.0001, at)
    gain.gain.exponentialRampToValueAtTime(0.25, at + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18)
    oscillator.connect(gain).connect(audio!.destination)
    oscillator.start(at)
    oscillator.stop(at + 0.2)
  })
}

/**
 * «LKW 231 прибыла на выгрузку» → «Прибыла на выгрузку»: on the line over the map the truck stands in its badge. With
 * the truck's number its spaces stay part of it: «Грузовик B WY 8242: стоянка…» → «Стоянка…».
 */
export function withoutVehicle(title: string, vehicleNumber?: string | null): string {
  const number = vehicleNumber?.trim()
  const exact = number ? new RegExp(`^(?:LKW|Грузовик)\\s+${number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:?\\s*`, 'u') : null
  const rest = exact && exact.test(title) ? title.replace(exact, '') : title.replace(/^(?:LKW|Грузовик)\s+[^\s:,]+\s*:?\s*/u, '')
  return rest ? rest.charAt(0).toLocaleUpperCase('ru-RU') + rest.slice(1) : title
}

/** How long a notification that just rang stands first in «Требует решения» as «Новое» (owner, 02.12.2026). */
export const FRESH_MS = 30_000

/** Every notification that rang is new for 30 s from its own ring; the ones whose time ran out are dropped. */
export function markFresh(current: Record<string, number>, ring: AlertNotification[], now: number, ms = FRESH_MS): Record<string, number> {
  const next: Record<string, number> = {}
  for (const [id, until] of Object.entries(current)) if (until > now) next[id] = until
  for (const item of ring) next[item.id] = now + ms
  return next
}
