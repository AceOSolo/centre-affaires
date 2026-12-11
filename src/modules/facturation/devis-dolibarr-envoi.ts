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
import { findProposal, markProposalSent, listProposalsForDolibarr } from './propositions-queries.ts'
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
  /** La phrase de chaque échec, telle que le journal la garde (sans le JSON envoyé). */
  errors?: string[]
}

/** Ce que le site cherche à envoyer : tous les devis prêts, ou un seul, à la demande de l'accueil (ADR 106). */
export type PushScope = { proposalId?: string }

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

/** Pourquoi un envoi forcé n'a pas abouti, en clair pour l'accueil (ADR 106). */
export const forcedPushMessages: Record<NonNullable<PushReport['skipped']> | 'rien', string> = {
  desactive: 'Aucun CRM n’est branché au site : réglez la connexion dans Réglages > Connexion au CRM.',
  identifiants: 'La connexion au CRM n’est pas complète (adresse ou clé manquante) : Réglages > Connexion au CRM.',
  'flux-coupe': 'Le flux « Devis » est coupé dans Réglages > Connexion au CRM : rien ne part tant qu’il l’est.',
  rien: 'Ce devis n’est plus à envoyer : il a changé d’état entre-temps.',
}

export type ForcedPushResult = { result: 'ok' } | { result: 'echec'; message: string }

/** L'issue d'un envoi forcé, lue dans le rapport du passage. */
export function forcedPushOutcome(report: PushReport): ForcedPushResult {
  if (report.sent > 0) return { result: 'ok' }
  if (report.errors?.[0]) return { result: 'echec', message: report.errors[0] }
  return { result: 'echec', message: forcedPushMessages[report.skipped ?? 'rien'] }
}

/** La phrase d'un échec, sans le JSON envoyé qui la suit au journal. */
export function failureSentence(message: string): string {
  const mark = message.indexOf(JSON_MARK)
  return mark === -1 ? message : message.slice(0, mark)
}

/**
 * « Envoyer maintenant à Dolibarr » (ADR 106) : un seul devis, tout de suite,
 * par le même chemin que l'envoi automatique et avec le même journal — même
 * si la direction a coupé l'envoi automatique. Le flux « Devis » reste le
 * coupe-circuit : coupé, rien ne part.
 */
export async function pushProposalNow(
  proposalId: string,
  by: { name: string },
  request: CrmRequest = guardedRequest(),
): Promise<ForcedPushResult> {
  const proposal = await findProposal(proposalId)
  if (!proposal) return { result: 'echec', message: 'Devis introuvable.' }
  const start = performance.now()
  let outcome: ForcedPushResult
  if (running) outcome = { result: 'echec', message: 'Un envoi des devis est déjà en cours : réessayez dans un instant.' }
  else {
    running = true
    try {
      outcome = forcedPushOutcome(await pushOnce(request, { proposalId }))
      // Une demande arrivée pendant ce temps : son passage n'est pas perdu.
      while (again) {
        again = false
        await pushOnce(request)
      }
    } finally {
      running = false
    }
  }
  // Qui a forcé, quand, et ce qu'il en est sorti : une ligne au journal, la dernière de ce devis.
  const settings = await crmQuotePushSettings()
  await recordCrmExchange(currentTenantId(), {
    connector: settings?.connector ?? 'dolibarr',
    direction: 'outbound',
    flow: 'quotes',
    operation: 'Envoi forcé par l’accueil',
    statusCode: null,
    ok: outcome.result === 'ok',
    message: forcedPushJournal(proposal.number, by.name, outcome),
    credential: null,
    durationMs: performance.now() - start,
  })
  return outcome
}

/** La ligne du journal d'un envoi forcé : le devis, qui, et l'issue en clair. */
export function forcedPushJournal(number: string, by: string, outcome: ForcedPushResult): string {
  if (outcome.result === 'ok') return `Devis ${number} : envoi forcé par ${by}, réussi.`
  // L'échec d'un devis commence déjà par « Devis <numéro> : » : on ne le répète pas.
  const prefix = `Devis ${number} : `
  const reason = outcome.message.startsWith(prefix) ? outcome.message.slice(prefix.length) : outcome.message
  return `Devis ${number} : envoi forcé par ${by}, échoué. ${reason}`
}

