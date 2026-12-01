import Link from 'next/link'
import { notFound } from 'next/navigation'

import { FlashNotice } from '../../../../../components/ui/flash-notice.tsx'
import { MailOpenIcon } from '../../../../../components/ui/icons.tsx'
import { formatDateTime } from '../../../../../lib/dates.ts'
import { withReturn } from '../../../../../lib/redirection.ts'
import { currentTenant } from '../../../../../lib/tenant.ts'
import { requireClientAccount } from '../../../../../modules/clients/session.ts'
import { ClientRequestCard } from '../../../../../modules/courrier/demande-carte.tsx'
import { ForwardRequestForm, ScanRequestForm } from '../../../../../modules/courrier/demandes-compte-forms.tsx'
import {
  announceMailActs,
  announcePagePricing,
  findMailForAccounts,
  previousForwardAddresses,
} from '../../../../../modules/courrier/demandes-queries.ts'
import {
  announcementText,
  clientRequestOptions,
  openingAnnouncementText,
  countryName,
  forwardAddressLines,
  forwardCountries,
  sameForwardAddress,
} from '../../../../../modules/courrier/demandes-regles.ts'
import { EnvelopeThumbnail } from '../../../../../modules/courrier/enveloppe.tsx'
import { mailKindIcons, SendIcon } from '../../../../../modules/courrier/icones.tsx'
import { mailKindLabels, mailStatusClientLabels, mailStatusStyles } from '../../../../../modules/courrier/labels.ts'
import { MailboxRequest } from '../../../../../modules/courrier/mailbox-request.tsx'
import { markUnreadAction } from '../../../../../modules/courrier/classement-actions.ts'
import { MailIgnoreButton } from '../../../../../modules/courrier/classement-carte.tsx'
import { ClassificationForm } from '../../../../../modules/courrier/classement-forms.tsx'
import { mailFolderCounts, markMailRead } from '../../../../../modules/courrier/classement.ts'
import { listForwardAddresses } from '../../../../../modules/courrier/carnet-adresses.ts'
import { addressTitle } from '../../../../../modules/courrier/carnet-adresses-regles.ts'
import { loadCategoryLists } from '../../../../../modules/courrier/categories-reglages.ts'
import { categoryLabel, classifiableCategories } from '../../../../../modules/courrier/categories-reglages-regles.ts'
import { ArchiveIcon } from '../../../../../modules/courrier/icones-client.tsx'
import { loadForwardModesForClient } from '../../../../../modules/courrier/reexpedition.ts'
import { forwardModeOptionText, offeredForwardModes } from '../../../../../modules/courrier/reexpedition-regles.ts'
import { returnLink } from '../../retour.ts'

export const metadata = { title: 'Courrier' }

/** Confirmations, après une demande déposée ou annulée (`?fait=`). */
const notices: Record<string, string> = {
  numerisation: 'Demande de numérisation envoyée. Le centre vous préviendra par courriel quand elle sera faite.',
  reexpedition:
    'Demande de réexpédition envoyée, à l’adresse indiquée. Le centre vous préviendra par courriel à l’envoi.',
  'reexpedition-carnet':
    'Demande de réexpédition envoyée, à l’adresse indiquée, enregistrée dans « Mes adresses ». Le centre vous préviendra par courriel à l’envoi.',
  annulation: 'Demande annulée. Elle reste dans votre historique, à votre nom.',
}

/** « 1 page », « 12 pages ». */
const pagesLabel = (count: number) => `${count} page${count > 1 ? 's' : ''}`

const summaryClass =
  'flex min-h-11 cursor-pointer items-center rounded-md px-1 text-base font-semibold text-primary'

/**
 * Un pli et tout ce qui s'y rattache (R21, R24) : la photo de l'enveloppe, le
 * type de pli, chaque numérisation encore conservée, les demandes possibles —
 * ouverture, nouvelle numérisation, réexpédition, avec leur prix annoncé — et
 * le suivi daté de chaque demande, annulations comprises.
 */
