import { notFound } from 'next/navigation'

import { CheckIcon } from '../../../../../components/ui/icons.tsx'
import { LienRetour } from '../../../../../components/ui/lien-retour.tsx'
import { FlashNotice } from '../../../../../components/ui/flash-notice.tsx'
import { formatCalendarDate, formatDateTime } from '../../../../../lib/dates.ts'
import { currentTenant } from '../../../../../lib/tenant.ts'
import { isUuid } from '../../../../../lib/uuid.ts'
import { requireClientAccount } from '../../../../../modules/clients/session.ts'
import { AcceptanceForm } from '../../../../../modules/facturation/acceptation-devis-form.tsx'
import { awaitingClient, proposalStage, proposalValidUntil, requestStageClientLabels } from '../../../../../modules/facturation/parcours-devis.ts'
import { findPortalProposal } from '../../../../../modules/facturation/parcours-devis-queries.ts'
import { lineAmountCents, proposalTotals } from '../../../../../modules/facturation/propositions.ts'
import { proposalSubject } from '../../../../../modules/facturation/propositions-portail.ts'
import { formatQuantity } from '../../../../../modules/facturation/services-labels.ts'
import { formatCents } from '../../../../../modules/facturation/tarifs.ts'

export const metadata = { title: 'Devis' }

const percent = (bp: number) => `${(bp / 100).toLocaleString('fr-FR')} %`

/**
 * Un devis remis par l'accueil (ADR 089) : ses lignes, ses totaux, sa
 * validité, et son acceptation en ligne tant qu'il est à accepter. Ce que le
 * client lit est ce que Dolibarr a enregistré : le devis ne paraît qu'une fois
 * repris par Dolibarr.
 */
export default async function DevisClientPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { user, accounts } = await requireClientAccount()
  const { id } = await params
  const { accepte } = await searchParams
  if (!isUuid(id)) notFound()
  const [tenant, proposal] = await Promise.all([currentTenant(), findPortalProposal(accounts, id)])
  if (!proposal) notFound()
  const timeZone = tenant.timezone
  const stage = proposalStage(proposal)
  const totals = proposalTotals(proposal.lines)
  const validUntil = proposalValidUntil(proposal.createdAt, timeZone)

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <LienRetour href="/compte/devis" label="Devis" />
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-primary sm:text-3xl">
          Devis <span className="tabular">{proposal.number}</span>
        </h1>
        <p className="mt-1 text-muted-foreground">{proposalSubject(proposal, timeZone)}</p>
        <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-sm font-medium text-primary">
          {stage === 'devis_accepte' && <CheckIcon size={20} />}
          {requestStageClientLabels[stage]}
        </p>
      </div>

      {accepte && stage === 'devis_accepte' && (
        <FlashNotice>Merci : votre accord est enregistré et votre demande est confirmée.</FlashNotice>
      )}

      <section aria-labelledby="lignes-titre" className="flex flex-col gap-3">
        <h2 id="lignes-titre" className="text-base font-semibold">
          Détail
        </h2>
        <div className="overflow-x-auto rounded-lg border border-border bg-white">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Lignes du devis {proposal.number}</caption>
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2">Désignation</th>
                <th scope="col" className="px-4 py-2">Quantité</th>
                <th scope="col" className="px-4 py-2 text-right">Prix unitaire HT</th>
                <th scope="col" className="px-4 py-2 text-right">TVA</th>
                <th scope="col" className="px-4 py-2 text-right">Montant HT</th>
              </tr>
            </thead>
            <tbody>
              {proposal.lines.map((line) => (
                <tr key={line.id} className="border-b border-border last:border-0 align-top">
                  <td className="px-4 py-3">
                    {line.label}
                    {line.description && <span className="block text-xs text-muted-foreground whitespace-pre-line">{line.description}</span>}
                    {(line.discountBp || line.discountAmountCents) && (
                      <span className="block text-xs text-muted-foreground">
                        Remise{' '}
                        {line.discountBp ? percent(line.discountBp) : formatCents(line.discountAmountCents ?? 0, proposal.currency)}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 tabular">{formatQuantity(line.quantity, line.unit)}</td>
                  <td className="px-4 py-3 text-right tabular">{formatCents(line.unitPriceCents, proposal.currency)}</td>
                  <td className="px-4 py-3 text-right tabular">{percent(line.vatRateBp)}</td>
                  <td className="px-4 py-3 text-right tabular">{formatCents(lineAmountCents(line), proposal.currency)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-border">
              <tr>
                <th scope="row" colSpan={4} className="px-4 py-2 text-right font-normal text-muted-foreground">
                  Total HT
                </th>
                <td className="px-4 py-2 text-right tabular">{formatCents(totals.netCents, proposal.currency)}</td>
              </tr>
              {totals.vat.map((group) => (
                <tr key={group.vatRateBp}>
                  <th scope="row" colSpan={4} className="px-4 py-2 text-right font-normal text-muted-foreground">
                    TVA {percent(group.vatRateBp)}
                  </th>
                  <td className="px-4 py-2 text-right tabular">{formatCents(group.vatCents, proposal.currency)}</td>
                </tr>
              ))}
              <tr>
                <th scope="row" colSpan={4} className="px-4 py-2 text-right font-semibold">
                  Total TTC
                </th>
                <td className="px-4 py-2 text-right font-semibold tabular">{formatCents(totals.totalCents, proposal.currency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {awaitingClient(proposal) ? (
        <section aria-labelledby="accord-titre" className="flex flex-col gap-3 rounded-lg border border-border bg-white p-4 sm:p-5">
          <h2 id="accord-titre" className="text-base font-semibold">
            Accepter ce devis
          </h2>
          <p className="text-sm text-muted-foreground">
            Valable jusqu’au {formatCalendarDate(validUntil)}. Votre accord est daté et enregistré ; il est transmis au
            centre, qui n’attend plus que lui pour confirmer votre demande.
          </p>
          <AcceptanceForm proposalId={proposal.id} defaultName={user.name?.trim() ?? ''} />
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">
          {stage === 'devis_accepte'
            ? `Accepté le ${proposal.outcomeAt ? formatDateTime(proposal.outcomeAt, timeZone) : '—'}${
                proposal.acceptedByName ? ` par ${proposal.acceptedByName}` : ''
              }.`
            : 'Ce devis n’est plus à accepter. Pour toute question, contactez l’accueil.'}
        </p>
      )}
    </div>
  )
}
