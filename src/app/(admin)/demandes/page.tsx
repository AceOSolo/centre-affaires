import Link from 'next/link'

import { FlashNotice } from '../../../components/ui/flash-notice.tsx'
import { can } from '../../../lib/auth/permissions.ts'
import { requireAnyPermission } from '../../../lib/auth/staff.ts'
import {
  formatDateTime,
  formatLongDate,
  toIsoDate,
  todayIsoDate,
} from '../../../lib/dates.ts'
import { currentTimeZone } from '../../../lib/tenant.ts'
import { adresseCourante, avecRetour } from '../../../lib/retour.ts'
import { MailRequestQueue } from '../../../modules/courrier/demandes-file.tsx'
import { listDomiciliationFilesToHandle } from '../../../modules/contrats/domiciliation-queries.ts'
import { listMailRequests } from '../../../modules/courrier/demandes-queries.ts'
import { groupStartNotice, pendingRequestStatuses } from '../../../modules/courrier/demandes-regles.ts'
import { findMailSpots } from '../../../modules/courrier/queries.ts'
import { frozenQuoteDisplay } from '../../../modules/facturation/devis.ts'
import { DismissOfferRequestForm } from '../../../modules/facturation/dismiss-offer-request-form.tsx'
import {
  DISMISSAL_REASON_MAX_LENGTH,
  OFFER_REQUEST_LIST_DAYS,
  listOfferRequests,
} from '../../../modules/facturation/offres-portail.ts'
import { primaryButtonClass } from '../../../modules/facturation/champs.tsx'
import { canPrevalidate, requestStage, requestStageLabels } from '../../../modules/facturation/parcours-devis.ts'
import { prevalidateProposalAction } from '../../../modules/facturation/parcours-devis-actions.ts'
import { ProposalActionButton } from '../../../modules/facturation/proposal-forms.tsx'
import { ProposalStatusBadge } from '../../../modules/facturation/proposal-status.tsx'
import {
  awaitsReception,
  proposalProductKey,
  proposalProductLabels,
  proposalsOfProduct,
} from '../../../modules/facturation/propositions.ts'
import { listProposals } from '../../../modules/facturation/propositions-queries.ts'
import { formatCents } from '../../../modules/facturation/tarifs.ts'
import {
  confirmBookingAction,
  refuseBookingAction,
} from '../../../modules/reservations/actions.ts'
import { formatBookingHours } from '../../../modules/reservations/affichage.ts'
import { ChannelLabel } from '../../../modules/reservations/canal.tsx'
import { periodDuration } from '../../../modules/reservations/periode.ts'
import { listPendingRequests } from '../../../modules/reservations/demandes-queries.ts'
import { totalWithOptions } from '../../../modules/reservations/options.ts'
import { listOptionsOf } from '../../../modules/reservations/options-queries.ts'
import { resourceTypeLabels } from '../../../modules/ressources/labels.ts'
import { parseProduct, typesOf } from '../../../modules/ressources/produits.ts'
import { demandesPermissions } from '../aujourdhui/journee.ts'

export const metadata = { title: 'Demandes' }

/** Demandes de courrier montrées ici ; au-delà, leur vue filtrée (`/courrier/demandes`). */
const MAIL_REQUESTS_SHOWN = 25

/**
 * File des demandes : réservations déposées depuis le site public (ADR 005)
 * ou depuis l'espace client, sur une ressource soumise à l'accord de
 * l'accueil (ADR 036) ; et offres groupées demandées depuis l'espace client
 * (`offer_requests`, ADR 041), dont l'accueil tire le contrat ou qu'il écarte.
 *
 * Chaque demande de réservation bloque déjà son créneau : traiter la file vite
 * n'est pas une question de confort, c'est ce qui libère les salles que
 * personne ne prendra.
 *
 * Les demandes de courrier des domiciliés (ouverture, numérisation,
 * réexpédition) y figurent aussi, sous la pastille Domiciliation (ADR 057) ;
 * leur historique reste dans la vue filtrée `/courrier/demandes`.
 */
