import Link from 'next/link'

import {
  ArrowRightIcon,
  CalendarIcon,
  CheckIcon,
  ClockIcon,
  FileTextIcon,
  MailIcon,
  TriangleAlertIcon,
} from '../../../components/ui/icons.tsx'
import { RequiredNote } from '../../../components/ui/obligatoire.tsx'
import { formatCalendarDate, formatDateTime, formatLongDate, toIsoDate } from '../../../lib/dates.ts'
import { formatBookingHours } from '../../../modules/reservations/affichage.ts'
import { contractTypeLabels } from '../../../modules/contrats/labels.ts'
import { mailKindLabels } from '../../../modules/courrier/labels.ts'
import { DepositForm } from '../../../modules/clients/pieces-depot.tsx'
import { loadClientDocumentSpace } from '../../../modules/clients/pieces-queries.ts'
import { clientStateLabels, missingCount, type ChecklistState } from '../../../modules/clients/pieces-regles.ts'
import { requireClientAccount } from '../../../modules/clients/session.ts'
import { proposalStageOf, requestStageClientLabels } from '../../../modules/facturation/parcours-devis.ts'
import { domiciliationRequestStatusLabel } from '../../../modules/facturation/propositions-portail.ts'
import { unreadMailPhrase } from '../../../modules/notifications/cloche-client.ts'
import { loadClientSpace } from './espace.ts'

export const metadata = { title: 'Mon espace' }

const primaire = 'press inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover'
/** L'état d'une pièce se lit à l'icône et au libellé ; la teinte ne fait que l'appuyer. */
const pieceStateStyles: Record<ChecklistState, string> = {
  missing: 'border border-primary text-primary',
  received: 'border border-accent bg-accent/10 text-primary',
  accepted: 'bg-primary text-primary-foreground',
  refused: 'border border-destructive/40 bg-destructive/5 text-destructive',
}
const pieceStateIcons = {
  missing: FileTextIcon,
  received: ClockIcon,
  accepted: CheckIcon,
  refused: TriangleAlertIcon,
} satisfies Record<ChecklistState, unknown>

const lien = 'inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline'

/**
 * Accueil de l'espace client : ce qui demande une action d'abord, puis une
 * carte par sujet que l'entreprise utilise. Chaque carte mène à sa rubrique ;
 * aucune n'apparaît vide — un nouveau client voit seulement de quoi réserver.
 *
 * Pas de factures ni de reste à régler : Dolibarr facture (ADR 046), les
 * tables de facturation du site sont en sommeil. Ils reviendront, lus depuis
 * Dolibarr, avec la seconde tranche.
 */
