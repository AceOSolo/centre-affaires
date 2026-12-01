import { formatMinutes } from '../../lib/dates.ts'
import { thresholdUnit, type QuantityRules } from './tarifs.ts'

/**
 * Unités de temps d'une réservation, expliquées (ADR 088) : leur durée, la
 * règle qui fait passer de l'une à l'autre, la phrase montrée au client.
 *
 * Module pur, chargé aussi côté client. Le calcul reste celui de `devis.ts`
 * et de `tarifs.ts` : ce module le **décrit**, il ne chiffre rien.
 */

/** Les unités de temps, dans l'ordre de l'écran. Le forfait n'en est pas une. */
export const timeUnits = ['hour', 'half_day', 'day', 'week', 'month'] as const
export type TimeUnit = (typeof timeUnits)[number]

export const timeUnitNames: Record<TimeUnit, string> = {
  hour: 'Heure',
  half_day: 'Demi-journée',
  day: 'Journée',
  week: 'Semaine',
  month: 'Mois',
}

export type UnitRules = QuantityRules & { rateUnitPhrases?: Partial<Record<TimeUnit, string>> | null }

/** Durée d'une unité, en clair : ce que le calcul compte réellement. */
export function unitDurationText(unit: TimeUnit, rules: QuantityRules): string {
  if (unit === 'hour') return '1 h'
  if (unit === 'half_day') return formatMinutes(rules.halfDayMinutes)
  if (unit === 'day') return 'Le jour entier'
  if (unit === 'week') return '7 jours'
  return 'Un mois du calendrier'
}

/** Quand l'unité s'applique, en une phrase, d'après les seuils et la tolérance. */
export function unitWhenText(unit: TimeUnit, rules: QuantityRules): string {
  const half = rules.halfDayFromMinutes
  const day = rules.dayFromMinutes
  const thresholds = Boolean(half && day)
  if (unit === 'hour') {
    return thresholds
      ? `Sur un jour, jusqu’à ${formatMinutes(half!)}. Chaque heure entamée est due.`
      : 'Sur un jour, quand c’est le moins cher. Chaque heure entamée est due.'
  }
  if (unit === 'half_day') {
    return thresholds
      ? `Sur un jour, au-delà de ${formatMinutes(half!)} et jusqu’à ${formatMinutes(day!)} : une demi-journée.`
      : `Sur un jour, quand c’est le moins cher. Chaque tranche de ${formatMinutes(rules.halfDayMinutes)} entamée est due.`
  }
  if (unit === 'day') {
    return thresholds
      ? `Sur un jour, au-delà de ${formatMinutes(day!)} : une journée, quelle que soit la fin. Sur plusieurs jours : une journée par jour.`
      : 'Sur un jour, quand c’est le moins cher. Sur plusieurs jours : une journée par jour.'
  }
  if (unit === 'week') return 'Sur plusieurs jours, quand les journées coûteraient plus cher. Chaque semaine entamée est due.'
  return 'Seulement quand la formule de location au mois est choisie. Chaque mois entamé est dû.'
}

/** La règle de passage, ligne par ligne, telle que l'écran l'affiche. */
export function passageRuleLines(rules: QuantityRules): string[] {
  const half = rules.halfDayFromMinutes
  const day = rules.dayFromMinutes
  const tolerance = rules.startedUnitToleranceMinutes
  const lines =
    half && day
      ? [
          `Jusqu’à ${formatMinutes(half)} : à l’heure.`,
          `Au-delà de ${formatMinutes(half)} et jusqu’à ${formatMinutes(day)} : une demi-journée.`,
          `Au-delà de ${formatMinutes(day)} : une journée.`,
        ]
      : [
          'Aucun seuil réglé : sur un jour, la grille retient l’unité la moins chère (heure, demi-journée ou journée).',
        ]
  lines.push('Sur plusieurs jours : une journée par jour, ou la semaine si elle coûte moins.')
  lines.push(
    tolerance > 0
      ? `Tolérance : les ${tolerance} premières minutes au-delà d’un seuil ou d’une unité ne comptent pas.`
      : 'Aucune tolérance : le décompte commence dès la première minute au-delà du seuil.',
  )
  return lines
}

