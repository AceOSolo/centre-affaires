import { guardedRequest, CrmCallError, type CrmRequest } from '../crm/adresse.ts'
import { dolibarrClient, DolibarrApiError } from '../crm/dolibarr-api.ts'
import { crmOriginOf } from '../crm/liens.ts'
import { crmOutboundCredentials, crmQuotePushSettings, recordCrmExchange } from '../crm/queries.ts'
import { currentTenant, currentTenantId } from '../../lib/tenant.ts'
import { notifyProposalRemitted } from '../notifications/declencheurs-devis.ts'
import { syncBookingsToGoogleCalendar } from '../reservations/agenda-google-queries.ts'
import { syncProposalOutcomes } from './devis-dolibarr-issue.ts'
import { completeUnpricedProposals } from './devis-prix-dolibarr-envoi.ts'
import { sendProposalToDolibarr, splitExtrafieldSettings, type QuoteSite } from './devis-dolibarr.ts'
import { markProposalSent, listProposalsForDolibarr } from './propositions-queries.ts'
import { toDolibarrProposal } from './propositions.ts'

/**
 * Le site crée ses devis dans Dolibarr (ADR 073).
 *
 * `sendProposalToDolibarr` enchaîne les appels d'un devis (tiers, contact,
 * produits, proposition, rattachement du contact) sur un client Dolibarr qu'on
 * lui donne : il ne touche ni la base ni le réseau, les tests lui passent un
 * double. `pushReadyProposals` est la porte de l'application : elle lit le
 * réglage du centre, envoie les devis « prêts », marque « transmis » ceux
 * que Dolibarr a pris et inscrit chaque appel au journal des échanges.
 *
 * Rien n'est perdu quand Dolibarr ne répond pas : le devis reste « prêt », la
 * route `GET /api/dolibarr/devis` le sert encore, et le prochain passage
 * (une demande suivante, ou `/api/maintenance/devis-dolibarr`) le renvoie.
 */

export type PushReport = {
  /** Pourquoi rien n'est parti, le cas échéant. */
  skipped?: 'desactive' | 'flux-coupe' | 'identifiants'
  sent: number
  failed: number
}

/** Devis envoyés à chaque passage, au plus : un passage tient dans la durée d'une tâche planifiée. */
const BATCH_SIZE = 25

/** Sépare, dans le message du journal, la phrase de l'échec et le JSON envoyé (affiché à part, `journal-echanges.tsx`). */
export const JSON_MARK = '\nJSON : '

let running = false
let again = false

/**
 * Envoie au CRM les devis « prêts » du centre. Un seul passage à la fois dans
 * ce processus : une demande qui arrive pendant un passage en demande un
 * second, qui reprendra ce qu'il aura manqué.
 */
export async function pushReadyProposals(request: CrmRequest = guardedRequest()): Promise<PushReport> {
  if (running) {
    again = true
    return { sent: 0, failed: 0 }
  }
  running = true
  const total: PushReport = { sent: 0, failed: 0 }
  try {
    do {
      again = false
      const report = await pushOnce(request)
      total.sent += report.sent
      total.failed += report.failed
      if (report.skipped) total.skipped = report.skipped
    } while (again)
  } finally {
    running = false
  }
  return total
}