export default async function CompteAccueilPage() {
  const space = await loadClientSpace(await requireClientAccount())
  const { user, tenant, upcoming, mail, latestMail, activeContracts, toSign, domiciliated } = space
  const timeZone = tenant.timezone
  const prenom = user.name?.trim().split(/\s+/)[0]
  const prochaine = upcoming[0]
  // Une demande de domiciliation en cours : ses pièces justificatives se
  // déposent depuis sa carte (ADR 075, recette du 17/11).
  const pieces = space.domiciliationRequests.length > 0 ? await loadClientDocumentSpace(space.accounts) : []
  const piecesToDeposit = pieces.some((entry) => entry.items.some((item) => item.canDeposit))

  const aFaire = [
    toSign > 0 && {
      href: '/compte/etats-des-lieux',
      Icon: FileTextIcon,
      texte: `${toSign} état${toSign > 1 ? 's' : ''} des lieux à signer`,
      detail: 'Relisez-le et signez en ligne.',
    },
    // Devis remis par l'accueil, à accepter (ADR 089).
    space.proposalsToAccept > 0 && {
      href: '/compte/devis',
      Icon: FileTextIcon,
      texte: `${space.proposalsToAccept} devis à accepter`,
      detail: 'Consultez-le et acceptez-le en ligne : votre demande sera confirmée.',
    },
    // Le nombre de plis non lus, dit d'emblée et en toutes lettres (ADR 077).
    domiciliated && mail.unread > 0 && {
      href: '/compte/courrier',
      Icon: MailIcon,
      texte: unreadMailPhrase(mail.unread),
      detail: 'Dans votre boîte aux lettres.',
    },
  ].filter((item): item is Exclude<typeof item, false> => item !== false)

  return (
    <div className="flex flex-col gap-10">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-primary sm:text-4xl">
          Bonjour{prenom ? ` ${prenom}` : ''}
        </h1>
        <p className="mt-2 text-muted-foreground">
          {aFaire.length > 0
            ? `${aFaire.length} chose${aFaire.length > 1 ? 's' : ''} à voir aujourd’hui.`
            : 'Rien ne vous attend pour le moment.'}
        </p>
      </div>

      {aFaire.length > 0 && (
        <section aria-labelledby="a-faire">
          <h2 id="a-faire" className="sr-only">À faire</h2>
          <ul className="grid gap-3 lg:grid-cols-3">
            {aFaire.map(({ href, Icon, texte, detail }) => (
              <li key={href}>
                <Link href={href} className="group flex min-h-11 items-center gap-4 rounded-lg border-2 border-primary/20 bg-accent/5 p-4 transition-colors hover:border-primary">
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"><Icon size={20} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-primary">{texte}</span>
                    {detail && <span className="mt-0.5 block text-sm text-muted-foreground">{detail}</span>}
                  </span>
                  <ArrowRightIcon size={20} className="shrink-0 text-primary transition-transform duration-150 ease-out group-hover:translate-x-0.5" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Une demande de domiciliation n'est qu'un devis : sa seule trace ici (ADR 068). */}
        {space.domiciliationRequests.length > 0 && (
          <Carte
            titre={space.domiciliationRequests.length > 1 ? 'Demandes de domiciliation' : 'Demande de domiciliation'}
            Icon={MailIcon}
          >
            <ul className="divide-y divide-border">
              {space.domiciliationRequests.map((demande) => (
                <li key={demande.id} className="py-2.5 first:pt-0">
                  <p className="font-medium text-foreground">
                    {demande.company ? `Domiciliation de ${demande.company}` : 'Domiciliation'}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Déposée le {formatCalendarDate(toIsoDate(demande.createdAt, timeZone))} · réf.{' '}
                    <span className="tabular">{demande.number}</span>
                  </p>
                  <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-sm font-medium text-primary">
                    <ClockIcon size={20} />
                    {domiciliationRequestStatusLabel(demande)}
                  </p>
                </li>
              ))}
            </ul>
            {pieces.some((entry) => entry.items.length > 0) ? (
              <div className="mt-4 flex flex-col gap-4 border-t border-border pt-4">
                <div>
                  <h3 className="text-base font-semibold text-foreground">Vos pièces justificatives</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Déposez chaque pièce en PDF ou en photo : l’équipe la vérifie avant la signature.
                  </p>
                  {piecesToDeposit && <RequiredNote className="mt-1" />}
                </div>
                {pieces.map((entry) => (
                  <div key={entry.clientId} className="flex flex-col gap-3">
                    {pieces.length > 1 && <p className="text-sm font-medium text-foreground">{entry.clientName}</p>}
                    <p className="text-sm text-muted-foreground">
                      {missingCount(entry.items) === 0
                        ? 'Toutes les pièces sont déposées.'
                        : `${missingCount(entry.items)} pièce${missingCount(entry.items) > 1 ? 's' : ''} à déposer.`}
                    </p>
                    <ul className="flex flex-col gap-3">
                      {entry.items.map((item) => {
                        const StateIcon = pieceStateIcons[item.state]
                        return (
                          <li key={item.kind.code} className="flex flex-col gap-2 rounded-lg border border-border p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <span className="min-w-0 font-medium text-foreground">{item.kind.label}</span>
                              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${pieceStateStyles[item.state]}`}>
                                <StateIcon size={16} />
                                {clientStateLabels[item.state]}
                              </span>
                            </div>
                            {item.state === 'refused' && item.latest?.refusalReason && (
                              <p className="text-sm text-foreground">
                                <span className="font-medium">Motif du refus : </span>
                                <span className="whitespace-pre-line">{item.latest.refusalReason}</span>
                              </p>
                            )}
                            <DepositForm
                              clientId={entry.clientId}
                              kindCode={item.kind.code}
                              kindLabel={item.kind.label}
                              replacing={item.state === 'refused'}
                              open={item.canDeposit}
                            />
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">
                Notre équipe vous recontacte pour le devis et les pièces à fournir avant la signature.
              </p>
            )}
            <Actions>
              <Link href="/compte/pieces" className={lien}>
                Mes pièces justificatives <ArrowRightIcon size={20} />
              </Link>
            </Actions>
          </Carte>
        )}

        <Carte titre="Réservations" Icon={CalendarIcon}>
          {prochaine ? (
            <>
              <p className="text-sm text-muted-foreground">Prochaine réservation</p>
              <p className="mt-1 text-lg font-semibold text-foreground first-letter:uppercase">{formatLongDate(toIsoDate(prochaine.startsAt, timeZone), timeZone)}</p>
              <p className="mt-0.5 tabular">{formatBookingHours(prochaine, timeZone)} · {prochaine.resourceName}</p>
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-sm font-medium text-primary">
                {prochaine.status === 'confirmed' ? <CheckIcon size={20} /> : <ClockIcon size={20} />}
                {prochaine.status === 'confirmed'
                  ? 'Confirmée'
                  : requestStageClientLabels[proposalStageOf(space.proposals, prochaine.id)]}
              </p>
              {upcoming.length > 1 && <p className="mt-3 text-sm text-muted-foreground">Et {upcoming.length - 1} autre{upcoming.length > 2 ? 's' : ''} à venir.</p>}
            </>
          ) : (
            <p className="text-muted-foreground">Aucune réservation à venir. Salles et bureaux se réservent ici, à l’heure ou à la journée.</p>
          )}
          <Actions>
            <Link href="/compte/reservations/nouvelle" className={primaire}>Réserver un créneau</Link>
            <Link href="/compte/reservations" className={lien}>Toutes mes réservations <ArrowRightIcon size={20} /></Link>
          </Actions>
        </Carte>

        {domiciliated && (
          <Carte
            titre="Courrier"
            Icon={MailIcon}
            pastille={mail.unread > 0 ? unreadMailPhrase(mail.unread) : undefined}
          >
            {latestMail.length === 0 ? (
              <p className="text-muted-foreground">Aucun pli reçu pour le moment. Nous vous prévenons à chaque arrivée.</p>
            ) : (
              <ul className="divide-y divide-border">
                {latestMail.map((pli) => (
                  <li key={pli.id} className="flex items-baseline justify-between gap-3 py-2.5">
                    <span className="min-w-0">
                      <span className={`block truncate ${pli.classification.readAt ? 'text-foreground' : 'font-semibold text-primary'}`}>
                        {pli.sender ?? 'Expéditeur non indiqué'}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {mailKindLabels[pli.kind]}{pli.classification.readAt ? '' : ' · non lu'}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm text-muted-foreground tabular">{formatDateTime(pli.receivedAt, timeZone)}</span>
                  </li>
                ))}
              </ul>
            )}
            <Actions>
              <Link href="/compte/courrier" className={primaire}>Ouvrir ma boîte aux lettres</Link>
            </Actions>
          </Carte>
        )}

        {activeContracts.length > 0 && (
          <Carte titre={activeContracts.length > 1 ? 'Contrats en cours' : 'Contrat en cours'} Icon={FileTextIcon}>
            <ul className="divide-y divide-border">
              {activeContracts.map((contrat) => (
                <li key={contrat.id} className="py-2.5 first:pt-0">
                  <p className="font-medium text-foreground">{contractTypeLabels[contrat.contractType]}</p>
                  <p className="text-sm text-muted-foreground">
                    Depuis le {formatCalendarDate(contrat.startsOn)}{contrat.endsOn ? `, jusqu’au ${formatCalendarDate(contrat.endsOn)}` : ''} · réf. {contrat.reference}
                  </p>
                </li>
              ))}
            </ul>
            <Actions>
              <Link href="/compte/contrats" className={lien}>Voir mes contrats <ArrowRightIcon size={20} /></Link>
            </Actions>
          </Carte>
        )}

        {space.offerCount > 0 && (
          <Carte titre="Besoin d’une formule au mois ?" Icon={CheckIcon}>
            <p className="text-muted-foreground">Bureau, domiciliation, services : nos formules à prix fixe, sans engagement avant la signature du contrat.</p>
            <Actions>
              <Link href="/compte/offres" className={lien}>Voir les formules <ArrowRightIcon size={20} /></Link>
            </Actions>
          </Carte>
        )}
      </div>
    </div>
  )
}

function Carte({
  titre,
  Icon,
  pastille,
  children,
}: {
  titre: string
  Icon: typeof MailIcon
  /** Un nombre dit en toutes lettres à côté du titre : « 3 nouveaux courriers » (ADR 077). */
  pastille?: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col rounded-xl border border-border bg-background p-6">
      <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-primary">
        <Icon size={20} />
        {titre}
        {pastille && (
          <span className="rounded-full bg-primary px-2.5 py-0.5 text-sm font-medium text-primary-foreground tabular">
            {pastille}
          </span>
        )}
      </h2>
      <div className="mt-4 flex flex-1 flex-col">{children}</div>
    </section>
  )
}

/** Les actions d'une carte, toujours au même endroit : en bas. */
function Actions({ children }: { children: React.ReactNode }) {
  return <div className="mt-auto flex flex-wrap items-center gap-x-5 gap-y-2 pt-5">{children}</div>
}
