import Link from 'next/link'

import { TriangleAlertIcon } from '../../components/ui/icons.tsx'
import { formatDateTime, formatTime, toIsoDate } from '../../lib/dates.ts'
import { avecRetour } from '../../lib/retour.ts'
import { bookingHref } from './affichage.ts'
import type { GoogleCalendarConflictRow } from './agenda-google-queries.ts'

const lien =
  'font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/** Conflits nommés un à un ; le reste est compté. */
const SHOWN = 10

function period({ startsAt, endsAt }: { startsAt: Date; endsAt: Date }, timeZone: string): string {
  const sameDay = toIsoDate(startsAt, timeZone) === toIsoDate(endsAt, timeZone)
  return `${formatDateTime(startsAt, timeZone)} – ${sameDay ? formatTime(endsAt, timeZone) : formatDateTime(endsAt, timeZone)}`
}

/**
 * Alerte « créneau pris dans Google Agenda » (ADR 094) : un événement saisi
 * directement dans l'agenda Google d'une ressource tombe sur une réservation
 * du site. La réservation n'est pas touchée ; l'équipe décide. Le seul cas
 * anormal du planning : `--statut-conflit`, toujours avec icône et texte.
 *
 * Rien n'est rendu sans conflit.
 */
export function GoogleConflictsNotice({
  conflicts,
  timeZone,
  backTo,
}: {
  conflicts: readonly GoogleCalendarConflictRow[]
  timeZone: string
  backTo: string
}) {
  if (conflicts.length === 0) return null
  const rest = conflicts.length - SHOWN
  return (
    <section
      aria-labelledby="conflits-google-titre"
      className="rounded-lg border border-l-4 border-statut-conflit bg-white px-4 py-3 text-sm"
    >
      <h2 id="conflits-google-titre" className="flex items-center gap-2 text-sm font-semibold text-statut-conflit">
        <TriangleAlertIcon size={20} className="shrink-0" />
        {conflicts.length > 1
          ? `Conflit avec Google Agenda — ${conflicts.length} réservations`
          : 'Conflit avec Google Agenda — 1 réservation'}
      </h2>
      <p className="mt-1 max-w-prose text-muted-foreground">
        Un créneau a été pris directement dans l’agenda Google de la ressource alors qu’elle est
        réservée sur le site. La réservation n’a pas été modifiée : libérez le créneau dans Google, ou
        déplacez la réservation.
      </p>
      <ul className="mt-2 flex flex-col divide-y divide-border">
        {conflicts.slice(0, SHOWN).map((conflict) => (
          <li key={conflict.id} className="py-2">
            <span className="font-medium">{conflict.resource.name}</span> —{' '}
            <Link href={avecRetour(bookingHref(conflict.booking), backTo)} className={lien}>
              « {conflict.booking.title} »
            </Link>{' '}
            : occupé dans Google le <span className="tabular">{period(conflict, timeZone)}</span>.
          </li>
        ))}
      </ul>
      {rest > 0 && <p className="mt-1 text-muted-foreground">Et {rest > 1 ? `${rest} autres` : '1 autre'}.</p>}
    </section>
  )
}
