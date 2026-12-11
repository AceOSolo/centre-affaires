import Link from 'next/link'

import { CheckIcon, ClockIcon, FileTextIcon } from '../../../../components/ui/icons.tsx'
import { formatCalendarDate, toIsoDate } from '../../../../lib/dates.ts'
import { currentTenant } from '../../../../lib/tenant.ts'
import { requireClientAccount } from '../../../../modules/clients/session.ts'
import { awaitingClient, proposalStage, proposalValidUntil, requestStageClientLabels } from '../../../../modules/facturation/parcours-devis.ts'
import { listPortalProposals } from '../../../../modules/facturation/parcours-devis-queries.ts'
import { proposalTotals } from '../../../../modules/facturation/propositions.ts'
import { proposalSubject } from '../../../../modules/facturation/propositions-portail.ts'
import { formatCents } from '../../../../modules/facturation/tarifs.ts'

export const metadata = { title: 'Mes devis' }

/**
 * Devis remis par l'accueil (ADR 089) : montant, validité, état. Un devis à
 * accepter vient en tête ; l'acceptation se fait sur sa page. Un devis que
 * l'accueil n'a pas encore prévalidé n'y figure pas.
 */
export default async function MesDevisPage() {
  const { accounts } = await requireClientAccount()
  const [tenant, proposals] = await Promise.all([currentTenant(), listPortalProposals(accounts)])
  const timeZone = tenant.timezone
  const sorted = [...proposals].sort((a, b) => Number(awaitingClient(b)) - Number(awaitingClient(a)))
  const several = accounts.length > 1

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-primary sm:text-3xl">Devis</h1>
        <p className="mt-2 max-w-prose text-muted-foreground">
          Les devis de vos demandes, une fois relus par l’accueil. Acceptez-le en ligne : votre demande est
          confirmée aussitôt.
        </p>
      </div>

      {sorted.length === 0 ? (
        <p className="max-w-prose rounded-lg border border-dashed border-border px-6 py-8 text-center text-muted-foreground">
          Aucun devis pour le moment. Après une demande, l’accueil la relit et vous envoie son devis par
          courriel ; il paraît alors ici.{' '}
          <Link href="/compte/reservations/nouvelle" className="font-medium text-primary underline-offset-4 hover:underline">
            Faire une demande
          </Link>
        </p>
      ) : (
        <ul className="flex max-w-3xl flex-col gap-4">
          {sorted.map((proposal) => {
            const stage = proposalStage(proposal)
            const toAccept = awaitingClient(proposal)
            const Icon = toAccept ? ClockIcon : stage === 'devis_accepte' ? CheckIcon : FileTextIcon
            const totals = proposalTotals(proposal.lines)
            return (
              <li key={proposal.id} className="rounded-lg border border-border bg-white p-4 sm:p-5">
                <article aria-labelledby={`devis-${proposal.id}`} className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium ${
                        stage === 'devis_accepte'
                          ? 'bg-primary text-primary-foreground'
                          : toAccept
                            ? 'bg-accent/15 text-primary'
                            : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      <Icon size={16} />
                      {requestStageClientLabels[stage]}
                    </span>
                    <span className="text-muted-foreground tabular">{proposal.number}</span>
                    {several && <span className="text-muted-foreground">· {accounts.find((a) => a.clientId === proposal.clientId)?.clientName}</span>}
                  </div>
                  <div>
                    <h2 id={`devis-${proposal.id}`} className="text-base font-semibold">
                      {proposalSubject(proposal, timeZone)}
                    </h2>
                    <p className="text-sm tabular">Montant : {formatCents(totals.totalCents, proposal.currency)} TTC</p>
                    <p className="text-sm text-muted-foreground">
                      {toAccept
                        ? `Valable jusqu’au ${formatCalendarDate(proposalValidUntil(proposal.createdAt, timeZone))}`
                        : proposal.outcomeAt
                          ? `${stage === 'devis_accepte' ? 'Accepté' : 'Clos'} le ${formatCalendarDate(toIsoDate(proposal.outcomeAt, timeZone))}`
                          : null}
                    </p>
                  </div>
                  <Link
                    href={`/compte/devis/${proposal.id}`}
                    aria-describedby={`devis-${proposal.id}`}
                    className={
                      toAccept
                        ? 'press inline-flex min-h-11 items-center justify-center self-start rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition-colors duration-150 ease-out hover:bg-primary-hover'
                        : 'inline-flex min-h-11 items-center self-start text-sm font-medium text-primary underline-offset-4 hover:underline'
                    }
                  >
                    {toAccept ? 'Consulter et accepter' : 'Consulter le devis'}
                  </Link>
                </article>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