/** Phrase par défaut pour le client, tirée des règles. */
export function defaultUnitPhrase(unit: TimeUnit, rules: QuantityRules): string {
  const half = rules.halfDayFromMinutes
  const day = rules.dayFromMinutes
  if (unit === 'hour') {
    return half && day
      ? `À l’heure, jusqu’à ${formatMinutes(half)} de réservation : chaque heure commencée est due.`
      : 'À l’heure : chaque heure commencée est due.'
  }
  if (unit === 'half_day') return `Une demi-journée : jusqu’à ${formatMinutes(rules.halfDayMinutes)}, le matin ou l’après-midi.`
  if (unit === 'day') return 'Une journée : la ressource vous est réservée toute la journée.'
  if (unit === 'week') return 'Une semaine : sept jours consécutifs.'
  return 'Un mois : du jour d’arrivée à la veille du même jour le mois suivant.'
}

/** La phrase montrée au client : celle du centre, sinon celle par défaut. */
export function unitPhrase(unit: TimeUnit, rules: UnitRules): string {
  return rules.rateUnitPhrases?.[unit]?.trim() || defaultUnitPhrase(unit, rules)
}

/**
 * Pourquoi le devis a retenu cette unité, pour le simulateur. `unit` est
 * l'unité retenue par `quoteBooking`, `severalDays` le fait que le créneau
 * déborde de son premier jour.
 */
export function quoteReason(input: {
  durationMinutes: number
  severalDays: boolean
  unit: TimeUnit
  rules: QuantityRules
}): string {
  const { durationMinutes, severalDays, unit, rules } = input
  if (severalDays) return 'Sur plusieurs jours : des journées, ou la semaine si elle coûte moins.'
  const imposed = thresholdUnit(durationMinutes, rules)
  if (imposed && imposed === unit) {
    const lines = passageRuleLines(rules)
    return `Seuils du centre — ${lines[unit === 'hour' ? 0 : unit === 'half_day' ? 1 : 2]}`
  }
  if (imposed) return 'L’unité des seuils n’a pas de prix pour cette ressource : la moins chère est retenue.'
  return 'Aucun seuil réglé : l’unité la moins chère est retenue.'
}

/**
 * Ce qui se saisit sur la ligne de chaque unité (ADR 097) : sa durée et le
 * seuil au-delà duquel on passe à l'unité suivante, quand ils se règlent.
 */
export const unitRowFields: Record<TimeUnit, { duration?: string; next?: string }> = {
  hour: { next: 'halfDayFromMinutes' },
  half_day: { duration: 'halfDayMinutes', next: 'dayFromMinutes' },
  day: {},
  week: {},
  month: {},
}

/** Les réglages rares, repliés sous « Plus d'options » : tolérance et phrases. */
export const rareUnitFields: readonly string[] = [
  'startedUnitToleranceMinutes',
  ...timeUnits.map((unit) => `phrase_${unit}`),
]

/** Ce que dit la ligne d'une unité qui ne mène à aucune autre par un seuil. */
export function unitRowNote(unit: TimeUnit): string | undefined {
  if (unit === 'day') return 'Sur plusieurs jours : une journée par jour.'
  if (unit === 'week') return 'Sur plusieurs jours, quand elle coûte moins que les journées.'
  if (unit === 'month') return 'Seulement avec la formule de location au mois.'
  return undefined
}

/**
 * Lit une durée saisie : « 4 h », « 4 h 30 », « 4h30 », « 4:30 », « 45 min »,
 * « 4,5 » (heures). Rend des minutes entières, ou `undefined`.
 */
export function parseDurationInput(input: string): number | undefined {
  const text = input.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!text) return undefined
  let match = /^(\d{1,3}) ?min$/.exec(text)
  if (match) return Number(match[1])
  match = /^(\d{1,3}) ?(?:h|:) ?(\d{1,2})? ?(?:min)?$/.exec(text)
  if (match) {
    const minutes = match[2] ? Number(match[2]) : 0
    return minutes < 60 ? Number(match[1]) * 60 + minutes : undefined
  }
  match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text)
  if (match) {
    // Heures décimales lues chiffre à chiffre : 4,5 → 270, sans flottant.
    const fraction = (match[2] ?? '').padEnd(2, '0')
    const hundredths = Number(match[1]) * 100 + Number(fraction)
    return (hundredths * 60) % 100 === 0 ? (hundredths * 60) / 100 : undefined
  }
  return undefined
}

/** Minutes au format de saisie : 270 → « 4 h 30 ». */
export function durationToInput(minutes: number | null | undefined): string {
  return minutes ? formatMinutes(minutes) : ''
}