export default async function DemandesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  // Une seule boîte de réception (ADR 048), des files de droits différents :
  // la page s'ouvre avec l'un d'eux, chaque section vérifie le sien (ADR 057).
  const { member } = await requireAnyPermission(demandesPermissions)
  const canHandleRequests = can(member.role, 'demandes.traiter')
  const canHandleMail = can(member.role, 'courrier.gerer')
  const params = await searchParams
  // Les fiches ouvertes d'ici y ramènent, filtres compris (recette du 17/11).
  const retour = adresseCourante('/demandes', params)
  // Le produit vient de la ligne « Demandes » du rayon (`?produit=bureaux`,
  // ADR 070) ; les pastilles de la page ont disparu (ADR 082).
  const product = parseProduct(params.produit)
  // « Autres demandes » (ADR 070) : ce qui ne relève d'aucun produit — offres
  // groupées, devis sans ressource —, la ligne de « Tous les services ».
  const others = !product && [params.produit].flat()[0] === 'autres'
  // Le courrier est la file de la domiciliation (ADR 057).
  const showsMail = canHandleMail && !others && (!product || product.key === 'domiciliation')
  // Pièces à vérifier et contrats signés à valider (ADR 091) : comptés dans
  // la cloche et le menu, donc montrés ici, au rayon Domiciliation.
  const showsDossiers = can(member.role, 'pieces.valider') && !others && (!product || product.key === 'domiciliation')
  const timeZone = await currentTimeZone()
  const [pending, offerRequests, openProposals, mailQueue] = await Promise.all([
    canHandleRequests && !others ? listPendingRequests(product && typesOf(product)) : [],
    // Les offres groupées ne relèvent d'aucun produit : file complète seulement.
    product || !canHandleRequests ? [] : listOfferRequests(),
    // Tout ce qui arrive se traite ici (ADR 048) : les devis à compléter aussi,
    // dont la domiciliation, qui ne réserve pas de créneau.
    // Les devis transmis aussi : celui d'une demande se prévalide sur sa carte (ADR 089).
    canHandleRequests ? listProposals({ statuses: ['draft', 'ready', 'sent'] }) : [],
    // Les demandes de courrier à traiter, dans l'ordre d'arrivée (ADR 057).
    showsMail
      ? listMailRequests({ statuses: pendingRequestStatuses }, { number: 1, size: MAIL_REQUESTS_SHOWN })
      : { rows: [], total: 0 },
  ])
  const domiciliationFiles = showsDossiers ? await listDomiciliationFilesToHandle() : []
  const [mailSpots, options] = await Promise.all([
    findMailSpots(
      mailQueue.rows.map((row) => row.mailItemId),
      timeZone,
    ),
    // Le matériel en option de chaque demande, sur sa carte (ADR 062).
    listOptionsOf(pending.map((booking) => booking.id)),
  ])
  const optionsOf = (bookingId: string) =>
    options.filter((option) => option.parentBookingId === bookingId && option.status !== 'cancelled')
  const mailNotice = groupStartNotice(params)
  const proposalOfBooking = new Map(
    openProposals.filter((proposal) => proposal.bookingId).map((proposal) => [proposal.bookingId, proposal]),
  )
  const proposalsToComplete = others
    ? openProposals.filter((proposal) => awaitsReception(proposal) && !proposalProductKey(proposal))
    : proposalsOfProduct(openProposals.filter(awaitsReception), product?.key)
  // Devis remis au client, qui attend son accord (ADR 089) : plus à l'accueil d'agir.
  const awaitingClient = (
    others
      ? openProposals.filter((proposal) => !proposalProductKey(proposal))
      : proposalsOfProduct(openProposals, product?.key)
  ).filter((proposal) => proposal.prevalidatedAt && proposal.bookingStatus !== 'confirmed')
  const showsBookings = canHandleRequests && !others && product?.key !== 'domiciliation'
  const canDrawContract = can(member.role, 'contrats.creer')
  const openOfferRequests = offerRequests.filter((request) => request.status === 'requested')

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="reservations-titre" className="flex flex-col gap-6">
        {/* Plus de pastilles par produit (ADR 082) : venant du menu, la page est
            déjà filtrée sur le rayon, et le titre dit lequel. La vue d'ensemble
            reste à un lien, sans entrée de menu en plus. */}
        <div>
          <h1 id="reservations-titre" className="text-2xl font-semibold tracking-tight">
            {product ? `Demandes — ${product.label}` : others ? 'Autres demandes' : 'Toutes les demandes'}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {others
              ? 'Ce qui ne relève d’aucun produit : offres groupées demandées depuis l’espace client et devis sans ressource. '
              : product
                ? `Ce qui arrive des clients pour le service « ${product.label} ». `
                : 'Tout ce qui arrive des clients : réservations à valider, courrier à ouvrir, numériser ou réexpédier, devis à compléter, offres demandées. '}
            {showsBookings && 'Une demande de réservation occupe déjà son créneau : la refuser le libère.'}
          </p>
          {(product || others) && (
            <Link
              href="/demandes"
              className="mt-2 inline-flex min-h-6 items-center text-sm font-medium text-primary underline-offset-2 hover:underline"
            >
              Voir toutes les demandes
            </Link>
          )}
        </div>

        {!showsBookings ? null : pending.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-white px-6 py-12 text-center">
            <p className="text-sm text-muted-foreground">
              {product
                ? `Aucune demande en attente pour ce produit (${product.label}).`
                : 'Aucune demande de réservation en attente.'}
            </p>
            <Link
              href="/aujourdhui"
              className="mt-4 inline-block text-sm text-muted-foreground underline-offset-2 hover:underline"
            >
              Revenir à « Aujourd’hui »
            </Link>
          </div>
        ) : (
          <ul className="flex flex-col gap-4">
            {pending.map((booking) => {
              const isoDate = toIsoDate(booking.startsAt, timeZone)
              const quote = frozenQuoteDisplay(booking)
              const equipment = optionsOf(booking.id)
              const total = equipment.length > 0 ? totalWithOptions([quote, ...equipment.map((option) => option.quote)]) : undefined
              // Depuis l'espace client : la personne de l'entreprise ; depuis la
              // page publique : les coordonnées saisies (ADR 005).
              const email = booking.bookedBy?.email ?? booking.requesterEmail
              const proposal = proposalOfBooking.get(booking.id)
              const stage = requestStage(booking, proposal)
              return (
                <li
                  key={booking.id}
                  // Ancre de la cloche de l'équipe (ADR 059) : la demande ciblée est cerclée.
                  id={`demande-${booking.id}`}
                  className="flex scroll-mt-4 flex-col gap-4 rounded-lg border border-border bg-white p-5 target:ring-2 target:ring-accent lg:flex-row lg:items-start lg:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-accent/15 px-2 py-0.5 text-xs font-medium text-primary">
                        {requestStageLabels[stage]}
                      </span>
                      <h2 className="font-medium">{booking.title}</h2>
                    </div>
                    {/* Matériel demandé seul après une réservation déjà validée (ADR 062). */}
                    {booking.parentBookingId && (
                      <p className="mt-1 text-sm text-muted-foreground">
                        En option d’une{' '}
                        <Link href={avecRetour(`/reservations/${booking.parentBookingId}`, retour)} className="underline-offset-2 hover:underline">
                          réservation de salle déjà validée
                        </Link>
                        .
                      </p>
                    )}

                    <p className="mt-2 text-sm capitalize text-muted-foreground">
                      {formatLongDate(isoDate, timeZone)}
                    </p>
                    <p className="text-sm text-muted-foreground tabular">
                      {formatBookingHours(booking, timeZone)} ({periodDuration(booking, timeZone)}) ·{' '}
                      {booking.resource.name} ({resourceTypeLabels[booking.resource.resourceType]})
                    </p>

                    <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
                      <dt className="text-muted-foreground">Canal</dt>
                      <dd>
                        <ChannelLabel channel={booking.channel} />
                      </dd>
                      {booking.clientName && (
                        <>
                          <dt className="text-muted-foreground">Client</dt>
                          <dd>
                            {booking.clientId ? (
                              <Link
                                href={avecRetour(`/clients/${booking.clientId}`, retour)}
                                className="underline-offset-2 hover:underline"
                              >
                                {booking.clientName}
                              </Link>
                            ) : (
                              booking.clientName
                            )}
                          </dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">Demandeur</dt>
                      <dd>{booking.bookedBy?.name ?? booking.requesterName ?? '—'}</dd>
                      <dt className="text-muted-foreground">Courriel</dt>
                      <dd>
                        {email ? (
                          <a href={`mailto:${email}`} className="underline-offset-2 hover:underline">
                            {email}
                          </a>
                        ) : (
                          '—'
                        )}
                      </dd>
                      {!booking.bookedBy && (
                        <>
                          <dt className="text-muted-foreground">Téléphone</dt>
                          <dd>
                            {booking.requesterPhone ? (
                              <a
                                href={`tel:${booking.requesterPhone.replace(/\s/g, '')}`}
                                className="underline-offset-2 hover:underline"
                              >
                                {booking.requesterPhone}
                              </a>
                            ) : (
                              '—'
                            )}
                          </dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">Montant</dt>
                      <dd className="tabular">
                        {quote
                          ? `${formatCents(quote.totalCents, quote.currency)} TTC, figé sur la demande`
                          : 'Non chiffrée : à préciser au client'}
                        {total?.currency && quote && (
                          <span className="block">
                            {formatCents(total.totalCents, total.currency)} TTC avec le matériel
                          </span>
                        )}
                      </dd>
                      {equipment.length > 0 && (
                        <>
                          <dt className="text-muted-foreground">Matériel</dt>
                          <dd>
                            <ul>
                              {equipment.map((option) => (
                                <li key={option.id}>
                                  <Link href={avecRetour(`/reservations/${option.id}`, retour)} className="underline-offset-2 hover:underline">
                                    {option.resource.name}
                                  </Link>
                                  <span className="text-muted-foreground tabular">
                                    {' '}
                                    — {option.quote ? `${formatCents(option.quote.totalCents, option.quote.currency)} TTC` : 'non chiffré'}
                                  </span>
                                </li>
                              ))}
                            </ul>
                            <span className="text-xs text-muted-foreground">Validé ou refusé avec la demande.</span>
                          </dd>
                        </>
                      )}
                      {proposal && (
                        <>
                          <dt className="text-muted-foreground">Devis</dt>
                          <dd className="flex flex-wrap items-center gap-2">
                            <Link
                              href={avecRetour(`/devis/${proposal.id}`, retour)}
                              className="font-medium text-primary underline-offset-2 hover:underline tabular"
                            >
                              {proposal.number}
                            </Link>
                            <ProposalStatusBadge status={proposal.status} prevalidatedAt={proposal.prevalidatedAt} remittedAt={proposal.remittedAt} />
                          </dd>
                        </>
                      )}
                    </dl>

                    {booking.notes && (
                      <p className="mt-3 whitespace-pre-line rounded-md bg-muted p-3 text-sm text-muted-foreground">
                        {booking.notes}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-col gap-3 lg:w-64">
                    {/* Avec un devis, l'accueil le remet au client, qui l'accepte (ADR 089) ;
                        sans devis, ou par exception, il confirme directement. */}
                    {proposal && canPrevalidate(proposal) ? (
                      <ProposalActionButton
                        action={prevalidateProposalAction}
                        fields={{ proposalId: proposal.id, retour }}
                        label="Prévalider et envoyer le devis"
                        pendingLabel="Envoi du devis…"
                        className={`${primaryButtonClass} w-full`}
                        hint="Le client le reçoit par courriel et l’accepte dans son espace ; la réservation est confirmée à son acceptation."
                      />
                    ) : (
                      proposal?.status === 'draft' && (
                        <Link href={avecRetour(`/devis/${proposal.id}`, retour)} className={`${primaryButtonClass} w-full text-center`}>
                          Compléter le devis
                        </Link>
                      )
                    )}
                    <form action={confirmBookingAction}>
                      <input type="hidden" name="id" value={booking.id} />
                      <button
                        type="submit"
                        className={
                          proposal
                            ? 'w-full rounded-md border border-border px-4 py-2 text-sm font-medium text-primary hover:bg-muted'
                            : 'w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover'
                        }
                      >
                        {proposal ? 'Confirmer sans attendre le devis' : 'Confirmer la réservation'}
                      </button>
                    </form>

                    <form action={refuseBookingAction} className="flex flex-col gap-2">
                      <input type="hidden" name="id" value={booking.id} />
                      <label htmlFor={`motif-${booking.id}`} className="text-sm font-medium">
                        Motif du refus <span className="font-normal text-muted-foreground">(facultatif)</span>
                      </label>
                      <input
                        id={`motif-${booking.id}`}
                        name="reason"
                        className="w-full rounded-sm border border-border px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/40"
                      />
                      <button
                        type="submit"
                        className="w-full rounded-md border border-destructive/30 px-4 py-2 text-sm font-medium text-destructive hover:bg-destructive/5"
                      >
                        Refuser
                      </button>
                    </form>

                    <Link
                      href={`/reservations?date=${isoDate}`}
                      className="text-center text-sm text-muted-foreground underline-offset-2 hover:underline"
                    >
                      Voir le planning du jour
                    </Link>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {showsDossiers && domiciliationFiles.length > 0 && (
        <section id="dossiers" aria-labelledby="dossiers-titre" className="flex scroll-mt-24 flex-col gap-3">
          <div>
            <h2 id="dossiers-titre" className="text-lg font-semibold tracking-tight">
              Pièces et contrats à traiter{' '}
              <span className="font-normal text-muted-foreground">({domiciliationFiles.length})</span>
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Pièces justificatives déposées par les domiciliés, à valider ou refuser, et contrats signés en ligne, à
              valider. Tout se fait dans le dossier du client (Domiciliation &gt; Pièces et contrats).
            </p>
          </div>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-white">
            {domiciliationFiles.map((file) => (
              <li
                key={`${file.kind}-${file.clientId}`}
                id={`dossier-${file.kind}-${file.clientId}`}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm"
              >
                <span>
                  <span className="font-medium">{file.clientName}</span>
                  {' — '}
                  {file.kind === 'pieces'
                    ? `${file.count} pièce${file.count > 1 ? 's' : ''} à vérifier`
                    : 'contrat signé, à valider'}
                </span>
                <Link
                  href={`/pieces-et-contrats/${file.clientId}#${file.kind === 'pieces' ? 'pieces' : 'contrat'}`}
                  className="inline-flex min-h-8 items-center font-medium text-primary underline-offset-2 hover:underline"
                >
                  {file.kind === 'pieces' ? 'Vérifier les pièces' : 'Valider le contrat'}
                  <span className="sr-only"> de {file.clientName}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {showsMail && (
        <section id="courrier" aria-labelledby="courrier-titre" className="flex scroll-mt-24 flex-col gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="courrier-titre" className="text-lg font-semibold tracking-tight">
                Courrier à traiter{' '}
                <span className="font-normal text-muted-foreground">({mailQueue.total})</span>
              </h2>
              <span className="rounded-full bg-accent/15 px-2 py-0.5 text-xs font-medium text-primary">
                Domiciliation
              </span>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              Ouvertures, numérisations et réexpéditions demandées par les domiciliés, dans l’ordre
              d’arrivée. La photo de l’enveloppe et le repère du pli aident à le retrouver ; chaque
              demande se fait ensuite sur la fiche du pli.
            </p>
          </div>

          {mailNotice && <FlashNotice key={mailNotice.done}>{mailNotice.done}</FlashNotice>}
          {mailNotice?.failure && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {mailNotice.failure}
            </p>
          )}

          {mailQueue.rows.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border bg-white px-6 py-8 text-center text-sm text-muted-foreground">
              Aucune demande de courrier à traiter. Les domiciliés demandent l’ouverture, la
              numérisation ou la réexpédition d’un pli depuis leur espace ;{' '}
              <Link href="/courrier/demandes?etat=toutes" className="underline underline-offset-2">
                les demandes déjà traitées
              </Link>{' '}
              restent consultables.
            </p>
          ) : (
            <MailRequestQueue
              rows={mailQueue.rows}
              spots={mailSpots}
              timeZone={timeZone}
              today={todayIsoDate(timeZone)}
              formId="courrier-prise-en-charge"
              hidden={{ retour: '/demandes', produit: product?.key ?? '' }}
              caption="Demandes de courrier à traiter"
              clientHref={(row) => `/clients/${row.clientId}`}
            />
          )}
          {mailQueue.rows.length > 0 && (
            <Link
              href="/courrier/demandes"
              className="inline-flex min-h-6 items-center gap-1.5 self-start text-sm font-medium text-primary underline-offset-2 hover:underline"
            >
              {mailQueue.total > mailQueue.rows.length
                ? `Voir les ${mailQueue.total} demandes de courrier, par nature et par client`
                : 'Toutes les demandes de courrier, historique compris'}
            </Link>
          )}
        </section>
      )}

      {canHandleRequests && (
      <section aria-labelledby="devis-titre" className="flex flex-col gap-4">
        <div>
          <h2 id="devis-titre" className="text-lg font-semibold tracking-tight">
            Devis à compléter ou à prévalider{' '}
            <span className="font-normal text-muted-foreground">({proposalsToComplete.length})</span>
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Domiciliations, véhicules, devis établis par l’accueil : à chiffrer ou à relire, puis à
            valider pour qu’ils partent vers Dolibarr. Ceux qui accompagnent une demande de
            réservation se traitent depuis sa carte, ci-dessus.
          </p>
        </div>
        {proposalsToComplete.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border bg-white px-6 py-8 text-center text-sm text-muted-foreground">
            Aucun devis à compléter. Un devis s’établit aussi à la main depuis{' '}
            <Link href="/devis/nouveau" className="underline underline-offset-2">
              « Nouveau devis »
            </Link>
            .
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2">Devis</th>
                  <th scope="col" className="px-4 py-2">Produit</th>
                  <th scope="col" className="px-4 py-2">Pour</th>
                  <th scope="col" className="px-4 py-2">Reçu le</th>
                  <th scope="col" className="px-4 py-2">État</th>
                </tr>
              </thead>
              <tbody>
                {proposalsToComplete.map((proposal) => (
                  <tr
                    key={proposal.id}
                    id={`devis-${proposal.id}`}
                    className="scroll-mt-4 border-b border-border last:border-0 target:bg-accent/10"
                  >
                    <td className="px-4 py-3">
                      <Link
                        href={avecRetour(`/devis/${proposal.id}`, retour)}
                        className="font-medium text-primary underline-offset-2 hover:underline tabular"
                      >
                        {proposal.number}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      {proposalProductLabels[proposal.product]}
                      {proposal.resourceName && (
                        <span className="block text-xs text-muted-foreground">{proposal.resourceName}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {proposal.clientName ?? proposal.requesterCompany ?? proposal.requesterName ?? '—'}
                      {!proposal.clientName && proposal.requesterEmail && (
                        <span className="block text-xs text-muted-foreground">{proposal.requesterEmail}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 tabular">{formatDateTime(proposal.createdAt, timeZone)}</td>
                    <td className="px-4 py-3">
                      <ProposalStatusBadge status={proposal.status} prevalidatedAt={proposal.prevalidatedAt} remittedAt={proposal.remittedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      )}

      {canHandleRequests && awaitingClient.length > 0 && (
        <section aria-labelledby="attente-client-titre" className="flex flex-col gap-4">
          <div>
            <h2 id="attente-client-titre" className="text-lg font-semibold tracking-tight">
              En attente du client{' '}
              <span className="font-normal text-muted-foreground">({awaitingClient.length})</span>
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Devis prévalidés : le client les accepte depuis son espace, ce qui confirme sa demande. Le
              créneau reste bloqué d’ici là. Un devis signé dans Dolibarr compte aussi.
            </p>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border bg-white">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Devis remis au client, en attente de son accord</caption>
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2">Devis</th>
                  <th scope="col" className="px-4 py-2">Produit</th>
                  <th scope="col" className="px-4 py-2">Client</th>
                  <th scope="col" className="px-4 py-2">Créneau</th>
                  <th scope="col" className="px-4 py-2">État</th>
                </tr>
              </thead>
              <tbody>
                {awaitingClient.map((proposal) => (
                  <tr key={proposal.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-3">
                      <Link
                        href={avecRetour(`/devis/${proposal.id}`, retour)}
                        className="font-medium text-primary underline-offset-2 hover:underline tabular"
                      >
                        {proposal.number}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      {proposalProductLabels[proposal.product]}
                      {proposal.resourceName && (
                        <span className="block text-xs text-muted-foreground">{proposal.resourceName}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {proposal.clientName ?? proposal.requesterCompany ?? proposal.requesterName ?? '—'}
                    </td>
                    <td className="px-4 py-3 tabular">
                      {proposal.bookingStartsAt ? formatDateTime(proposal.bookingStartsAt, timeZone) : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <ProposalStatusBadge status={proposal.status} prevalidatedAt={proposal.prevalidatedAt} remittedAt={proposal.remittedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!product && canHandleRequests && (
      <section aria-labelledby="offres-titre" className="flex flex-col gap-4">
        <div>
          <h2 id="offres-titre" className="text-lg font-semibold tracking-tight">
            Offres demandées depuis l’espace client{' '}
            <span className="font-normal text-muted-foreground">({openOfferRequests.length} à traiter)</span>
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Une demande n’engage rien : le contrat tiré de l’offre la traite, ou l’accueil l’écarte.
            Les demandes traitées restent affichées {OFFER_REQUEST_LIST_DAYS} jours ; le client
            retrouve les siennes dans son historique.
          </p>
        </div>
        {offerRequests.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border bg-white px-6 py-8 text-center text-sm text-muted-foreground">
            Aucune offre demandée. Les offres se présentent dans l’espace client depuis leur fiche
            (« Offres »).
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Demandée le</th>
                  <th scope="col" className="px-4 py-3 font-medium">Client</th>
                  <th scope="col" className="px-4 py-3 font-medium">Offre</th>
                  <th scope="col" className="px-4 py-3 font-medium">État et suite</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {offerRequests.map((request) => (
                  <tr key={request.id} id={`offre-${request.id}`} className="scroll-mt-4 align-top target:bg-accent/10">
                    <td className="whitespace-nowrap px-4 py-3 tabular">
                      {formatDateTime(request.requestedAt, timeZone)}
                    </td>
                    <td className="px-4 py-3">
                      <Link href={avecRetour(`/clients/${request.clientId}`, retour)} className="underline-offset-2 hover:underline">
                        {request.clientName}
                      </Link>
                      {request.requestedByName && (
                        <span className="block text-xs text-muted-foreground">
                          par {request.requestedByName}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">{request.offerName}</td>
                    <td className="px-4 py-3">
                      {request.status === 'contracted' && request.contract ? (
                        <Link
                          href={avecRetour(`/contrats/${request.contract.id}`, retour)}
                          className="underline-offset-2 hover:underline"
                        >
                          Contrat {request.contract.reference} établi
                        </Link>
                      ) : request.status === 'dismissed' ? (
                        <>
                          <span>
                            Écartée
                            {request.closedAt ? ` le ${formatDateTime(request.closedAt, timeZone)}` : ''}
                            {request.closedByName ? ` par ${request.closedByName}` : ''}
                          </span>
                          {request.dismissalReason && (
                            <span className="block text-xs text-muted-foreground">
                              Motif : {request.dismissalReason}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="font-medium">À traiter</span>
                          {canDrawContract ? (
                            <Link
                              href={`/contrats/nouveau/offre?${new URLSearchParams({ offre: request.offerId, client: request.clientId }).toString()}`}
                              className="block font-medium text-primary underline-offset-2 hover:underline"
                            >
                              Préparer le contrat
                            </Link>
                          ) : (
                            <span className="block text-muted-foreground">
                              Contrat : à transmettre à l’exploitant
                            </span>
                          )}
                          <DismissOfferRequestForm
                            requestId={request.id}
                            subject={`${request.offerName}, ${request.clientName}`}
                            maxLength={DISMISSAL_REASON_MAX_LENGTH}
                          />
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      )}
    </div>
  )
}
