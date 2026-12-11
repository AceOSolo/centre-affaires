import { and, eq, isNull } from 'drizzle-orm'

import { withTenant } from '../../../db/index.ts'
import { formatDateTime, todayIsoDate, toIsoDate } from '../../../lib/dates.ts'
import { currentTenant, currentTenantId } from '../../../lib/tenant.ts'
import { readThirdParty } from '../../clients/tiers-crm.ts'
import { receiveThirdParty } from '../../clients/tiers-crm-queries.ts'
import { readCrmContract } from '../../contrats/contrats-crm.ts'
import { receiveCrmContract } from '../../contrats/contrats-crm-queries.ts'
import { monthlyMailCutoff } from '../../courrier/facturation-regles.ts'
import { publicNote, QUOTE_VALIDITY_DAYS, splitCompanyId } from '../../facturation/devis-dolibarr.ts'
import { acceptanceNote } from '../../facturation/parcours-devis.ts'
import { listOutcomesToPush, listRemittedInDolibarr, markOutcomePushed } from '../../facturation/parcours-devis-queries.ts'
import { applyDolibarrService, applyDolibarrTariff } from '../../facturation/produits-dolibarr-queries.ts'
import { readDolibarrProductEvent } from '../../facturation/produits-dolibarr.ts'
import { toDolibarrProposal, type DolibarrProposal } from '../../facturation/propositions.ts'
import { listProposalsForDolibarr, markProposalSent, recordProposalOutcome } from '../../facturation/propositions-queries.ts'
import { notifyProposalRemitted } from '../../notifications/declencheurs-devis.ts'
import { syncBookingsToGoogleCalendar } from '../../reservations/agenda-google-queries.ts'
import { CrmCallError, guardedRequest, type CrmRequest } from '../adresse.ts'
import { syncConsumptions } from '../consommations-queries.ts'
import { DEFAULT_VAT_BP, planDraftInvoices, type DraftInvoicePlan, type InvoiceClient } from '../factures-brouillon.ts'
import { assignBatch, markBatchSent, readInvoiceables, type InvoicePushReport } from '../factures-brouillon-envoi.ts'
import { readCrmInvoice } from '../factures.ts'
import { receiveCrmInvoice } from '../factures-queries.ts'
import type { CrmFlowId } from '../flux.ts'
import { crmApiSettings, recordCrmExchange, saveCrmSyncState, type CrmApiSettings } from '../queries.ts'
import { crmLinks } from '../schema-liens.ts'
import { crmApiConnectors } from './catalogue.ts'
import {
  CrmApiError,
  isCrmApiId,
  percentToBasisPoints,
  splitFullName,
  type CrmApiConnector,
  type CrmApiId,
  type CrmApiSession,
  type CrmCompanyInput,
  type CrmFoundProduct,
  type CrmLineInput,
  type CrmProductRecord,
  type CrmPullFlow,
} from './commun.ts'
import { afterPage, nextSince, readFlowState, type CrmSyncState } from './etat.ts'
import { productAsDolibarrEvent } from './produits.ts'
import { credentialsComplete, withDefaults } from './identifiants.ts'

/**
 * Le moteur des CRM en ligne (ADR 102) : ce que Dolibarr fait de son côté
 * (venir chercher les devis, pousser tiers et produits…), le site le fait ici
 * lui-même, avec le connecteur du CRM choisi par le centre.
 *
 * - **Devis** (`pushApiQuotes`) : les devis « prêts » sont créés dans le CRM,
 *   puis marqués transmis ; l'issue va dans les deux sens (ADR 089).
 *   Déclenché comme pour Dolibarr : après chaque demande, et toutes les cinq
 *   minutes (`/api/maintenance/devis-dolibarr`), quand la direction a coché
 *   « Le site crée les devis dans le CRM ».
 * - **Factures brouillon** (`pushApiInvoices`) : mêmes consommations, même
 *   regroupement que pour Dolibarr (ADR 101), jamais validées.
 * - **Lecture** (`pullApi`) : tiers, contrats, produits et factures émises,
 *   relus par page depuis le dernier passage (`etat.ts`), appliqués par les
 *   mêmes fonctions que les envois de Dolibarr — un tiers reçu de HubSpot est
 *   rapproché, créé ou mis à jour exactement comme un tiers reçu de Dolibarr.
 *   Toutes les quinze minutes (`/api/maintenance/crm`).
 *
 * Chaque appel au CRM fait une ligne au journal des échanges du centre. Rien
 * n'est perdu quand le CRM ne répond pas : le prochain passage reprend.
 */

