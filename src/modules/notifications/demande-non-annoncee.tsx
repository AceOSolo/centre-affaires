import Link from 'next/link'

import { TriangleAlertIcon } from '../../components/ui/icons.tsx'
import { formatDateTime } from '../../lib/dates.ts'
import type { UnannouncedRequest } from './alertes.ts'
import { UNANNOUNCED_TITLE, unannouncedJournalHref, unannouncedReason } from './cloche.ts'

const lien =
  'inline-flex min-h-6 items-center font-medium text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/**
 * Bandeau en tête d'« Aujourd'hui » (ADR 107) : la dernière alerte de demande
 * n'a prévenu personne. Visible de toute l'équipe qui voit la page ; le lien
 * vers le réglage n'est donné qu'à qui peut le faire, les autres sont invités
 * à prévenir un exploitant. Disparaît dès qu'une alerte part de nouveau.
 */
export function UnannouncedRequestNotice({
  unannounced,
  timeZone,
  canSettle,
  canReadJournal,
}: {
  unannounced: UnannouncedRequest | null
  timeZone: string
  canSettle: boolean
  canReadJournal: boolean
}) {
  if (!unannounced) return null
  return (
    <section
      aria-labelledby="demande-non-annoncee"
      className="rounded-lg border border-l-4 border-statut-conflit bg-white px-4 py-3 text-sm"
    >
      <h2 id="demande-non-annoncee" className="flex items-center gap-2 text-sm font-semibold text-statut-conflit">
        <TriangleAlertIcon size={20} className="shrink-0" />
        {UNANNOUNCED_TITLE}
      </h2>
      <p className="mt-1 max-w-prose text-muted-foreground">
        Le courriel d’alerte du{' '}
        <time dateTime={unannounced.sentAt.toISOString()} className="tabular">
          {formatDateTime(unannounced.sentAt, timeZone)}
        </time>{' '}
        n’est parti chez personne : {unannouncedReason(unannounced.status, unannounced.error)}. La demande
        attend quand même dans « Demandes ».
        {!canSettle && ' Prévenez un exploitant ou la direction, qui règlent les alertes.'}
      </p>
      <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 empty:hidden">
        {canSettle && (
          <Link href="/reglages/alertes" className={lien}>
            Régler les alertes des demandes
          </Link>
        )}
        {canReadJournal && (
          <Link href={unannouncedJournalHref(unannounced.sentAt, timeZone)} className={lien}>
            Voir les messages envoyés ce jour-là
          </Link>
        )}
      </p>
    </section>
  )
}
