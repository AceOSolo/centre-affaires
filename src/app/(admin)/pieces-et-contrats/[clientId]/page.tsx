import Link from 'next/link'
import { notFound } from 'next/navigation'

import { LienRetour } from '../../../../components/ui/lien-retour.tsx'
import { can } from '../../../../lib/auth/permissions.ts'
import { requirePermission } from '../../../../lib/auth/staff.ts'
import { formatDateTime } from '../../../../lib/dates.ts'
import { currentTimeZone } from '../../../../lib/tenant.ts'
import { ClientDocumentsSection } from '../../../../modules/clients/pieces-section.tsx'
import { formatBytes } from '../../../../modules/clients/pieces-regles.ts'
import {
  RemitAgreementForm,
  ValidateAgreementForm,
  WithdrawAgreementForm,
} from '../../../../modules/contrats/domiciliation-equipe.tsx'
import { currentContractModel, loadDomiciliationDossier } from '../../../../modules/contrats/domiciliation-queries.ts'
import {
  agreementStaffLabels,
  remitRefusal,
  validateRefusal,
} from '../../../../modules/contrats/domiciliation-regles.ts'

export const metadata = { title: 'Dossier de domiciliation' }

/**
 * Un dossier de domiciliation (ADR 091) : les pièces justificatives, à
 * valider ou refuser une à une avec un motif, puis le contrat — remis au
 * client, signé par lui en ligne, validé ici. La validation ouvre l'espace
 * courrier du client.
 */
export default async function DossierPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { member } = await requirePermission('pieces.valider')
  const { clientId } = await params
  const [dossier, model, timeZone] = await Promise.all([
    loadDomiciliationDossier(clientId),
    currentContractModel(),
    currentTimeZone(),
  ])
  if (!dossier) notFound()

  const agreement = dossier.agreement
  const open = dossier.agreementState === 'remitted' || dossier.agreementState === 'signed'
  const remitBlocked = remitRefusal({
    proposalAccepted: dossier.proposal?.facts === 'accepted',
    openAgreement: open,
    // Le PDF peut être joint au formulaire : seul le reste bloque l'écran.
    hasPdf: true,
  })
  const validateBlocked =
    agreement && dossier.agreementState === 'signed' ? validateRefusal({ status: 'signed', pieces: dossier.pieces }) : null

  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <div>
        <LienRetour href="/pieces-et-contrats" label="Pièces et contrats" />
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Domiciliation — {dossier.clientName}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Devis :{' '}
          {dossier.proposal ? (
            <Link href={`/devis/${dossier.proposal.id}`} className="font-medium text-primary underline-offset-2 hover:underline">
              {dossier.proposal.number}
            </Link>
          ) : (
            'aucun'
          )}
          {dossier.proposal?.facts === 'accepted' ? ', accepté par le client' : dossier.proposal ? ', pas encore accepté' : ''}
          {' · '}
          <Link href={`/clients/${dossier.clientId}`} className="font-medium text-primary underline-offset-2 hover:underline">
            Fiche du client
          </Link>
        </p>
      </div>

      <ClientDocumentsSection clientId={dossier.clientId} timeZone={timeZone} canReview canConfigure={can(member.role, 'centre.configurer')} />

      <section id="contrat" aria-labelledby="contrat-titre" className="flex scroll-mt-24 flex-col gap-3">
        <h2 id="contrat-titre" className="text-sm font-semibold tracking-tight">
          Contrat de domiciliation
          {dossier.agreementState && (
            <span className="font-normal text-muted-foreground"> ({agreementStaffLabels[dossier.agreementState]})</span>
          )}
        </h2>

        {agreement && agreement.status !== 'withdrawn' ? (
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-white p-4">
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">Document</dt>
              <dd>
                <a
                  href={`/pieces-et-contrats/${dossier.clientId}/contrat/${agreement.id}`}
                  target="_blank"
                  rel="noopener"
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  {agreement.fileName}
                  <span className="sr-only"> (nouvel onglet)</span>
                </a>{' '}
                <span className="text-muted-foreground">· {formatBytes(agreement.byteSize)}</span>
              </dd>
              <dt className="text-muted-foreground">Remis le</dt>
              <dd className="tabular">{formatDateTime(agreement.remittedAt, timeZone)}</dd>
              {agreement.signedAt && (
                <>
                  <dt className="text-muted-foreground">Signé le</dt>
                  <dd className="tabular">
                    {formatDateTime(agreement.signedAt, timeZone)} par {agreement.signerName}
                    {agreement.signerIp && <span className="text-muted-foreground"> · adresse IP {agreement.signerIp}</span>}
                  </dd>
                </>
              )}
              {agreement.validatedAt && (
                <>
                  <dt className="text-muted-foreground">Validé le</dt>
                  <dd className="tabular">{formatDateTime(agreement.validatedAt, timeZone)} : domiciliation ouverte</dd>
                </>
              )}
              <dt className="text-muted-foreground">Empreinte</dt>
              <dd className="break-all text-xs text-muted-foreground">SHA-256 {agreement.sha256}</dd>
            </dl>

            {agreement.status === 'remitted' && (
              <p className="text-sm">Le client a reçu le contrat : il le lit et le signe depuis son espace.</p>
            )}
            {agreement.status === 'signed' && (
              <ValidateAgreementForm agreementId={agreement.id} disabledReason={validateBlocked} />
            )}
            {open && <WithdrawAgreementForm agreementId={agreement.id} />}
          </div>
        ) : remitBlocked ? (
          <p className="rounded-lg border border-dashed border-border bg-white px-4 py-4 text-sm text-muted-foreground">
            {remitBlocked}
          </p>
        ) : (
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-white p-4">
            {agreement?.status === 'withdrawn' && (
              <p className="text-sm text-muted-foreground">
                Le contrat précédent a été retiré{agreement.withdrawalReason ? ` : ${agreement.withdrawalReason}` : ''}.
              </p>
            )}
            <p className="text-sm">
              Le devis est accepté : remettez le contrat au client. Il le lira et le signera depuis son espace, puis vous
              le validerez ici.
              {model && (
                <>
                  {' '}Modèle du centre :{' '}
                  <a
                    href={`/reglages/contrat-domiciliation/modele/${model.id}`}
                    target="_blank"
                    rel="noopener"
                    className="font-medium text-primary underline-offset-2 hover:underline"
                  >
                    {model.fileName}
                  </a>
                  .
                </>
              )}
            </p>
            <RemitAgreementForm clientId={dossier.clientId} hasModel={Boolean(model)} />
          </div>
        )}
      </section>
    </div>
  )
}