/** Ce que lit un appel : de quoi tenir une page de 100 à 200 fiches. */
const PULL_MAX_BODY_BYTES = 4 * 1024 * 1024
/** Devis et factures par passage, au plus. */
const PUSH_BATCH_SIZE = 25
/** Pages lues par flux et par passage : le reste attend le passage suivant. */
const MAX_PAGES_PER_FLOW = 10
/** Au-delà, un passage s'arrête pour tenir dans la durée d'une tâche planifiée. */
const RUN_BUDGET_MS = 4 * 60 * 1000
/** Sépare la phrase de l'échec et le JSON envoyé, comme pour Dolibarr (`journal-echanges.tsx`). */
const JSON_MARK = '\nJSON : '

/** Ordre de lecture : les tiers d'abord, dont dépendent contrats et factures. */
const PULL_ORDER: readonly CrmPullFlow[] = ['third_parties', 'contracts', 'products', 'invoices']

type Ready = { api: CrmApiConnector; session: CrmApiSession; settings: CrmApiSettings }

/** Le connecteur et ses identifiants, ou pourquoi rien ne part. */
async function prepare(request?: CrmRequest): Promise<Ready | { skipped: 'desactive' | 'identifiants' }> {
  const settings = await crmApiSettings()
  if (!settings || !isCrmApiId(settings.connector)) return { skipped: 'desactive' }
  const api = crmApiConnectors[settings.connector]
  if (!settings.credentials || !credentialsComplete(api, settings.credentials)) return { skipped: 'identifiants' }
  return {
    api,
    settings,
    session: {
      credentials: withDefaults(api, settings.credentials),
      request: request ?? guardedRequest({}, PULL_MAX_BODY_BYTES),
    },
  }
}

/** Une ligne au journal des échanges, pour un appel sortant vers le CRM. */
function journal(
  tenantId: string,
  api: CrmApiConnector,
  flow: CrmFlowId,
  start: number,
  entry: { operation: string; ok: boolean; message: string; statusCode: number | null },
) {
  return recordCrmExchange(tenantId, {
    connector: api.id,
    direction: 'outbound',
    flow,
    operation: entry.operation.slice(0, 120),
    statusCode: entry.statusCode,
    ok: entry.ok,
    message: entry.message,
    credential: null,
    durationMs: performance.now() - start,
  })
}

/** La phrase d'un échec, avec le corps refusé s'il y en a un (jamais une clé : les connecteurs n'en mettent pas dans `sent`). */
function failureText(what: string, error: unknown, crmLabel: string, suffix = ''): string {
  if (error instanceof CrmApiError) {
    const sent = error.sent !== undefined && error.sent !== null ? `${JSON_MARK}${JSON.stringify(error.sent)}` : ''
    return `${what} : ${error.message}${suffix}${sent}`
  }
  if (error instanceof CrmCallError) return `${what} : ${error.message}${suffix}`
  console.error(`${what} (${crmLabel}) :`, error)
  return `${what} : erreur du site.${suffix}`
}

const statusOf = (error: unknown) => (error instanceof CrmApiError ? error.status : null)
const endpointOf = (error: unknown, fallback: string) => (error instanceof CrmApiError && error.endpoint ? error.endpoint : fallback)

/* ------------------------------------------------------------------------ */
/* Entreprises et produits, communs aux devis et aux factures               */
/* ------------------------------------------------------------------------ */

/** L'entreprise de ce CRM déjà reliée à cette fiche du site (`crm_links`, tiers reçus). */
async function linkedCompanyId(tenantId: string, connector: CrmApiId, clientId: string): Promise<string | null> {
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({ externalId: crmLinks.externalId })
      .from(crmLinks)
      .where(
        and(
          eq(crmLinks.tenantId, tenantId),
          eq(crmLinks.connector, connector),
          eq(crmLinks.entity, 'client'),
          eq(crmLinks.localId, clientId),
          isNull(crmLinks.removedAt),
        ),
      )
      .limit(1),
  )
  return row?.externalId ?? null
}

