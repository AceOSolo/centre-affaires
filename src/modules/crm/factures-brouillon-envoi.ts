import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { withTenant } from '../../db/index.ts'
import { tenants } from '../../db/tenants.ts'
import { toIsoDate } from '../../lib/dates.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { clients } from '../clients/schema.ts'
import { loadMailBillingSettings } from '../courrier/facturation.ts'
import { monthlyMailCutoff } from '../courrier/facturation-regles.ts'
import { splitExtrafieldSettings } from '../facturation/devis-dolibarr.ts'
import { JSON_MARK } from '../facturation/devis-dolibarr-envoi.ts'
import { CrmCallError, guardedRequest, type CrmRequest } from './adresse.ts'
import type { CrmConnectorId } from './connecteurs.ts'
import { syncConsumptions } from './consommations-queries.ts'
import { DolibarrApiError, dolibarrClient } from './dolibarr-api.ts'
import {
  planDraftInvoices,
  sendDraftInvoice,
  type DraftInvoicePlan,
  type InvoiceableConsumption,
  type InvoiceClient,
} from './factures-brouillon.ts'
import { crmInvoicePushSettings, crmOutboundCredentials, recordCrmExchange } from './queries.ts'
import { crmConsumptions } from './schema-consommations.ts'
import { crmLinks } from './schema-liens.ts'

/**
 * Le site crée dans Dolibarr les factures brouillon des consommations prêtes
 * (ADR 101), quand la direction l'a voulu (Réglages > Connexion au CRM).
 *
 * Un passage : met le registre à jour (`syncConsumptions`), regroupe les
 * consommations prêtes (`planDraftInvoices`), pose sur chacune la référence de
 * sa facture, crée la facture (ou retrouve celle d'un envoi interrompu), puis
 * marque ses consommations « transmises » — même effet que
 * `POST /api/dolibarr/consommations/{id}/transmis`. Chaque facture fait une
 * ligne au journal des échanges.
 *
 * Déclenché après les gestes du courrier qui font une consommation (`after()`)
 * et chaque jour par `POST /api/maintenance/factures-dolibarr`.
 */

export type InvoicePushReport = {
  /** Pourquoi rien n'est parti, le cas échéant. */
  skipped?: 'desactive' | 'flux-coupe' | 'identifiants'
  /** Factures créées dans ce passage. */
  created: number
  /** Factures retrouvées dans Dolibarr (envoi interrompu repris). */
  reused: number
  failed: number
  /** Consommations marquées transmises. */
  consumptions: number
}

/** Factures par passage, au plus : un passage tient dans la durée d'une tâche planifiée. */
const BATCH_SIZE = 50
/** Consommations prêtes relues par passage, au plus. */
const READ_LIMIT = 2000

let running = false
let again = false

/** Un seul passage à la fois dans ce processus ; une demande pendant un passage en demande un second. */
export async function pushConsumptionInvoices(request: CrmRequest = guardedRequest()): Promise<InvoicePushReport> {
  if (running) {
    again = true
    return { created: 0, reused: 0, failed: 0, consumptions: 0 }
  }
  running = true
  const total: InvoicePushReport = { created: 0, reused: 0, failed: 0, consumptions: 0 }
  try {
    do {
      again = false
      const report = await pushOnce(request, new Date())
      total.created += report.created
      total.reused += report.reused
      total.failed += report.failed
      total.consumptions += report.consumptions
      if (report.skipped) total.skipped = report.skipped
    } while (again)
  } finally {
    running = false
  }
  return total
}

/**
 * À appeler dans `after()` d'un geste qui fait une consommation (pli
 * enregistré, numérisation, réexpédition). Ne lève jamais : une facture qui
 * n'est pas partie le fera au passage suivant.
 */
export async function sendConsumptionInvoicesToDolibarr(): Promise<void> {
  try {
    await pushConsumptionInvoices()
  } catch (error) {
    console.error('Factures brouillon dans Dolibarr :', error)
  }
}

export type Invoiceables = {
  timeZone: string
  monthlyDay: number
  consumptions: InvoiceableConsumption[]
  clients: Map<string, InvoiceClient>
  usedRefs: Set<string>
}

