import { isCalendarDate, wallClockToUtc } from '../../lib/dates.ts'

/**
 * Lecture des agendas Google des ressources (ADR 094) : ce qu'un événement
 * Google rend indisponible sur le site.
 *
 * Ce fichier ne touche ni à la base ni à Google : ses règles se testent
 * seules. La lecture elle-même est dans `agenda-google-queries.ts`.
 */

/** Titre de l'indisponibilité posée pour un créneau pris dans Google : rien de l'événement n'est recopié. */
export const GOOGLE_BUSY_TITLE = 'Occupé (Google)'

/** Jusqu'où l'on lit : les 6 prochains mois (choix par défaut du lot, à confirmer en recette). */
export const READ_HORIZON_MONTHS = 6

/** Une lecture plus ancienne est refaite à l'ouverture du planning ou d'un formulaire. */
export const READ_MAX_AGE_MS = 5 * 60_000

export type Interval = { startsAt: Date; endsAt: Date }

/**
 * Un événement tel que Google le rend, réduit aux champs demandés
 * (`fields=`) : ni titre, ni description, ni participants ne sont même lus.
 */
export type GoogleEventItem = {
  id?: string
  status?: string
  transparency?: string
  location?: string
  start?: { dateTime?: string; date?: string }
  end?: { dateTime?: string; date?: string }
}

/** Fin de la fenêtre lue : la même heure, `months` mois plus tard. */
export function readHorizon(now: Date, months = READ_HORIZON_MONTHS): Date {
  const end = new Date(now)
  end.setUTCMonth(end.getUTCMonth() + months)
  return end
}

/**
 * Les événements que le site a lui-même écrits portent un identifiant dérivé
 * de la réservation (`googleEventId`) : les 32 caractères hexadécimaux d'un
 * UUID. Google, lui, génère des identifiants base32hex (lettres jusqu'à « v »)
 * d'une autre longueur, suffixés de la date pour l'occurrence d'une série.
 */
export function isSiteEvent(eventId: string | undefined): boolean {
  return eventId !== undefined && /^[0-9a-f]{32}$/.test(eventId)
}

function instantOf(edge: { dateTime?: string; date?: string } | undefined, timeZone: string): Date | undefined {
  if (edge?.dateTime) {
    const instant = new Date(edge.dateTime)
    return Number.isNaN(instant.getTime()) ? undefined : instant
  }
  // Un événement « toute la journée » : de minuit à minuit, à l'heure du centre.
  if (edge?.date && isCalendarDate(edge.date)) return wallClockToUtc(`${edge.date}T00:00`, timeZone)
  return undefined
}

/**
 * Le créneau qu'un événement Google occupe, ou `undefined` s'il ne bloque
 * rien :
 *
 * - un événement annulé ;
 * - un événement « Disponible » (`transparency: transparent`) — choix par
 *   défaut du lot ;
 * - un événement écrit par le site (c'est déjà une réservation) ;
 * - un événement sans début ni fin lisibles.
 */
export function busyIntervalOf(event: GoogleEventItem, timeZone: string): Interval | undefined {
  if (event.status === 'cancelled') return undefined
  if (event.transparency === 'transparent') return undefined
  if (isSiteEvent(event.id)) return undefined
  const startsAt = instantOf(event.start, timeZone)
  const endsAt = instantOf(event.end, timeZone)
  if (!startsAt || !endsAt || endsAt <= startsAt) return undefined
  return { startsAt, endsAt }
}

const normalized = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()

/**
 * Les ressources qu'un événement occupe, quand plusieurs partagent le même
 * agenda (« Autre Salle », ADR 072).
 *
 * Le site écrit le nom de la ressource dans le lieu de ses événements ;
 * l'équipe peut faire de même dans Google. Un lieu qui nomme une ou plusieurs
 * de ces ressources n'occupe qu'elles. Sans nom reconnu, l'événement les
 * occupe toutes : un créneau pris qu'on ne sait pas attribuer reste pris
 * (choix par défaut, à confirmer en recette).
 */