/** L'entreprise reliée, sinon retrouvée (SIRET, SIREN, adresse, nom), sinon créée. */
async function resolveCompany(ready: Ready, linked: string | null, company: CrmCompanyInput): Promise<string> {
  if (linked) return linked
  const { api, session } = ready
  return (
    (await api.companies.find(session, { siret: company.siret, siren: company.siren, email: company.email, name: company.name })) ??
    (await api.companies.create(session, company))
  )
}

/** Un produit du CRM par référence, cherché une fois par passage. */
function productFinder(ready: Ready) {
  const cache = new Map<string, CrmFoundProduct | undefined>()
  return async (ref: string): Promise<CrmFoundProduct | undefined> => {
    const key = ref.trim().toLowerCase()
    if (!key) return undefined
    if (!cache.has(key)) cache.set(key, await ready.api.products.find(ready.session, ref.trim()))
    return cache.get(key)
  }
}

/* ------------------------------------------------------------------------ */
/* Devis                                                                    */
/* ------------------------------------------------------------------------ */

export type ApiPushReport = {
  skipped?: 'desactive' | 'flux-coupe' | 'identifiants'
  sent: number
  failed: number
  /** La phrase de chaque échec, sans le JSON envoyé : pour l'envoi forcé d'un devis (ADR 106). */
  errors?: string[]
}

/** Le devis du site, dans la forme neutre du connecteur. */
export async function quoteDocument(
  proposal: DolibarrProposal,
  context: { companyId: string; contactId: string | null; today: string; timeZone: string; findProduct: (ref: string) => Promise<CrmFoundProduct | undefined> },
) {
  const lines: CrmLineInput[] = []
  for (const line of proposal.lignes) {
    let product: CrmFoundProduct | undefined
    for (const ref of line.produitRefs) {
      product = await context.findProduct(ref)
      if (product) break
    }
    const vatRateBp = percentToBasisPoints(line.tauxTva) ?? product?.vatRateBp ?? DEFAULT_VAT_BP
    // Un devis sans prix dans la grille prend le prix du CRM (ADR 085), sinon reste à 0 : l'équipe le complète.
    const unitPriceCents = line.prixUnitaireHtCentimes || product?.priceCents || 0
    lines.push({
      label: line.designation,
      description: line.description,
      quantity: line.quantite,
      unitPriceCents,
      vatRateBp,
      discountBp: line.remisePourcent ? (percentToBasisPoints(line.remisePourcent) ?? null) : null,
      productId: product?.id ?? null,
    })
    if (line.remiseMontantCentimes) {
      lines.push({
        label: `Remise — ${line.designation}`,
        description: null,
        quantity: 1,
        unitPriceCents: -line.remiseMontantCentimes,
        vatRateBp,
        discountBp: null,
        productId: null,
      })
    }
  }
  const validUntil = new Date(`${context.today}T12:00:00Z`)
  validUntil.setUTCDate(validUntil.getUTCDate() + QUOTE_VALIDITY_DAYS)
  const what = proposal.reservation ? ` — ${proposal.reservation.ressource}` : ''
  const privateNote = [
    `Devis ${proposal.reference} créé par le site du centre.`,
    proposal.noteAccueil ? `Note de l’accueil : ${proposal.noteAccueil}` : null,
    proposal.message ? `Message du demandeur : ${proposal.message}` : null,
    ...proposal.reponses.map((answer) => `${answer.libelle} : ${answer.valeur}`),
  ].filter(Boolean)
  return {
    reference: proposal.reference,
    companyId: context.companyId,
    contactId: context.contactId,
    title: `Devis ${proposal.reference}${what}`.slice(0, 255),
    issuedOn: context.today,
    validUntil: validUntil.toISOString().slice(0, 10),
    currency: proposal.devise,
    publicNote: publicNote(proposal, context.timeZone) || null,
    privateNote: privateNote.join('\n'),
    lines,
  }
}

function proposalCompany(proposal: DolibarrProposal): CrmCompanyInput {
  const { siret, siren } = splitCompanyId(proposal.tiers.siret)
  return {
    name: proposal.tiers.nom,
    siret,
    siren,
    vatNumber: proposal.tiers.numeroTva,
    email: proposal.tiers.email,
    phone: proposal.tiers.telephone,
    addressLine1: proposal.tiers.adresse?.ligne1 ?? null,
    addressLine2: proposal.tiers.adresse?.ligne2 ?? null,
    postalCode: proposal.tiers.adresse?.codePostal ?? null,
    city: proposal.tiers.adresse?.ville ?? null,
    country: proposal.tiers.adresse?.pays ?? 'FR',
    customer: Boolean(proposal.tiers.clientId),
  }
}

