import Link from 'next/link'

import { CheckIcon, ClockIcon, FileTextIcon, TriangleAlertIcon } from '../../../../components/ui/icons.tsx'
import { RequiredNote } from '../../../../components/ui/obligatoire.tsx'
import { formatDateTime } from '../../../../lib/dates.ts'
import { currentTimeZone } from '../../../../lib/tenant.ts'
import { DepositForm } from '../../../../modules/clients/pieces-depot.tsx'
import { loadClientDocumentSpace } from '../../../../modules/clients/pieces-queries.ts'
import {
  clientStateLabels,
  formatBytes,
  missingCount,
  situationLabels,
  type ChecklistState,
} from '../../../../modules/clients/pieces-regles.ts'
import { requireClientAccount } from '../../../../modules/clients/session.ts'
import { loadClientDossiers, type ClientDossier } from '../../../../modules/contrats/domiciliation-queries.ts'
import {
  agreementClientLabels,
  dossierSteps,
  stepStateLabels,
  type StepState,
} from '../../../../modules/contrats/domiciliation-regles.ts'
import { SignatureForm } from '../../../../modules/contrats/domiciliation-signature.tsx'

export const metadata = { title: 'Pièces justificatives & contrat' }

/** L'étape se lit à l'icône et au libellé ; la teinte ne fait que l'appuyer. */
const stepStyles: Record<StepState, string> = {
  done: 'bg-primary text-primary-foreground',
  current: 'border border-primary text-primary',
  waiting: 'border border-accent bg-accent/10 text-primary',
  upcoming: 'border border-border text-muted-foreground',
}
const stepIcons = {
  done: CheckIcon,
  current: FileTextIcon,
  waiting: ClockIcon,
  upcoming: ClockIcon,
} satisfies Record<StepState, unknown>

