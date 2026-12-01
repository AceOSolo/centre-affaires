import { addDaysToIsoDate, isCalendarDate } from '../../lib/dates.ts'

/**
 * Règles du choix d'un jour (`choix-jour.tsx`), communes au jour du début et
 * au jour de fin des formulaires de réservation (ADR 095).
 */

/** Jours proposés d'un geste avant de passer par le calendrier. */
export const QUICK_DAYS = 6

/** Les premiers jours ouverts au choix, du premier permis au dernier. */
export function quickDays(min: string, max: string, count = QUICK_DAYS): string[] {
  return Array.from({ length: count }, (_, index) => addDaysToIsoDate(min, index)).filter((day) => day <= max)
}

/** Un jour complet et dans les bornes : seul celui-là est retenu. */
export function dayInRange(value: string, min: string, max: string): boolean {
  return isCalendarDate(value) && value >= min && value <= max
}

/** Le calendrier « Autre date » ne sert que s'il reste des jours au-delà des pastilles. */
export function needsCalendar(min: string, max: string, count = QUICK_DAYS): boolean {
  return addDaysToIsoDate(min, count - 1) < max
}