let quotesRunning = false
let quotesAgain = false

/** Crée dans le CRM en ligne les devis prêts du centre, puis synchronise leur issue. Un passage à la fois. */
export async function pushApiQuotes(request?: CrmRequest, scope: { proposalId?: string } = {}): Promise<ApiPushReport> {
  if (quotesRunning) {
    if (scope.proposalId) return { sent: 0, failed: 1, errors: ['Un envoi des devis est déjà en cours : réessayez dans un instant.'] }
    quotesAgain = true
    return { sent: 0, failed: 0 }
  }
  quotesRunning = true
  const total: ApiPushReport = { sent: 0, failed: 0 }
  try {
    if (scope.proposalId) {
      // Un envoi forcé rend le rapport de son seul devis ; une demande arrivée pendant ce temps repart ensuite.
      const forced = await pushQuotesOnce(request, scope)
      while (quotesAgain) {
        quotesAgain = false
        await pushQuotesOnce(request, {})
      }
      return forced
    }
    do {
      quotesAgain = false
      const report = await pushQuotesOnce(request, {})
      total.sent += report.sent
      total.failed += report.failed
      if (report.skipped) total.skipped = report.skipped
    } while (quotesAgain)
  } finally {
    quotesRunning = false
  }
  return total
}

async function pushQuotesOnce(request: CrmRequest | undefined, scope: { proposalId?: string }): Promise<ApiPushReport> {
  const ready = await prepare(request)
  if ('skipped' in ready) return { skipped: ready.skipped, sent: 0, failed: 0 }
  const { api, session, settings } = ready
  // Coupé par la direction : l'accueil peut tout de même forcer un devis (ADR 106).
  if (!api.quotes || (!settings.pushQuotes && !scope.proposalId)) return { skipped: 'desactive', sent: 0, failed: 0 }
  if (!settings.enabledFlows.includes('quotes')) return { skipped: 'flux-coupe', sent: 0, failed: 0 }
  const quotes = api.quotes

  const tenantId = currentTenantId()
  const tenant = await currentTenant()
  const today = todayIsoDate(tenant.timezone)
  const findProduct = productFinder(ready)
  const report: ApiPushReport = { sent: 0, failed: 0, errors: [] }

  const proposals = (
    await listProposalsForDolibarr({
      status: 'ready',
      limit: PUSH_BATCH_SIZE,
      ids: scope.proposalId ? [scope.proposalId] : undefined,
      withRemittedClosed: true,
    })
  ).map(toDolibarrProposal)
  for (const proposal of proposals) {
    const start = performance.now()
    const what = `Devis ${proposal.reference}`
    try {
      let sent = await quotes.find(session, proposal.reference)
      const reused = Boolean(sent)
      if (!sent) {
        const linked = proposal.tiers.clientId ? await linkedCompanyId(tenantId, api.id, proposal.tiers.clientId) : null
        const companyId = await resolveCompany(ready, linked, proposalCompany(proposal))
        let contactId: string | null = null
        const email = proposal.contact.email
        if (email) {
          const { firstName, lastName } = splitFullName(proposal.contact.nom ?? proposal.tiers.nom)
          contactId =
            (await api.contacts.find(session, companyId, email)) ??
            (await api.contacts.create(session, companyId, { firstName, lastName, email, phone: proposal.contact.telephone }))
        }
        const document = await quoteDocument(proposal, { companyId, contactId, today, timeZone: tenant.timezone, findProduct })
        sent = await quotes.create(session, document)
      }
      const marked = await markProposalSent(proposal.id, { id: sent!.id, ref: sent!.ref })
      const ok = marked.result === 'ok'
      await journal(tenantId, api, 'quotes', start, {
        operation: `Devis vers ${api.label}`,
        ok,
        statusCode: 200,
        message: ok
          ? `${what} ${reused ? 'déjà dans' : 'créé dans'} ${api.label}${sent!.ref ? ` (${sent!.ref})` : ''}.`
          : `${what} créé dans ${api.label} (${sent!.id}), mais plus à transmettre : ${marked.message ?? 'état changé entre-temps'}`,
      })
      if (ok) {
        report.sent += 1
        await notifyProposalRemitted(proposal.id)
      } else {
        report.failed += 1
        report.errors!.push(`${what} : ${marked.message ?? 'état changé entre-temps'}`)
      }
    } catch (error) {
      report.failed += 1
      const message = failureText(what, error, api.label)
      const mark = message.indexOf(JSON_MARK)
      report.errors!.push(mark === -1 ? message : message.slice(0, mark))
      await journal(tenantId, api, 'quotes', start, {
        operation: endpointOf(error, `Devis vers ${api.label}`),
        ok: false,
        statusCode: statusOf(error),
        message,
      })
      // CRM injoignable : le prochain passage reprendra.
      if (error instanceof CrmCallError) return report
    }
  }

  try {
    const outcomes = await syncApiOutcomes(ready, tenantId, tenant.timezone)
    report.failed += outcomes.failed
    if (outcomes.changedBookingIds.length > 0) await syncBookingsToGoogleCalendar(outcomes.changedBookingIds)
  } catch (error) {
    console.error(`Issue des devis avec ${api.label} :`, error)
  }
  return report
}