async function pushOnce(request: CrmRequest): Promise<PushReport> {
  const settings = await crmQuotePushSettings()
  if (!settings?.enabled) return { skipped: 'desactive', sent: 0, failed: 0 }
  if (!settings.flowEnabled) return { skipped: 'flux-coupe', sent: 0, failed: 0 }
  if (settings.connector !== 'dolibarr') {
    // CRM en ligne (ADR 102) : mêmes devis prêts, son connecteur.
    const { pushApiQuotes } = await import('../crm/api/synchro.ts')
    return pushApiQuotes()
  }
  const credentials = await crmOutboundCredentials()
  if (!credentials?.baseUrl || !credentials.key) return { skipped: 'identifiants', sent: 0, failed: 0 }

  const tenantId = currentTenantId()
  const tenant = await currentTenant()
  const site: QuoteSite = { timeZone: tenant.timezone, city: tenant.city, postalCode: tenant.postalCode }
  const client = dolibarrClient({ baseUrl: credentials.baseUrl, key: credentials.key, request })
  const extrafields = splitExtrafieldSettings(settings.quoteExtrafields)

  // Les devis sans prix dans la grille se chiffrent d'abord au prix du CRM (ADR 085).
  const start = performance.now()
  let unpriced: string[]
  try {
    unpriced = await completeUnpricedProposals(client)
  } catch (error) {
    if (!(error instanceof CrmCallError)) console.error('Chiffrage au prix de Dolibarr :', error)
    unpriced = [error instanceof CrmCallError ? error.message : 'Chiffrage au prix de Dolibarr : erreur du site.']
  }
  for (const message of unpriced) {
    await recordCrmExchange(tenantId, {
      connector: 'dolibarr',
      direction: 'outbound',
      flow: 'quotes',
      operation: 'GET /products',
      statusCode: null,
      ok: false,
      message,
      credential: null,
      durationMs: performance.now() - start,
    })
  }

  const proposals = (await listProposalsForDolibarr({ status: 'ready', limit: BATCH_SIZE })).map(toDolibarrProposal)
  const report: PushReport = { sent: 0, failed: 0 }
  for (const proposal of proposals) {
    const start = performance.now()
    const operation = 'POST /proposals'
    try {
      const linked = proposal.tiers.clientId ? await crmOriginOf('client', proposal.tiers.clientId) : undefined
      const sent = await sendProposalToDolibarr(client, proposal, {
        site,
        extrafields: extrafields.proposal,
        contactExtrafields: extrafields.contact,
        thirdpartyExtrafields: extrafields.thirdparty,
        linkedThirdpartyId: linked && !linked.removedAt ? linked.externalId : null,
        validate: settings.validate,
      })
      const marked = await markProposalSent(proposal.id, { id: sent.dolibarrId, ref: sent.dolibarrRef })
      const outcome =
        marked.result === 'ok'
          ? `Devis ${proposal.reference} ${sent.reused ? 'déjà dans' : 'créé dans'} Dolibarr${sent.dolibarrRef ? ` (${sent.dolibarrRef})` : ''}.${sent.warning ? ` ${sent.warning}.` : ''}`
          : `Devis ${proposal.reference} créé dans Dolibarr (${sent.dolibarrId}), mais plus à transmettre : ${marked.message ?? 'état changé entre-temps'}`
      await recordCrmExchange(tenantId, {
        connector: 'dolibarr',
        direction: 'outbound',
        flow: 'quotes',
        operation,
        statusCode: 200,
        ok: marked.result === 'ok',
        message: outcome,
        credential: null,
        durationMs: performance.now() - start,
      })
      if (marked.result === 'ok') {
        report.sent += 1
        // Prévalidé avant d'être dans Dolibarr : il paraît maintenant chez le client (ADR 089).
        await notifyProposalRemitted(proposal.id)
      } else report.failed += 1
    } catch (error) {
      report.failed += 1
      const known = error instanceof DolibarrApiError || error instanceof CrmCallError
      if (!known) console.error('Envoi du devis à Dolibarr :', error)
      // L'appel refusé et le corps envoyé, pour le rejouer à la main dans l'explorateur de
      // Dolibarr. Le corps porte les coordonnées du demandeur, jamais la clé d'API.
      const refused = error instanceof DolibarrApiError ? error : null
      const sent = refused && refused.sent !== undefined ? JSON.stringify(refused.sent) : null
      await recordCrmExchange(tenantId, {
        connector: 'dolibarr',
        direction: 'outbound',
        flow: 'quotes',
        operation: refused?.endpoint ?? operation,
        statusCode: error instanceof DolibarrApiError ? error.status : null,
        ok: false,
        message: known
          ? `Devis ${proposal.reference} : ${error.message}${sent ? `${JSON_MARK}${sent}` : ''}`
          : `Devis ${proposal.reference} : erreur du site.`,
        credential: null,
        durationMs: performance.now() - start,
      })
      // Dolibarr injoignable : inutile d'essayer les autres, le prochain passage s'en chargera.
      if (error instanceof CrmCallError) return report
    }
  }

  // L'issue des devis, dans les deux sens (ADR 089).
  try {
    const outcomes = await syncProposalOutcomes(client, { tenantId, timeZone: tenant.timezone })
    report.failed += outcomes.failed
    if (outcomes.changedBookingIds.length > 0) await syncBookingsToGoogleCalendar(outcomes.changedBookingIds)
  } catch (error) {
    console.error('Issue des devis avec Dolibarr :', error)
  }
  return report
}