export default async function PliPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  /**
   * `demande=envoi`, `demande=numerisation` : venu du menu « Demander au centre »
   * de la boîte aux lettres, qui ouvre ici le formulaire de la demande.
   * `retour` : la liste d'où vient la fiche, filtres et page compris.
   */
  searchParams: Promise<{ fait?: string; classe?: string; demande?: string; retour?: string }>
}) {
  const { accounts } = await requireClientAccount()
  const [{ id }, { fait, classe, demande, retour }] = await Promise.all([params, searchParams])
  const back = returnLink(retour, { href: '/compte/courrier', label: 'Ma boîte aux lettres' })
  // Cette fiche, retour compris : « Gérer mes catégories » y ramène.
  const here = withReturn(`/compte/courrier/${id}`, retour)
  // Ouvrir la fiche, c'est lire le pli (ADR 044) : « lu » pour cette personne.
  await markMailRead(accounts, id)
  const [tenant, mail, folders, lists] = await Promise.all([
    currentTenant(),
    findMailForAccounts(id, accounts),
    mailFolderCounts(accounts),
    loadCategoryLists(accounts),
  ])
  if (!mail) notFound()
  const timeZone = tenant.timezone

  const options = clientRequestOptions({ ...mail, forwarded: mail.forwardedAt !== null })
  const own = accounts.filter((account) => account.clientId === mail.clientId)
  const [announcements, previous, pagePricing, book, forwardModes] = await Promise.all([
    announceMailActs(own, timeZone),
    options.forward ? previousForwardAddresses(accounts, mail.clientId) : Promise.resolve([]),
    options.open_and_scan ? announcePagePricing(own, timeZone) : Promise.resolve(new Map()),
    options.forward ? listForwardAddresses(accounts, mail.clientId) : Promise.resolve([]),
    options.forward ? loadForwardModesForClient(own) : Promise.resolve([]),
  ])
  const prices = announcements.get(mail.clientId)
  const announce = (kind: 'scan' | 'forward') =>
    prices ? announcementText(prices[kind]) : announcementText({ source: 'unpriced' })
  const openingAnnouncement = openingAnnouncementText(
    prices?.open_and_scan,
    pagePricing.get(mail.clientId) ?? null,
  )
  const contents = mail.scans.filter((scan) => scan.side === 'content')
  const KindIcon = mailKindIcons[mail.kind]
  const pendingOpening = mail.pendingRequests.find((request) => request.kind === 'open_and_scan')
  // La liste de catégories de la personne pour l'entreprise du pli (ADR 078).
  const list = lists.get(mail.clientId) ?? []
  const currentCategory = mail.classification.customCategoryId ?? mail.classification.category
  const classifiable = classifiableCategories(list, currentCategory)
  const ignored = mail.classification.ignoredAt !== null
  // Une catégorie posée : le bloc se réduit à elle et à « Changer » (ADR 092).
  const classified = currentCategory !== null && categoryLabel(mail.classification, list) !== null
  const pliLabel = `pli de ${mail.sender ?? 'expéditeur non précisé'} reçu le ${formatDateTime(mail.receivedAt, timeZone)}`

  const editor = (
    <>
      <p className="text-sm text-muted-foreground">
        Rangez ce courrier comme dans un espace bancaire. Votre classement vous est propre : le centre
        et vos collègues ne le voient pas.
      </p>
      <ClassificationForm
        mailItemId={mail.id}
        classification={mail.classification}
        knownTags={folders.tags.map((entry) => entry.tag)}
        // Seules les catégories de l'accès à l'entreprise du pli le rangent (ADR 060),
        // sous le nom et dans l'ordre que la personne leur donne (ADR 078).
        proposedCategories={classifiable
          .filter((entry) => entry.kind === 'proposee')
          .map((entry) => ({ id: entry.key, name: entry.name }))}
        customCategories={classifiable
          .filter((entry) => entry.kind === 'perso')
          .map((entry) => ({ id: entry.key, name: entry.name }))}
      />
      <Link
        href={withReturn('/compte/courrier/categories', here)}
        className="inline-flex min-h-11 items-center self-start text-sm font-medium text-primary underline-offset-2 hover:underline"
      >
        Gérer mes catégories : créer, renommer, masquer, ordonner
      </Link>
    </>
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <Link
          href={back.href}
          className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline-offset-2 hover:underline"
        >
          ← {back.label}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
          {mail.forwardedAt ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-primary px-2.5 py-1 font-medium text-primary-foreground">
              <SendIcon size={16} />
              Réexpédié
            </span>
          ) : (
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium ${mailStatusStyles[mail.status]}`}>
              {mailStatusClientLabels[mail.status]}
            </span>
          )}
          {/* Une réexpédition en cours se lit en tête, pas seulement dans le suivi. */}
          {!mail.forwardedAt && mail.pendingRequests.some((request) => request.kind === 'forward') && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-accent/15 px-2.5 py-1 font-medium text-primary">
              <SendIcon size={16} />
              Réexpédition demandée
            </span>
          )}
          <span className="inline-flex items-center gap-1 font-medium">
            <KindIcon size={16} className="text-primary" />
            {mailKindLabels[mail.kind]}
          </span>
          {accounts.length > 1 && <span className="text-muted-foreground">· {mail.clientName}</span>}
        </div>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-primary">
          {mail.sender ?? 'Expéditeur non précisé'}
        </h1>
        <p className="text-sm text-muted-foreground tabular">Reçu le {formatDateTime(mail.receivedAt, timeZone)}</p>
      </div>

      {fait && notices[fait] && <FlashNotice key={fait}>{notices[fait]}</FlashNotice>}
      {classe === 'enregistre' && <FlashNotice key="classe">Votre classement est enregistré.</FlashNotice>}
      {classe === 'ne-plus-ignorer' && (
        <FlashNotice key="ne-plus-ignorer">Ce courrier revient dans votre liste.</FlashNotice>
      )}
      {ignored && (
        <p className="flex items-start gap-2 rounded-md border border-border bg-muted px-4 py-3 text-sm">
          <ArchiveIcon size={20} className="shrink-0 text-primary" />
          Vous avez ignoré ce courrier : il n’est plus dans votre liste, seulement dans « Ignorés ».
        </p>
      )}

      <EnvelopeThumbnail {...mail} timeZone={timeZone} size="large" />

      {mail.note && <p className="whitespace-pre-line rounded-md bg-muted px-3 py-2 text-sm">{mail.note}</p>}

      {mail.forwardedAt && (
        <p className="rounded-md border border-border bg-white px-4 py-3 text-sm">
          Ce courrier a été réexpédié le {formatDateTime(mail.forwardedAt, timeZone)} : il n’est plus au
          centre, aucune autre demande n’est possible.
        </p>
      )}

      <section aria-labelledby="numerisations" className="flex flex-col gap-3">
        <h2 id="numerisations" className="text-lg font-semibold">
          Numérisations
        </h2>
        {contents.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {mail.openedAt
              ? 'Les numérisations de ce pli ont été effacées au terme de leur durée de conservation. Demandez-en une nouvelle si besoin.'
              : 'Ce pli n’est pas encore ouvert. Demandez son ouverture pour en recevoir ici la numérisation.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {contents.map((scan, index) => (
              <li key={scan.id}>
                <a
                  href={`/compte/scans/${scan.id}`}
                  className="press inline-flex min-h-11 w-full items-center gap-2 rounded-md border border-border bg-white px-4 py-2.5 text-sm font-medium text-primary hover:bg-muted sm:w-auto"
                >
                  <MailOpenIcon size={20} />
                  {index === 0 ? 'Contenu' : `Numérisation n° ${index + 1}`} — déposé le {formatDateTime(scan.createdAt, timeZone)}
                  {scan.pageCount !== null && ` · ${pagesLabel(scan.pageCount)}`}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/*
        Déjà classé : une ligne discrète, « Changer » ouvre le formulaire à la
        demande, sans bloc encadré ni grand titre (recette du 01/12, après
        ADR 092). Le bloc complet reste pour un courrier non classé.
      */}
      <section
        aria-labelledby="classement"
        className={
          classified ? 'flex flex-col gap-3' : 'flex flex-col gap-3 rounded-lg border border-border bg-white p-4 sm:p-5'
        }
      >
        {classified && (
          <h2 id="classement" className="sr-only">
            Mon classement
          </h2>
        )}
        {classified ? (
          <details open={classe === 'changer'} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 rounded-md text-sm text-muted-foreground group-open:mb-3 [&::-webkit-details-marker]:hidden">
              <span>
                Classé dans « <span className="font-medium text-foreground">{categoryLabel(mail.classification, list)}</span> »
                {' · '}
                {mail.classification.handledAt ? 'Traité' : 'À traiter'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-primary underline-offset-2 hover:underline">
                Changer
                <span className="sr-only"> le classement de ce courrier</span>
              </span>
            </summary>
            <div className="flex flex-col gap-3">{editor}</div>
          </details>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="classement" className="text-lg font-semibold">
                Mon classement
              </h2>
              <p className="text-sm text-muted-foreground">
                Non classé · {mail.classification.handledAt ? 'Traité' : 'À traiter'}
              </p>
            </div>
            {editor}
          </>
        )}
        {/* Deux gestes au même rang : marquer non lu, ignorer (ADR 078). */}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <form action={markUnreadAction}>
            <input type="hidden" name="id" value={mail.id} />
            <button
              type="submit"
              className="press inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-border bg-white px-4 text-sm font-medium text-primary transition-colors hover:bg-muted sm:w-auto"
            >
              Marquer comme non lu
            </button>
          </form>
          <MailIgnoreButton mailItemId={mail.id} ignored={ignored} pliLabel={pliLabel} from="fiche" />
        </div>
      </section>

      {(options.open_and_scan || options.scan || options.forward || pendingOpening?.status === 'requested') && (
        <section aria-labelledby="demander" className="flex flex-col gap-3">
          <h2 id="demander" className="text-lg font-semibold">
            Demander
          </h2>
          {/* Trois volets au même rang : aucune demande n'est mise en avant (ADR 092). */}
          {(options.open_and_scan || pendingOpening?.status === 'requested') && (
            <details
              id="ouverture"
              open={demande === 'ouverture'}
              className="scroll-mt-36 rounded-lg border border-border bg-white px-3 py-2 lg:scroll-mt-24"
            >
              <summary className={summaryClass}>
                {options.open_and_scan ? 'Ouverture et numérisation' : 'Ouverture et numérisation — demandée'}
              </summary>
              <div className="pb-2 pt-3">
                <MailboxRequest
                  mailItemId={mail.id}
                  mode={options.open_and_scan ? 'request' : 'cancel'}
                  announcement={openingAnnouncement}
                  emphasis="primary"
                />
              </div>
            </details>
          )}
          {options.scan && (
            <details
              id="numerisation"
              open={demande === 'numerisation'}
              className="scroll-mt-36 rounded-lg border border-border bg-white px-3 py-2 lg:scroll-mt-24"
            >
              <summary className={summaryClass}>Nouvelle numérisation</summary>
              <div className="pb-2 pt-3">
                <p className="mb-3 text-sm text-muted-foreground">
                  Pour des pages qui manquent, ou une numérisation effacée au terme de sa conservation.
                </p>
                <ScanRequestForm mailItemId={mail.id} announcement={announce('scan')} />
              </div>
            </details>
          )}
          {options.forward && (
            <details
              id="reexpedition"
              open={demande === 'envoi'}
              className="scroll-mt-36 rounded-lg border border-border bg-white px-3 py-2 lg:scroll-mt-24"
            >
              <summary className={summaryClass}>Réexpédition</summary>
              <div className="pb-2 pt-3">
                <p className="mb-3 text-sm text-muted-foreground">
                  Le pli vous est envoyé à l’adresse indiquée, qui est figée dans la demande. Une fois
                  réexpédié, il quitte le centre.
                </p>
                <ForwardRequestForm
                  mailItemId={mail.id}
                  clientId={mail.clientId}
                  // Le carnet d'adresses d'abord, celle par défaut en tête (ADR 078) ;
                  // puis les adresses déjà utilisées qui n'y sont pas.
                  book={book.map((entry) => ({
                    requestId: `carnet:${entry.id}`,
                    label: entry.isDefault ? `${addressTitle(entry)} — par défaut` : addressTitle(entry),
                    lines: forwardAddressLines(entry.address),
                  }))}
                  previous={previous
                    .filter((option) => !book.some((entry) => sameForwardAddress(entry.address, option.address)))
                    .map((option) => ({
                      requestId: option.requestId,
                      label: `Utilisée le ${formatDateTime(option.requestedAt, timeZone)}`,
                      lines: forwardAddressLines(option.address),
                    }))}
                  countries={forwardCountries.map((code) => ({ code, name: countryName(code) }))}
                  modes={offeredForwardModes(forwardModes).map((setting) => ({
                    mode: setting.mode,
                    ...forwardModeOptionText(setting),
                  }))}
                  announcement={`${announce('forward')} Les frais d’affranchissement réels s’y ajoutent ; le prix du mode d’envoi est indicatif.`}
                />
              </div>
            </details>
          )}
        </section>
      )}

      <section aria-labelledby="suivi" className="flex flex-col gap-3">
        <h2 id="suivi" className="text-lg font-semibold">
          Suivi des demandes
        </h2>
        {mail.requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucune demande sur ce pli. Chaque demande, même annulée, restera visible ici.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {[...mail.requests].reverse().map((request) => (
              <li key={request.id}>
                <ClientRequestCard request={request} timeZone={timeZone} from="pli" showMail={false} showClient={false} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