/** L'issue des devis, dans les deux sens (ADR 089), comme `syncProposalOutcomes` pour Dolibarr. */
async function syncApiOutcomes(ready: Ready, tenantId: string, timeZone: string) {
  const { api, session } = ready
  const quotes = api.quotes!
  const report = { failed: 0, changedBookingIds: [] as string[] }

  for (const outcome of await listOutcomesToPush()) {
    const start = performance.now()
    const verdict = outcome.status === 'accepted' ? 'accepté' : 'refusé'
    try {
      if (quotes.close) {
        const note = acceptanceNote(
          { name: outcome.acceptedByName, acceptedAt: outcome.outcomeAt, number: outcome.number },
          outcome.outcomeAt ? formatDateTime(outcome.outcomeAt, timeZone) : '',
        )
        await quotes.close(session, outcome.dolibarrId, outcome.status === 'accepted', note)
      }
      await markOutcomePushed(outcome.id)
      await journal(tenantId, api, 'quotes', start, {
        operation: `Issue du devis vers ${api.label}`,
        ok: true,
        statusCode: quotes.close ? 200 : null,
        message: quotes.close
          ? `Devis ${outcome.number} ${verdict} : reporté dans ${api.label}.`
          : `Devis ${outcome.number} ${verdict} dans l’espace client : ${api.label} ne permet pas de le reporter par son API, à reporter à la main.`,
      })
    } catch (error) {
      report.failed += 1
      await journal(tenantId, api, 'quotes', start, {
        operation: endpointOf(error, `Issue du devis vers ${api.label}`),
        ok: false,
        statusCode: statusOf(error),
        message: failureText(`Devis ${outcome.number}`, error, api.label),
      })
      if (error instanceof CrmCallError) return report
    }
  }

  for (const remitted of await listRemittedInDolibarr()) {
    const start = performance.now()
    try {
      const state = await quotes.outcome(session, remitted.dolibarrId)
      if (state !== 'accepted' && state !== 'refused') continue
      const recorded = await recordProposalOutcome(remitted.id, state)
      if (recorded.result !== 'ok') continue
      await markOutcomePushed(remitted.id)
      report.changedBookingIds.push(...(recorded.bookingIds ?? []))
      await journal(tenantId, api, 'quotes', start, {
        operation: `Issue du devis depuis ${api.label}`,
        ok: true,
        statusCode: 200,
        message: `Devis ${remitted.number} ${state === 'accepted' ? 'accepté' : 'refusé'} dans ${api.label} : issue reprise par le site.`,
      })
    } catch (error) {
      report.failed += 1
      await journal(tenantId, api, 'quotes', start, {
        operation: endpointOf(error, `Issue du devis depuis ${api.label}`),
        ok: false,
        statusCode: statusOf(error),
        message: failureText(`Devis ${remitted.number}`, error, api.label),
      })
      if (error instanceof CrmCallError) return report
    }
  }
  return report
}

/* ------------------------------------------------------------------------ */
/* Factures brouillon des consommations                                     */
/* ------------------------------------------------------------------------ */