/** Consommations prêtes et leurs clients ; `linkedThirdpartyId` : l'entreprise reçue de ce CRM-ci. */
export async function readInvoiceables(tenantId: string, connector: CrmConnectorId = 'dolibarr'): Promise<Invoiceables> {
  const billing = await loadMailBillingSettings()
  return withTenant(tenantId, async (tx) => {
    const [tenant] = await tx.select({ timeZone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId))
    if (!tenant) throw new Error('Centre introuvable.')
    const rows = await tx
      .select({
        id: crmConsumptions.id,
        clientId: crmConsumptions.clientId,
        nature: crmConsumptions.nature,
        occurredAt: crmConsumptions.occurredAt,
        quantity: crmConsumptions.quantity,
        productRef: crmConsumptions.productRef,
        description: crmConsumptions.description,
        unitPriceCents: crmConsumptions.unitPriceCents,
        discountBp: crmConsumptions.discountBp,
        discountAmountCents: crmConsumptions.discountAmountCents,
        vatRateBp: crmConsumptions.vatRateBp,
        feesCents: crmConsumptions.feesCents,
        details: crmConsumptions.details,
        crmBatch: crmConsumptions.crmBatch,
      })
      .from(crmConsumptions)
      .where(and(eq(crmConsumptions.tenantId, tenantId), eq(crmConsumptions.status, 'ready')))
      .orderBy(crmConsumptions.occurredAt)
      .limit(READ_LIMIT)
    const clientIds = [...new Set(rows.map((row) => row.clientId))]
    if (clientIds.length === 0) {
      return { timeZone: tenant.timeZone, monthlyDay: billing.monthlyDay, consumptions: [], clients: new Map(), usedRefs: new Set() }
    }
    const clientRows = await tx
      .select({
        id: clients.id,
        name: clients.name,
        siret: clients.siret,
        vatNumber: clients.vatNumber,
        email: clients.email,
        phone: clients.phone,
        addressLine1: clients.addressLine1,
        addressLine2: clients.addressLine2,
        postalCode: clients.postalCode,
        city: clients.city,
        country: clients.country,
        linkedThirdpartyId: crmLinks.externalId,
      })
      .from(clients)
      .leftJoin(
        crmLinks,
        and(
          eq(crmLinks.tenantId, clients.tenantId),
          eq(crmLinks.connector, connector),
          eq(crmLinks.entity, 'client'),
          eq(crmLinks.localId, clients.id),
          isNull(crmLinks.removedAt),
        ),
      )
      .where(and(eq(clients.tenantId, tenantId), inArray(clients.id, clientIds)))
    const used = await tx
      .selectDistinct({ ref: crmConsumptions.crmBatch })
      .from(crmConsumptions)
      .where(
        and(
          eq(crmConsumptions.tenantId, tenantId),
          inArray(crmConsumptions.clientId, clientIds),
          isNotNull(crmConsumptions.crmBatch),
        ),
      )
    return {
      timeZone: tenant.timeZone,
      monthlyDay: billing.monthlyDay,
      consumptions: rows,
      clients: new Map(clientRows.map(({ id, ...client }) => [id, client])),
      usedRefs: new Set(used.map((row) => row.ref).filter((ref): ref is string => Boolean(ref))),
    }
  })
}

/** Pose la référence de la facture sur ses consommations, avant l'appel. */
export async function assignBatch(tenantId: string, plan: DraftInvoicePlan): Promise<void> {
  if (plan.unassignedIds.length === 0) return
  await withTenant(tenantId, (tx) =>
    tx
      .update(crmConsumptions)
      .set({ crmBatch: plan.ref })
      .where(
        and(
          eq(crmConsumptions.tenantId, tenantId),
          inArray(crmConsumptions.id, plan.unassignedIds),
          eq(crmConsumptions.status, 'ready'),
          isNull(crmConsumptions.crmBatch),
        ),
      ),
  )
}

/** Les consommations de la facture passent « transmises » ; une annulée entre-temps ne bouge pas. */
export async function markBatchSent(tenantId: string, ref: string, crm: { id: string; ref: string | null }): Promise<number> {
  const [result] = (await withTenant(tenantId, (tx) =>
    tx
      .update(crmConsumptions)
      .set({ status: 'sent', crmId: crm.id, crmRef: crm.ref })
      .where(and(eq(crmConsumptions.tenantId, tenantId), eq(crmConsumptions.crmBatch, ref), eq(crmConsumptions.status, 'ready'))),
  )) as unknown as [{ affectedRows?: number }]
  return Number(result?.affectedRows ?? 0)
}