/** Les quatre étapes de la domiciliation, dans l'ordre : devis, pièces, contrat, ouverture. */
function Steps({ dossier }: { dossier: ClientDossier }) {
  const steps = dossierSteps({
    proposal: dossier.proposal?.facts ?? 'none',
    pieces: dossier.pieces,
    agreement: dossier.agreementState,
  })
  return (
    <ol className="grid gap-2 sm:grid-cols-2">
      {steps.map((step, index) => {
        const Icon = stepIcons[step.state]
        return (
          <li key={step.key} className="flex items-start gap-3 rounded-lg border border-border bg-white p-3">
            <span
              aria-hidden="true"
              className={`inline-flex size-8 shrink-0 items-center justify-center rounded-full ${stepStyles[step.state]}`}
            >
              <Icon size={16} />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold">
                {index + 1}. {step.title}
                <span className="font-normal text-muted-foreground"> — {stepStateLabels[step.state]}</span>
              </span>
              <span className="block text-sm text-muted-foreground">
                {step.key === 'devis' && step.state === 'current' ? (
                  <Link href="/compte/devis" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-2">
                    {step.detail}
                  </Link>
                ) : (
                  step.detail
                )}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** Le contrat de domiciliation : à lire et signer, signé, validé. */
function Contract({ dossier, timeZone }: { dossier: ClientDossier; timeZone: string }) {
  const agreement = dossier.agreement && dossier.agreement.status !== 'withdrawn' ? dossier.agreement : null
  const titleId = `contrat-titre-${dossier.clientId}`
  const badge = agreement
    ? agreement.status === 'validated'
      ? { style: stepStyles.done, Icon: CheckIcon }
      : agreement.status === 'remitted'
        ? { style: stepStyles.current, Icon: FileTextIcon }
        : { style: stepStyles.waiting, Icon: ClockIcon }
    : null
  return (
    <section
      id={`contrat-${dossier.clientId}`}
      aria-labelledby={titleId}
      className="flex scroll-mt-24 flex-col gap-3 rounded-lg border border-border bg-white p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={titleId} className="text-lg font-semibold tracking-tight">
          Contrat de domiciliation
        </h2>
        {agreement && badge && (
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${badge.style}`}>
            <badge.Icon size={16} />
            {agreementClientLabels[agreement.status]}
          </span>
        )}
      </div>

      {!agreement ? (
        <p className="text-sm text-muted-foreground">
          {dossier.proposal?.facts === 'accepted'
            ? 'Le centre prépare votre contrat. Il paraîtra ici : vous le lirez et le signerez en ligne.'
            : 'Le contrat vous est remis ici une fois votre devis accepté.'}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground tabular">
            Remis le {formatDateTime(agreement.remittedAt, timeZone)}
            {' · '}
            {formatBytes(agreement.byteSize)}
            {' · '}
            <a
              href={`/compte/pieces/contrat/${agreement.id}`}
              target="_blank"
              rel="noopener"
              className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-2 hover:underline sm:min-h-0"
            >
              Lire le contrat (PDF)
              <span className="sr-only"> (nouvel onglet)</span>
            </a>
          </p>
          {agreement.status === 'remitted' ? (
            <>
              <p className="max-w-prose text-sm">
                Ouvrez le contrat et lisez-le en entier. Pour le signer, cochez la case et écrivez votre prénom et votre
                nom : c’est votre signature électronique.
              </p>
              <SignatureForm clientId={dossier.clientId} agreementId={agreement.id} />
            </>
          ) : (
            <p className="text-sm">
              Signé le {agreement.signedAt ? formatDateTime(agreement.signedAt, timeZone) : '—'} par {agreement.signerName}.
              {agreement.status === 'validated' && agreement.validatedAt
                ? ` Validé par le centre le ${formatDateTime(agreement.validatedAt, timeZone)} : votre domiciliation est ouverte.`
                : ' Le centre le valide ; vous serez prévenu de l’ouverture de votre domiciliation.'}
            </p>
          )}
          {agreement.status === 'validated' && (
            <Link
              href="/compte/courrier"
              className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-2 sm:min-h-0"
            >
              Voir mon courrier
            </Link>
          )}
        </>
      )}
    </section>
  )
}

/** L'état se lit à l'icône et au libellé ; la teinte ne fait que l'appuyer. */
const stateStyles: Record<ChecklistState, string> = {
  missing: 'border border-primary text-primary',
  received: 'border border-accent bg-accent/10 text-primary',
  accepted: 'bg-primary text-primary-foreground',
  refused: 'border border-destructive/40 bg-destructive/5 text-destructive',
}
const stateIcons = {
  missing: FileTextIcon,
  received: ClockIcon,
  accepted: CheckIcon,
  refused: TriangleAlertIcon,
} satisfies Record<ChecklistState, unknown>

/**
 * Pièces justificatives de la domiciliation (ADR 075) : ce que le centre doit
 * vérifier avant de domicilier la société — pièce d'identité du dirigeant,
 * Kbis ou projet de statuts, justificatif de domicile, selon la liste du
 * centre et la situation de la société. Le client dépose chaque pièce, voit
 * où elle en est, et en redépose une refusée.
 *
 * Mobile d'abord : une carte par pièce, le dépôt en pleine largeur, 44 px.
 */
export default async function ClientDocumentsPage() {
  const { accounts } = await requireClientAccount()
  const [spaces, timeZone] = await Promise.all([loadClientDocumentSpace(accounts), currentTimeZone()])
  const dossiers = await loadClientDossiers(
    accounts,
    spaces.map((space) => space.clientId),
  )
  const several = spaces.length > 1

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-primary sm:text-3xl">Pièces justificatives & contrat</h1>
        <p className="mt-2 max-w-prose text-muted-foreground">
          Pour domicilier votre société, le centre vérifie vos pièces justificatives, puis vous remet le contrat à
          signer en ligne. Déposez chaque pièce en PDF ou en photo : l’équipe la vérifie et vous prévient si elle
          doit être remplacée. Vos documents sont chiffrés et chaque consultation est enregistrée.
        </p>
        {spaces.some((space) => space.items.some((item) => item.canDeposit)) && (
          <RequiredNote className="mt-2" />
        )}
      </div>

      {spaces.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
          <FileTextIcon size={24} className="mx-auto text-muted-foreground" />
          <p className="mx-auto mt-3 max-w-prose text-muted-foreground">
            Aucune pièce à déposer pour l’instant. Les pièces sont demandées pour une domiciliation : faites votre
            demande depuis la{' '}
            <Link href="/" className="font-medium text-primary underline underline-offset-2">
              page d’accueil du site
            </Link>
            , elles apparaîtront ici.
          </p>
        </div>
      ) : (
        spaces.map((space) => {
          const missing = missingCount(space.items)
          const dossier = dossiers.find((candidate) => candidate.clientId === space.clientId)
          return (
            <section
              key={space.clientId}
              aria-labelledby={`pieces-${space.clientId}`}
              className="flex max-w-3xl flex-col gap-4"
            >
              {several && <p className="text-xl font-semibold tracking-tight text-primary">{space.clientName}</p>}
              {dossier && (
                <section aria-label={`Étapes de la domiciliation${several ? ` — ${space.clientName}` : ''}`}>
                  <Steps dossier={dossier} />
                </section>
              )}
              <div>
                <h2 id={`pieces-${space.clientId}`} className="text-lg font-semibold tracking-tight">
                  Pièces justificatives
                </h2>
                <p className="text-sm text-muted-foreground">
                  {space.situation ? situationLabels[space.situation] : situationLabels.registered}
                  {' · '}
                  {missing === 0
                    ? 'toutes les pièces sont déposées.'
                    : `${missing} pièce${missing > 1 ? 's' : ''} à déposer.`}
                </p>
              </div>

              {space.items.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border bg-white px-4 py-6 text-sm text-muted-foreground">
                  Le centre ne demande aucune pièce pour l’instant. Il vous contactera si besoin.
                </p>
              ) : (
                <ul className="flex flex-col gap-4">
                  {space.items.map((item) => {
                    const StateIcon = stateIcons[item.state]
                    const titleId = `piece-${space.clientId}-${item.kind.code}`
                    return (
                      <li key={item.kind.code} className="rounded-lg border border-border bg-white p-4 sm:p-5">
                        <article aria-labelledby={titleId} className="flex flex-col gap-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <h3 id={titleId} className="text-base font-semibold">
                                {item.kind.label}
                              </h3>
                              {item.kind.help && <p className="text-sm text-muted-foreground">{item.kind.help}</p>}
                            </div>
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${stateStyles[item.state]}`}
                            >
                              <StateIcon size={16} />
                              {clientStateLabels[item.state]}
                            </span>
                          </div>

                          {item.latest && (
                            <p className="text-sm text-muted-foreground tabular">
                              Déposée le {formatDateTime(item.latest.createdAt, timeZone)}
                              {' · '}
                              {formatBytes(item.latest.byteSize)}
                              {!item.latest.purged && (
                                <>
                                  {' · '}
                                  <a
                                    href={`/compte/pieces/${item.latest.id}`}
                                    target="_blank"
                                    rel="noopener"
                                    className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-2 hover:underline sm:min-h-0"
                                  >
                                    Voir le fichier
                                    <span className="sr-only"> : {item.kind.label} (nouvel onglet)</span>
                                  </a>
                                </>
                              )}
                            </p>
                          )}
                          {item.state === 'refused' && item.latest?.refusalReason && (
                            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-foreground">
                              <span className="font-medium">Motif du refus : </span>
                              <span className="whitespace-pre-line">{item.latest.refusalReason}</span>
                            </p>
                          )}

                          <DepositForm
                            clientId={space.clientId}
                            kindCode={item.kind.code}
                            kindLabel={item.kind.label}
                            replacing={item.state === 'refused'}
                            open={item.canDeposit}
                          />
                        </article>
                      </li>
                    )
                  })}
                </ul>
              )}

              {space.others.length > 0 && (
                <details className="rounded-lg border border-border bg-white px-4 py-3 text-sm">
                  <summary className="min-h-11 cursor-pointer content-center font-medium">
                    Autres pièces déposées ({space.others.length})
                  </summary>
                  <ul className="mt-2 flex flex-col gap-2">
                    {space.others.map((document) => (
                      <li key={document.id} className="text-muted-foreground tabular">
                        {document.kindLabel} — {clientStateLabels[document.status]}, déposée le{' '}
                        {formatDateTime(document.createdAt, timeZone)}
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {dossier && <Contract dossier={dossier} timeZone={timeZone} />}
            </section>
          )
        })
      )}
    </div>
  )
}