/** Les lignes d'une facture : une par consommation, comme pour Dolibarr (`buildInvoiceLines`). */
export function invoiceLines(
  plan: DraftInvoicePlan,
  products: ReadonlyMap<string, CrmFoundProduct | undefined>,
): { lines: CrmLineInput[]; unpriced: number } {
  const lines: CrmLineInput[] = []
  let unpriced = 0
  for (const consumption of plan.consumptions) {
    const product = consumption.productRef ? products.get(consumption.productRef) : undefined
    const priceCents = consumption.unitPriceCents ?? product?.priceCents ?? null
    if (priceCents === null) unpriced += 1
    const vatRateBp = consumption.vatRateBp ?? product?.vatRateBp ?? DEFAULT_VAT_BP
    lines.push({
      label: consumption.description,
      description: null,
      quantity: consumption.quantity,
      unitPriceCents: priceCents ?? 0,
      vatRateBp,
      discountBp: consumption.discountBp && consumption.discountBp > 0 ? consumption.discountBp : null,
      productId: product?.id ?? null,
    })
    if (consumption.discountAmountCents) {
      lines.push({ label: `Remise — ${consumption.description}`, description: null, quantity: 1, unitPriceCents: -consumption.discountAmountCents, vatRateBp, discountBp: null, productId: null })
    }
    if (consumption.feesCents) {
      lines.push({ label: `Frais d’affranchissement — ${consumption.description}`, description: null, quantity: 1, unitPriceCents: consumption.feesCents, vatRateBp, discountBp: null, productId: null })
    }
  }
  return { lines, unpriced }
}