export function resourcesForEvent<R extends { id: string; name: string }>(
  location: string | undefined,
  sharing: readonly R[],
): R[] {
  if (sharing.length <= 1) return [...sharing]
  const where = location ? normalized(location) : ''
  const named = where ? sharing.filter((resource) => where.includes(normalized(resource.name))) : []
  return named.length ? named : [...sharing]
}

/** Réunit les créneaux qui se chevauchent ou se touchent, triés par début. */
export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals.toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
  const merged: Interval[] = []
  for (const { startsAt, endsAt } of sorted) {
    const last = merged.at(-1)
    if (last && startsAt <= last.endsAt) {
      if (endsAt > last.endsAt) last.endsAt = endsAt
    } else {
      merged.push({ startsAt, endsAt })
    }
  }
  return merged
}

/** Ce qui reste des créneaux `busy` une fois retirées les occupations `taken`, bornes `[)`. */
export function subtractIntervals(busy: readonly Interval[], taken: readonly Interval[]): Interval[] {
  const blockers = mergeIntervals(taken)
  const rest: Interval[] = []
  for (const interval of mergeIntervals(busy)) {
    let cursor = interval.startsAt
    for (const blocker of blockers) {
      if (blocker.endsAt <= cursor || blocker.startsAt >= interval.endsAt) continue
      if (blocker.startsAt > cursor) rest.push({ startsAt: cursor, endsAt: blocker.startsAt })
      if (blocker.endsAt > cursor) cursor = blocker.endsAt
      if (cursor >= interval.endsAt) break
    }
    if (cursor < interval.endsAt) rest.push({ startsAt: cursor, endsAt: interval.endsAt })
  }
  return rest
}

export type Occupation = Interval & { id: string; kind: string; fromGoogle: boolean }

export type BusyPlan = {
  /** Les indisponibilités « Occupé (Google) » que la ressource doit avoir. */
  wanted: Interval[]
  /** Celles posées par une lecture précédente et qui n'ont plus lieu d'être. */
  toCancel: string[]
  /** Celles qui manquent. */
  toInsert: Interval[]
  /** Réservations du site sur un créneau pris dans Google : la partie qui chevauche. */
  conflicts: (Interval & { bookingId: string })[]
}

const sameInterval = (a: Interval, b: Interval) =>
  a.startsAt.getTime() === b.startsAt.getTime() && a.endsAt.getTime() === b.endsAt.getTime()

/**
 * Ce qu'une lecture doit changer sur une ressource.
 *
 * `busy` : les créneaux pris dans Google ; `occupations` : ce qui occupe déjà
 * la ressource sur la fenêtre lue (non annulé). Les créneaux Google ne
 * recouvrent jamais une autre occupation : la base le refuserait
 * (décision 3), et une réservation du site n'est jamais touchée. Ils en sont
 * retirés ; ce qui recouvre une réservation ou un contrat devient un conflit,
 * à montrer à l'équipe. Une indisponibilité posée à la main ne fait pas
 * conflit : le créneau est bloqué de toute façon.
 */
export function planBusySlots(busy: readonly Interval[], occupations: readonly Occupation[]): BusyPlan {
  const mine = occupations.filter((occupation) => occupation.fromGoogle)
  const others = occupations.filter((occupation) => !occupation.fromGoogle)
  const merged = mergeIntervals(busy)
  const wanted = subtractIntervals(merged, others)

  const conflicts: BusyPlan['conflicts'] = []
  for (const booking of others) {
    if (booking.kind !== 'booking' && booking.kind !== 'contract') continue
    for (const interval of merged) {
      const startsAt = new Date(Math.max(interval.startsAt.getTime(), booking.startsAt.getTime()))
      const endsAt = new Date(Math.min(interval.endsAt.getTime(), booking.endsAt.getTime()))
      if (endsAt > startsAt) conflicts.push({ bookingId: booking.id, startsAt, endsAt })
    }
  }

  return {
    wanted,
    toCancel: mine.filter((slot) => !wanted.some((interval) => sameInterval(interval, slot))).map((slot) => slot.id),
    toInsert: wanted.filter((interval) => !mine.some((slot) => sameInterval(interval, slot))),
    conflicts,
  }
}
