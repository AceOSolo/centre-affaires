import { addDaysToIsoDate, isCalendarDate } from '../../lib/dates.ts'
import { dayFreeRanges, type PeriodAvailability } from './periode.ts'
import { availableStarts } from './public-selection.ts'
import { requestableRanges, requestBounds, type RequestPolicy } from './request-policy.ts'

/**
 * Règles du choix d'un jour (`choix-jour.tsx`), communes au jour du début et
 * au jour de fin des formulaires de réservation (ADR 095).
 *
 * Un jour où l'on ne peut rien demander ne se propose pas (recette du 11/12,
 * lot 1) : les pastilles le sautent, le calendrier le grise avec sa raison.
 */

/** Jours proposés d'un geste avant de passer par le calendrier. */
export const QUICK_DAYS = 6

/** Pourquoi un jour ne se propose pas : rien d'ouvert, ou tout est pris. */
export type DayUnavailability = 'ferme' | 'complet'

/** Les jours indisponibles d'une fenêtre ; un jour absent est libre. */
export type UnavailableDays = Readonly<Record<string, DayUnavailability>>

export const unavailabilityLabels: Record<DayUnavailability, string> = { ferme: 'fermé', complet: 'complet' }

/** Les premiers jours ouverts au choix, du premier permis au dernier, sans les jours indisponibles. */
export function quickDays(min: string, max: string, count = QUICK_DAYS, unavailable: UnavailableDays = {}): string[] {
  const days: string[] = []
  for (let day = min; day <= max && days.length < count; day = addDaysToIsoDate(day, 1)) {
    if (!unavailable[day]) days.push(day)
  }
  return days
}

/** Un jour complet et dans les bornes : seul celui-là est retenu. */
export function dayInRange(value: string, min: string, max: string): boolean {
  return isCalendarDate(value) && value >= min && value <= max
}

/** Le calendrier « Autre date » ne sert que s'il reste des jours au-delà des pastilles. */
export function needsCalendar(min: string, max: string, count = QUICK_DAYS, unavailable: UnavailableDays = {}): boolean {
  const last = quickDays(min, max, count, unavailable).at(-1)
  return last === undefined ? min < max : last < max
}

/** Le prochain jour libre après `day`, jusqu'à `max` ; aucun : `undefined`. */
export function nextFreeDay(day: string, max: string, unavailable: UnavailableDays = {}): string | undefined {
  for (let next = addDaysToIsoDate(day, 1); next <= max; next = addDaysToIsoDate(next, 1)) {
    if (!unavailable[next]) return next
  }
  return undefined
}

/**
 * Les jours d'une période où aucune arrivée n'est possible : `ferme` sans
 * heure d'ouverture (ou l'ouverture du jour déjà passée, préavis compris),
 * `complet` quand tout ce qui est ouvert est pris — réservations, demandes en
 * attente et créneaux pris dans Google Agenda (ADR 094). La même règle que
 * le formulaire, qui ne propose une heure que parmi ces arrivées.
 */
export function unavailableDays(period: PeriodAvailability, policy: RequestPolicy, now: Date): Record<string, DayUnavailability> {
  const { latest } = requestBounds(policy, now)
  const result: Record<string, DayUnavailability> = {}
  for (const day of period.days) {
    if (day.windows.length === 0) {
      result[day.date] = 'ferme'
      continue
    }
    const free = dayFreeRanges(period, day.date)
    if (availableStarts(requestableRanges(free, policy, now), now, latest).length > 0) continue
    result[day.date] = free.length === 0 ? 'complet' : 'ferme'
  }
  return result
}

/** Nombre de jours de `first` à `last`, les deux compris. */
export function daysFromTo(first: string, last: string): number {
  return Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000) + 1
}

/**
 * Les semaines d'un mois `AAAA-MM`, du lundi au dimanche : `null` pour les
 * cases hors du mois. Le calendrier « Autre date » les montre telles quelles.
 */
export function monthWeeks(month: string): (string | null)[][] {
  const first = `${month}-01`
  const offset = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7
  const cells: (string | null)[] = Array.from({ length: offset }, () => null)
  for (let day = first; day.startsWith(month); day = addDaysToIsoDate(day, 1)) cells.push(day)
  while (cells.length % 7 !== 0) cells.push(null)
  return Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7))
}