const monthWords = (period: string) =>
  new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-15T12:00:00Z`))

function invoiceCompany(client: InvoiceClient): CrmCompanyInput {
  const { siret, siren } = splitCompanyId(client.siret)
  return {
    name: client.name,
    siret,
    siren,
    vatNumber: client.vatNumber,
    email: client.email,
    phone: client.phone,
    addressLine1: client.addressLine1,
    addressLine2: client.addressLine2,
    postalCode: client.postalCode,
    city: client.city,
    country: client.country,
    customer: true,
  }
}

let invoicesRunning = false

/** Crée dans le CRM en ligne les factures brouillon des consommations prêtes (ADR 101). */
export async function pushApiInvoices(now: Date = new Date(), request?: CrmRequest): Promise<InvoicePushReport> {
  const report: InvoicePushReport = { created: 0, reused: 0, failed: 0, consumptions: 0 }
  if (invoicesRunning) return report
  invoicesRunning = true
  try {
    return await pushInvoicesOnce(now, request)
  } finally {
    invoicesRunning = false
  }
}

async function pushInvoicesOnce(now: Date, request?: CrmRequest): Promise<InvoicePushReport> {
  const report: InvoicePushReport = { created: 0, reused: 0, failed: 0, consumptions: 0 }
  const ready = await prepare(request)
  if ('skipped' in ready) return { ...report, skipped: ready.skipped }
  const { api, session, settings } = ready
  if (!settings.pushInvoices || !api.invoices) return { ...report, skipped: 'desactive' }
  if (!settings.enabledFlows.includes('consumptions')) return { ...report, skipped: 'flux-coupe' }
  const invoices = api.invoices

  const tenantId = currentTenantId()
  await syncConsumptions(now)
  const invoiceables = await readInvoiceables(tenantId, api.id)
  const cutoff = monthlyMailCutoff({ now, timeZone: invoiceables.timeZone, monthlyDay: invoiceables.monthlyDay })
  const plans = planDraftInvoices(invoiceables.consumptions, {
    timeZone: invoiceables.timeZone,
    cutoff,
    usedRefs: invoiceables.usedRefs,
  }).slice(0, PUSH_BATCH_SIZE)
  const today = toIsoDate(now, invoiceables.timeZone)
  const findProduct = productFinder(ready)

  for (const plan of plans) {
    const start = performance.now()
    const client = invoiceables.clients.get(plan.clientId)
    const what = `Facture ${plan.ref} (${client?.name ?? 'client inconnu'})`
    try {
      if (!client) throw new Error(`client ${plan.clientId} introuvable`)
      await assignBatch(tenantId, plan)
      let sent = await invoices.find(session, plan.ref)
      const reused = Boolean(sent)
      let unpriced = 0
      if (!sent) {
        const companyId = await resolveCompany(ready, client.linkedThirdpartyId, invoiceCompany(client))
        const products = new Map<string, CrmFoundProduct | undefined>()
        for (const consumption of plan.consumptions) {
          if (consumption.productRef && !products.has(consumption.productRef)) {
            products.set(consumption.productRef, await findProduct(consumption.productRef))
          }
        }
        const built = invoiceLines(plan, products)
        unpriced = built.unpriced
        sent = await invoices.createDraft(session, {
          reference: plan.ref,
          companyId,
          contactId: null,
          title: plan.perItem ? `Courrier — ${client.name}` : `Prestations de ${monthWords(plan.period)}`,
          issuedOn: today,
          validUntil: null,
          currency: 'EUR',
          publicNote: plan.perItem ? null : `Prestations de ${monthWords(plan.period)}`,
          privateNote: [
            `Facture brouillon créée par le site du centre (${plan.consumptions.length} consommation${plan.consumptions.length > 1 ? 's' : ''}${plan.perItem ? ', courrier facturé au pli' : ''}) : à relire et valider.`,
            unpriced > 0 ? `${unpriced} ligne${unpriced > 1 ? 's' : ''} sans prix connu du site (à 0) : à compléter.` : null,
          ]
            .filter(Boolean)
            .join('\n'),
          lines: built.lines,
        })
      }
      const marked = await markBatchSent(tenantId, plan.ref, { id: sent!.id, ref: sent!.ref })
      if (reused) report.reused += 1
      else report.created += 1
      report.consumptions += marked
      await journal(tenantId, api, 'consumptions', start, {
        operation: `Facture brouillon vers ${api.label}`,
        ok: true,
        statusCode: 200,
        message:
          `${what} ${reused ? 'déjà dans' : 'créée en brouillon dans'} ${api.label}${sent!.ref ? ` (${sent!.ref})` : ''} : ` +
          `${marked} consommation${marked > 1 ? 's' : ''} transmise${marked > 1 ? 's' : ''}.` +
          (unpriced ? ` ${unpriced} ligne${unpriced > 1 ? 's' : ''} sans prix, à compléter dans ${api.label}.` : ''),
      })
    } catch (error) {
      report.failed += 1
      await journal(tenantId, api, 'consumptions', start, {
        operation: endpointOf(error, `Facture brouillon vers ${api.label}`),
        ok: false,
        statusCode: statusOf(error),
        message: failureText(what, error, api.label, ' Les consommations restent prêtes.'),
      })
      if (error instanceof CrmCallError) return report
    }
  }
  return report
}

/* ------------------------------------------------------------------------ */
/* Lecture : tiers, contrats, produits, factures émises                     */
/* ------------------------------------------------------------------------ */

export type PullFlowReport = { read: number; changed: number; refused: number; complete: boolean }
export type ApiPullReport = { skipped?: 'desactive' | 'identifiants'; flows: Partial<Record<CrmPullFlow, PullFlowReport>> }

type Applied = { result: 'changed' | 'unchanged' | 'refused'; message: string }

const CHANGED = new Set(['cree', 'rapproche', 'modifie', 'retire'])

async function applyItem(api: CrmApiConnector, flow: CrmPullFlow, item: unknown, today: string): Promise<Applied> {
  if (flow === 'products') {
    const decision = readDolibarrProductEvent(productAsDolibarrEvent(item as CrmProductRecord))
    if (decision.kind === 'invalid') return { result: 'refused', message: decision.message }
    if (decision.kind === 'ignore') return { result: 'unchanged', message: decision.reason }
    const outcome = decision.kind === 'service' ? await applyDolibarrService(decision) : await applyDolibarrTariff(decision, today)
    return { result: outcome.result === 'refuse' ? 'refused' : CHANGED.has(outcome.result) ? 'changed' : 'unchanged', message: outcome.message }
  }
  const read = flow === 'third_parties' ? readThirdParty(item) : flow === 'contracts' ? readCrmContract(item) : readCrmInvoice(item)
  if (!read.ok) return { result: 'refused', message: read.message }
  const outcome =
    flow === 'third_parties'
      ? await receiveThirdParty(api.id, read.value as Parameters<typeof receiveThirdParty>[1])
      : flow === 'contracts'
        ? await receiveCrmContract(api.id, read.value as Parameters<typeof receiveCrmContract>[1])
        : await receiveCrmInvoice(api.id, read.value as Parameters<typeof receiveCrmInvoice>[1])
  return { result: outcome.result === 'refuse' ? 'refused' : CHANGED.has(outcome.result) ? 'changed' : 'unchanged', message: outcome.message }
}

const flowWords: Record<CrmPullFlow, string> = {
  third_parties: 'Tiers',
  contracts: 'Contrats',
  products: 'Produits',
  invoices: 'Factures émises',
}

let pullRunning = false

/** Relit dans le CRM en ligne les flux reçus ouverts à l'écran. Un passage à la fois. */
export async function pullApi(now: Date = new Date(), request?: CrmRequest): Promise<ApiPullReport> {
  if (pullRunning) return { flows: {} }
  pullRunning = true
  try {
    return await pullOnce(now, request)
  } finally {
    pullRunning = false
  }
}

async function pullOnce(runStartedAt: Date, request?: CrmRequest): Promise<ApiPullReport> {
  const ready = await prepare(request)
  if ('skipped' in ready) return { skipped: ready.skipped, flows: {} }
  const { api, session, settings } = ready
  const tenantId = currentTenantId()
  const tenant = await currentTenant()
  const today = todayIsoDate(tenant.timezone)
  const state: CrmSyncState = { ...(settings.syncState ?? {}) }
  const report: ApiPullReport = { flows: {} }
  const deadline = performance.now() + RUN_BUDGET_MS

  for (const flow of PULL_ORDER) {
    const puller = api.pull[flow]
    if (!puller || !settings.enabledFlows.includes(flow)) continue
    const flowReport: PullFlowReport = { read: 0, changed: 0, refused: 0, complete: false }
    report.flows[flow] = flowReport
    const start = performance.now()
    const refusals: string[] = []
    let failure: unknown
    let flowState = readFlowState(state, flow)

    for (let pages = 0; pages < MAX_PAGES_PER_FLOW && performance.now() < deadline; pages += 1) {
      const since = nextSince(flowState)
      let page
      try {
        page = await puller(session, { since, page: flowState.page })
      } catch (error) {
        failure = error
        break
      }
      for (const message of page.skipped ?? []) {
        flowReport.refused += 1
        refusals.push(message)
      }
      for (const item of page.items) {
        flowReport.read += 1
        try {
          const applied = await applyItem(api, flow, item, today)
          if (applied.result === 'changed') flowReport.changed += 1
          if (applied.result === 'refused') {
            flowReport.refused += 1
            refusals.push(applied.message)
          }
        } catch (error) {
          flowReport.refused += 1
          console.error(`${flowWords[flow]} reçus de ${api.label} :`, error)
          refusals.push('erreur du site sur une fiche')
        }
      }
      flowState = afterPage(flowState, { next: page.next, since, runStartedAt })
      state[flow] = flowState
      await saveCrmSyncState(state)
      if (!page.next) {
        flowReport.complete = true
        break
      }
    }

    // Une ligne au journal par flux et par passage qui a lu quelque chose, ou échoué.
    if (failure !== undefined || flowReport.read > 0 || flowReport.refused > 0) {
      const counts = `${flowReport.read} fiche${flowReport.read > 1 ? 's' : ''} lue${flowReport.read > 1 ? 's' : ''}, ${flowReport.changed} enregistrée${flowReport.changed > 1 ? 's' : ''}`
      const refused = refusals.length > 0 ? ` ; écartées : ${refusals.slice(0, 5).join(' / ')}${refusals.length > 5 ? ` (+${refusals.length - 5})` : ''}` : ''
      const rest = flowReport.complete || failure !== undefined ? '' : ' La suite au prochain passage.'
      await journal(tenantId, api, flow, start, {
        operation: failure !== undefined ? endpointOf(failure, `${flowWords[flow]} depuis ${api.label}`) : `${flowWords[flow]} depuis ${api.label}`,
        ok: failure === undefined && flowReport.refused === 0,
        statusCode: failure !== undefined ? statusOf(failure) : 200,
        message:
          failure !== undefined
            ? failureText(`${flowWords[flow]} depuis ${api.label}`, failure, api.label, ` (${counts}).`)
            : `${flowWords[flow]} depuis ${api.label} : ${counts}${refused}.${rest}`,
      })
    }
    if (failure instanceof CrmCallError) break
  }
  return report
}

/** Tout ce qu'un passage planifié fait pour un CRM en ligne : envois, puis lecture. */
export async function runCrmApiSync(now: Date = new Date()) {
  const quotes = await pushApiQuotes()
  const invoices = await pushApiInvoices(now)
  const pull = await pullApi(now)
  return { quotes, invoices, pull }
}