async function pushOnce(request: CrmRequest, now: Date): Promise<InvoicePushReport> {
  const report: InvoicePushReport = { created: 0, reused: 0, failed: 0, consumptions: 0 }
  const settings = await crmInvoicePushSettings()
  if (!settings?.enabled) return { ...report, skipped: 'desactive' }
  if (!settings.flowEnabled) return { ...report, skipped: 'flux-coupe' }
  if (settings.connector !== 'dolibarr') {
    // CRM en ligne (ADR 102) : même registre, même regroupement, son connecteur.
    const { pushApiInvoices } = await import('./api/synchro.ts')
    return pushApiInvoices(now)
  }
  const credentials = await crmOutboundCredentials()
  if (!credentials?.baseUrl || !credentials.key) return { ...report, skipped: 'identifiants' }

  const tenantId = currentTenantId()
  await syncConsumptions(now)
  const invoiceables = await readInvoiceables(tenantId)
  const cutoff = monthlyMailCutoff({ now, timeZone: invoiceables.timeZone, monthlyDay: invoiceables.monthlyDay })
  const plans = planDraftInvoices(invoiceables.consumptions, {
    timeZone: invoiceables.timeZone,
    cutoff,
    usedRefs: invoiceables.usedRefs,
  }).slice(0, BATCH_SIZE)
  if (plans.length === 0) return report

  const dolibarr = dolibarrClient({ baseUrl: credentials.baseUrl, key: credentials.key, request })
  const thirdpartyExtrafields = splitExtrafieldSettings(settings.quoteExtrafields).thirdparty
  const today = toIsoDate(now, invoiceables.timeZone)

  for (const plan of plans) {
    const start = performance.now()
    const client = invoiceables.clients.get(plan.clientId)
    const what = `Facture ${plan.ref} (${client?.name ?? 'client inconnu'})`
    const journal = (entry: { ok: boolean; message: string; statusCode: number | null; operation?: string }) =>
      recordCrmExchange(tenantId, {
        connector: 'dolibarr',
        direction: 'outbound',
        flow: 'consumptions',
        operation: entry.operation ?? 'POST /invoices',
        statusCode: entry.statusCode,
        ok: entry.ok,
        message: entry.message,
        credential: null,
        durationMs: performance.now() - start,
      })
    try {
      if (!client) throw new Error(`client ${plan.clientId} introuvable`)
      await assignBatch(tenantId, plan)
      const sent = await sendDraftInvoice(dolibarr, plan, { client, today, thirdpartyExtrafields })
      const marked = await markBatchSent(tenantId, plan.ref, { id: sent.dolibarrId, ref: sent.dolibarrRef })
      if (sent.reused) report.reused += 1
      else report.created += 1
      report.consumptions += marked
      await journal({
        ok: true,
        statusCode: 200,
        message:
          `${what} ${sent.reused ? 'déjà dans' : 'créée en brouillon dans'} Dolibarr` +
          `${sent.dolibarrRef ? ` (${sent.dolibarrRef})` : ''} : ${marked} consommation${marked > 1 ? 's' : ''} transmise${marked > 1 ? 's' : ''}.` +
          (sent.unpriced ? ` ${sent.unpriced} ligne${sent.unpriced > 1 ? 's' : ''} sans prix, à compléter dans Dolibarr.` : ''),
      })
    } catch (error) {
      report.failed += 1
      const known = error instanceof DolibarrApiError || error instanceof CrmCallError
      if (!known) console.error('Facture brouillon dans Dolibarr :', error)
      const refused = error instanceof DolibarrApiError ? error : null
      const body = refused && refused.sent !== undefined ? JSON.stringify(refused.sent) : null
      await journal({
        ok: false,
        statusCode: refused?.status ?? null,
        operation: refused?.endpoint ?? undefined,
        message: known
          ? `${what} : ${error.message} Les consommations restent prêtes.${body ? `${JSON_MARK}${body}` : ''}`
          : `${what} : erreur du site. Les consommations restent prêtes.`,
      })
      // Dolibarr injoignable : inutile d'essayer les suivantes, le prochain passage s'en chargera.
      if (error instanceof CrmCallError) return report
    }
  }
  return report
}
