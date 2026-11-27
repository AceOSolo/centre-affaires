import { CrmCallError } from '../crm/adresse.ts'
import { DolibarrApiError, type DolibarrClient } from '../crm/dolibarr-api.ts'
import { recordCrmExchange } from '../crm/queries.ts'
import { formatDateTime } from '../../lib/dates.ts'
import { acceptanceNote } from './parcours-devis.ts'
import { listOutcomesToPush, listRemittedInDolibarr, markOutcomePushed } from './parcours-devis-queries.ts'
import { recordProposalOutcome } from './propositions-queries.ts'

/**
 * L'issue d'un devis entre le site et Dolibarr (ADR 089), à chaque passage
 * de l'envoi des devis (`pushReadyProposals`) :
 *
 * 1. **vers Dolibarr** : un devis accepté dans l'espace client (ou refusé)
 *    clôt sa proposition, signée ou non signée, avec qui et quand en note
 *    privée ;
 * 2. **depuis Dolibarr** : une proposition remise au client que l'accueil a
 *    signée (ou classée non signée) dans Dolibarr donne son issue au devis du
 *    site — la demande est alors confirmée, ou son créneau libéré.
 *
 * Un échec reste à reprendre au passage suivant : rien n'est noté passé tant
 * que Dolibarr n'a pas répondu. Chaque appel est inscrit au journal.
 */

export type OutcomeSyncReport = { pushed: number; read: number; failed: number; changedBookingIds: string[] }

export async function syncProposalOutcomes(
  client: DolibarrClient,
  context: { tenantId: string; timeZone: string },
): Promise<OutcomeSyncReport> {
  const report: OutcomeSyncReport = { pushed: 0, read: 0, failed: 0, changedBookingIds: [] }
  const journal = (operation: string, ok: boolean, message: string, statusCode: number | null, start: number) =>
    recordCrmExchange(context.tenantId, {
      connector: 'dolibarr',
      direction: 'outbound',
      flow: 'quotes',
      operation,
      statusCode,
      ok,
      message,
      credential: null,
      durationMs: performance.now() - start,
    })

  for (const outcome of await listOutcomesToPush()) {
    const start = performance.now()
    try {
      const note = acceptanceNote(
        { name: outcome.acceptedByName, acceptedAt: outcome.outcomeAt, number: outcome.number },
        outcome.outcomeAt ? formatDateTime(outcome.outcomeAt, context.timeZone) : '',
      )
      await client.closeProposal(outcome.dolibarrId, outcome.status === 'accepted', note)
      await markOutcomePushed(outcome.id)
      report.pushed += 1
      await journal(
        'POST /proposals/{id}/close',
        true,
        `Devis ${outcome.number} ${outcome.status === 'accepted' ? 'signé' : 'non signé'} dans Dolibarr.`,
        200,
        start,
      )
    } catch (error) {
      report.failed += 1
      await journal(
        error instanceof DolibarrApiError && error.endpoint ? error.endpoint : 'POST /proposals/{id}/close',
        false,
        `Devis ${outcome.number} : ${error instanceof DolibarrApiError || error instanceof CrmCallError ? error.message : 'erreur du site.'}`,
        error instanceof DolibarrApiError ? error.status : null,
        start,
      )
      if (!(error instanceof DolibarrApiError || error instanceof CrmCallError)) console.error('Issue du devis vers Dolibarr :', error)
      if (error instanceof CrmCallError) return report
    }
  }

  for (const remitted of await listRemittedInDolibarr()) {
    const start = performance.now()
    try {
      const status = await client.proposalStatus(remitted.dolibarrId)
      // 2 signée, 4 facturée : signée. 3 : non signée. Le reste attend.
      const outcome = status === 2 || status === 4 ? 'accepted' : status === 3 ? 'refused' : undefined
      if (!outcome) continue
      const recorded = await recordProposalOutcome(remitted.id, outcome)
      if (recorded.result !== 'ok') continue
      // Venue de Dolibarr : elle y est déjà.
      await markOutcomePushed(remitted.id)
      report.read += 1
      report.changedBookingIds.push(...(recorded.bookingIds ?? []))
      await journal(
        'GET /proposals/{id}',
        true,
        `Devis ${remitted.number} ${outcome === 'accepted' ? 'signé' : 'non signé'} dans Dolibarr : issue reprise par le site.`,
        200,
        start,
      )
    } catch (error) {
      report.failed += 1
      await journal(
        'GET /proposals/{id}',
        false,
        `Devis ${remitted.number} : ${error instanceof DolibarrApiError || error instanceof CrmCallError ? error.message : 'erreur du site.'}`,
        error instanceof DolibarrApiError ? error.status : null,
        start,
      )
      if (error instanceof CrmCallError) return report
    }
  }
  return report
}