/** L'erreur d'un envoi forcé, telle que la fiche du devis la montre (sans le numéro ni le nom). */
export function forcedPushFailure(message: string): string {
  const sentence = failureSentence(message)
  const marker = sentence.indexOf(', échoué. ')
  return marker === -1 ? sentence : sentence.slice(marker + ', échoué. '.length)
}

async function pushOnce(request: CrmRequest, scope: PushScope = {}): Promise<PushReport> {
  const settings = await crmQuotePushSettings()
  if (!settings) return { skipped: 'desactive', sent: 0, failed: 0 }
  // Coupé par la direction : rien ne part de lui-même, mais l'accueil peut forcer un devis.
  if (!settings.enabled && !scope.proposalId) return { skipped: 'desactive', sent: 0, failed: 0 }
  if (!settings.flowEnabled) return { skipped: 'flux-coupe', sent: 0, failed: 0 }
  if (settings.connector !== 'dolibarr') {
    // CRM en ligne (ADR 102) : mêmes devis prêts, son connecteur.
    const { pushApiQuotes } = await import('../crm/api/synchro.ts')
    return pushApiQuotes(undefined, scope)
  }
  const credentials = await crmOutboundCredentials()
  if (!credentials?.baseUrl || !credentials.key) return { skipped: 'identifiants', sent: 0, failed: 0 }

  const tenantId = currentTenantId()
  const tenant = await currentTenant()
  const site: QuoteSite = { timeZone: tenant.timezone, city: tenant.city, postalCode: tenant.postalCode }
  const client = dolibarrClient({ baseUrl: credentials.baseUrl, key: credentials.key, request })
  const extrafields = splitExtrafieldSettings(settings.quoteExtrafields)

  // Les devis sans prix dans la grille se chiffrent d'abord au prix du CRM (ADR 085).
  // Pas pour un envoi forcé : il ne porte que sur son devis, déjà chiffré.
  const start = performance.now()
  let unpriced: string[] = []
  if (!scope.proposalId) {
    try {
      unpriced = await completeUnpricedProposals(client)
    } catch (error) {
      if (!(error instanceof CrmCallError)) console.error('Chiffrage au prix de Dolibarr :', error)
      unpriced = [error instanceof CrmCallError ? error.message : 'Chiffrage au prix de Dolibarr : erreur du site.']
    }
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

  const proposals = (
    await listProposalsForDolibarr({
      status: 'ready',
      limit: BATCH_SIZE,
      ids: scope.proposalId ? [scope.proposalId] : undefined,
      withRemittedClosed: true,
    })
  ).map(toDolibarrProposal)
  const report: PushReport = { sent: 0, failed: 0, errors: [] }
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
        // Prévalidé avant d'être dans Dolibarr : il paraît maintenant chez le client (ADR 089),
        // sauf s'il lui a déjà été remis sans attendre (ADR 106).
        await notifyProposalRemitted(proposal.id)
      } else {
        report.failed += 1
        report.errors?.push(outcome)
      }
    } catch (error) {
      report.failed += 1
      const known = error instanceof DolibarrApiError || error instanceof CrmCallError
      if (!known) console.error('Envoi du devis à Dolibarr :', error)
      // L'appel refusé et le corps envoyé, pour le rejouer à la main dans l'explorateur de
      // Dolibarr. Le corps porte les coordonnées du demandeur, jamais la clé d'API.
      const refused = error instanceof DolibarrApiError ? error : null
      const sent = refused && refused.sent !== undefined ? JSON.stringify(refused.sent) : null
      report.errors?.push(known ? `Devis ${proposal.reference} : ${error.message}` : `Devis ${proposal.reference} : erreur du site.`)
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
