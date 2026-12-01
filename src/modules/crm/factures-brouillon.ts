import { toIsoDate } from '../../lib/dates.ts'
import { dayTimestamp, splitCompanyId, toDolibarrHtml, type QuoteExtrafields } from '../facturation/devis-dolibarr.ts'
import { basisPointsToPercent, centsToDecimal } from '../facturation/propositions.ts'
import type { DolibarrClient } from './dolibarr-api.ts'
import type { ConsumptionNature } from './schema-consommations.ts'

/**
 * Les factures brouillon que le site crée dans Dolibarr pour les
 * consommations prêtes (ADR 101). Module sans base ni réseau : le regroupement
 * (`planDraftInvoices`) est une règle pure, l'envoi d'une facture
 * (`sendDraftInvoice`) n'appelle que le client Dolibarr qu'on lui donne.
 *
 * Le site ne fait qu'un **brouillon** : il ne le valide pas, ne lui donne pas
 * de numéro définitif, n'envoie rien au client. L'équipe relit et valide dans
 * Dolibarr.
 *
 * Regroupement (choix par défaut, à confirmer en recette) :
 * - **au mois** : une facture par client et par mois, toutes consommations
 *   confondues (courrier, réservations sans devis), une fois le mois parti —
 *   le jour d'envoi réglé du mois suivant (ADR 093) ;
 * - **au pli** (courrier d'un client au pli) : une facture par consommation,
 *   au passage suivant.
 *
 * Sans doublon : chaque facture porte une référence client stable, posée sur
 * les consommations avant l'appel (`crm_batch`). Un envoi interrompu retrouve
 * sa facture par cette référence au lieu d'en créer une seconde.
 */

/** Une consommation prête, telle que la facture en a besoin. */
export type InvoiceableConsumption = {
  id: string
  clientId: string
  nature: ConsumptionNature
  occurredAt: Date
  quantity: number
  productRef: string | null
  description: string
  unitPriceCents: number | null
  discountBp: number | null
  discountAmountCents: number | null
  vatRateBp: number | null
  feesCents: number | null
  details: Record<string, unknown>
  /** Référence de la facture qu'un passage précédent lui a donnée. */
  crmBatch: string | null
}

export type DraftInvoicePlan = {
  /** Référence client de la facture dans Dolibarr. */
  ref: string
  clientId: string
  /** Mois des consommations, `AAAA-MM`, dans le calendrier du centre. */
  period: string
  /** Facture d'un seul pli, pour un client au pli. */
  perItem: boolean
  consumptions: InvoiceableConsumption[]
  /** Consommations sans référence encore : à marquer avant l'appel. */
  unassignedIds: string[]
}

/** Le courrier d'un client au pli : sa consommation fait sa propre facture. */
export function isPerItem(consumption: Pick<InvoiceableConsumption, 'nature' | 'details'>): boolean {
  return consumption.nature !== 'booking' && consumption.details.facturation === 'per_item'
}

/** Huit caractères d'un UUID v7, pris dans sa partie aléatoire. */
const shortId = (id: string): string => id.replace(/-/g, '').slice(-8).toUpperCase()

/** `CONSO-<client>-AAAA-MM`, puis `-2`, `-3`… pour ce qui arrive après la première facture du mois. */
export function monthlyInvoiceRef(clientId: string, period: string, rank = 1): string {
  return `CONSO-${shortId(clientId)}-${period}${rank > 1 ? `-${rank}` : ''}`
}

/** `CONSO-<client>-AAAA-MM-P<consommation>` : la facture d'un pli. */
export function perItemInvoiceRef(clientId: string, period: string, consumptionId: string): string {
  return `CONSO-${shortId(clientId)}-${period}-P${shortId(consumptionId)}`
}

/**
 * Les factures à créer dans ce passage, de la plus ancienne à la plus récente.
 *
 * - Une consommation qui porte déjà une référence la garde : sa facture est
 *   peut-être déjà dans Dolibarr (envoi interrompu).
 * - Au pli : une facture par consommation, tout de suite.
 * - Au mois : les consommations d'avant `cutoff` (le début du mois parti au
 *   jour d'envoi réglé, ADR 093), une facture par client et par mois. Une
 *   consommation arrivée après la première facture de son mois en fait une
 *   seconde (`-2`) : la première a pu être validée entre-temps.
 */
export function planDraftInvoices(
  consumptions: readonly InvoiceableConsumption[],
  options: { timeZone: string; cutoff: Date; usedRefs: ReadonlySet<string> },
): DraftInvoicePlan[] {
  const periodOf = (consumption: InvoiceableConsumption) => toIsoDate(consumption.occurredAt, options.timeZone).slice(0, 7)
  const plans = new Map<string, DraftInvoicePlan>()
  const taken = new Set(options.usedRefs)

  const add = (ref: string, consumption: InvoiceableConsumption, perItem: boolean) => {
    let plan = plans.get(ref)
    if (!plan) {
      plan = { ref, clientId: consumption.clientId, period: periodOf(consumption), perItem, consumptions: [], unassignedIds: [] }
      plans.set(ref, plan)
      taken.add(ref)
    }
    plan.consumptions.push(consumption)
    if (!consumption.crmBatch) plan.unassignedIds.push(consumption.id)
  }

  const sorted = [...consumptions].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id))
  for (const consumption of sorted) {
    if (consumption.crmBatch) add(consumption.crmBatch, consumption, isPerItem(consumption))
  }

  const monthly = new Map<string, string>()
  for (const consumption of sorted) {
    if (consumption.crmBatch) continue
    const period = periodOf(consumption)
    if (isPerItem(consumption)) {
      add(perItemInvoiceRef(consumption.clientId, period, consumption.id), consumption, true)
      continue
    }
    if (consumption.occurredAt >= options.cutoff) continue
    const key = `${consumption.clientId}|${period}`
    let ref = monthly.get(key)
    if (!ref) {
      let rank = 1
      while (taken.has(monthlyInvoiceRef(consumption.clientId, period, rank))) rank += 1
      ref = monthlyInvoiceRef(consumption.clientId, period, rank)
      monthly.set(key, ref)
    }
    add(ref, consumption, false)
  }

  return [...plans.values()].sort((a, b) => a.period.localeCompare(b.period) || a.ref.localeCompare(b.ref))
}

/* ------------------------------------------------------------------------ */
/* Le corps de la facture                                                   */
/* ------------------------------------------------------------------------ */

/**
 * TVA d'une ligne dont ni la consommation ni le produit Dolibarr ne donnent le
 * taux : le taux normal français. À relire dans le brouillon.
 */
export const DEFAULT_VAT_BP = 2000

/** Ce que le site a trouvé dans Dolibarr pour une référence de produit. */
export type FoundProduct = { id: string; price?: { priceCents: number; vatRateBp: number } }

export type InvoiceLineBody = Record<string, string | number>

const vatText = (bp: number) => (bp / 100).toFixed(3)

/**
 * Une ligne par consommation, libellée comme elle (choix par défaut). Le prix
 * est celui de la consommation (devis figé d'une réservation), sinon celui du
 * produit Dolibarr de même référence, sinon 0 : le brouillon le dit, l'équipe
 * le complète. Les frais d'affranchissement font une ligne à part, et une
 * remise en montant une ligne négative, comme pour les devis (ADR 073).
 */
export function buildInvoiceLines(
  consumptions: readonly InvoiceableConsumption[],
  products: ReadonlyMap<string, FoundProduct | undefined>,
): { lines: InvoiceLineBody[]; unpriced: number } {
  const lines: InvoiceLineBody[] = []
  let unpriced = 0
  for (const consumption of consumptions) {
    const product = consumption.productRef ? products.get(consumption.productRef) : undefined
    const priceCents = consumption.unitPriceCents ?? product?.price?.priceCents ?? null
    if (priceCents === null) unpriced += 1
    const vat = vatText(consumption.vatRateBp ?? product?.price?.vatRateBp ?? DEFAULT_VAT_BP)
    const line: InvoiceLineBody = {
      product_type: '1',
      qty: consumption.quantity,
      subprice: centsToDecimal(priceCents ?? 0),
      tva_tx: vat,
      desc: toDolibarrHtml(consumption.description),
    }
    if (product) {
      line.fk_product = product.id
      line.label = consumption.description
    }
    if (consumption.discountBp !== null && consumption.discountBp > 0) line.remise_percent = basisPointsToPercent(consumption.discountBp)
    lines.push(line)
    if (consumption.discountAmountCents) {
      lines.push({
        product_type: '1',
        qty: 1,
        subprice: centsToDecimal(-consumption.discountAmountCents),
        tva_tx: vat,
        desc: toDolibarrHtml(`Remise — ${consumption.description}`),
      })
    }
    if (consumption.feesCents) {
      lines.push({
        product_type: '1',
        qty: 1,
        subprice: centsToDecimal(consumption.feesCents),
        tva_tx: vat,
        desc: toDolibarrHtml(`Frais d’affranchissement — ${consumption.description}`),
      })
    }
  }
  return { lines, unpriced }
}

const monthWords = (period: string) =>
  new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-15T12:00:00Z`))

/** Le corps de `POST /invoices` : une facture client (`type` 0), brouillon. */
export function buildInvoiceBody(
  plan: DraftInvoicePlan,
  context: { socid: string; lines: InvoiceLineBody[]; unpriced: number; today: string },
): Record<string, unknown> {
  const notes = [
    `Facture brouillon créée par le site du centre (${plan.consumptions.length} consommation${plan.consumptions.length > 1 ? 's' : ''}${plan.perItem ? ', courrier facturé au pli' : ''}) : à relire et valider.`,
    context.unpriced > 0
      ? `${context.unpriced} ligne${context.unpriced > 1 ? 's' : ''} sans prix connu du site (à 0) : à compléter.`
      : null,
  ].filter(Boolean)
  return {
    socid: context.socid,
    type: '0',
    date: dayTimestamp(context.today),
    ref_client: plan.ref,
    ...(plan.perItem ? {} : { note_public: `Prestations de ${monthWords(plan.period)}` }),
    note_private: notes.join('\n'),
    lines: context.lines,
  }
}

/** Le client du site, tel que la recherche ou la création de son tiers en a besoin. */
export type InvoiceClient = {
  name: string
  siret: string | null
  vatNumber: string | null
  email: string | null
  phone: string | null
  addressLine1: string | null
  addressLine2: string | null
  postalCode: string | null
  city: string | null
  country: string
  /** Tiers reçu de Dolibarr (`crm_links`, ADR 066), s'il y en a un. */
  linkedThirdpartyId: string | null
}

/** Le corps de `POST /thirdparties` pour un client facturé : un client (`client` = 1), pas un prospect. */
export function buildClientThirdpartyBody(client: InvoiceClient, extrafields: QuoteExtrafields = {}): Record<string, unknown> {
  const { siret, siren } = splitCompanyId(client.siret)
  const street = [client.addressLine1, client.addressLine2].filter(Boolean).join('\n')
  return {
    name: client.name,
    client: '1',
    code_client: 'auto',
    status: '1',
    ...(client.email ? { email: client.email } : {}),
    ...(client.phone ? { phone: client.phone } : {}),
    ...(street ? { address: street } : {}),
    ...(client.postalCode ? { zip: client.postalCode } : {}),
    ...(client.city ? { town: client.city } : {}),
    country_code: client.country,
    ...(siret ? { idprof2: siret } : {}),
    ...(siren ? { idprof1: siren } : {}),
    ...(client.vatNumber ? { tva_intra: client.vatNumber } : {}),
    ...(Object.keys(extrafields).length > 0 ? { array_options: extrafields } : {}),
  }
}

export type SentInvoice = {
  dolibarrId: string
  dolibarrRef: string | null
  /** La facture existait déjà (envoi interrompu puis rejoué) : rien n'a été recréé. */
  reused: boolean
  unpriced: number
}

/**
 * Crée la facture brouillon d'un regroupement, ou retrouve celle qu'un envoi
 * interrompu a déjà créée (même référence client). Le tiers : celui reçu de
 * Dolibarr, sinon la même recherche que pour les devis (SIRET, SIREN,
 * adresse), sinon il est créé. Toute erreur remonte : les consommations
 * restent prêtes.
 */
export async function sendDraftInvoice(
  dolibarr: DolibarrClient,
  plan: DraftInvoicePlan,
  context: { client: InvoiceClient; today: string; thirdpartyExtrafields?: QuoteExtrafields },
): Promise<SentInvoice> {
  const existing = await dolibarr.findInvoiceByClientRef(plan.ref)
  if (existing) return { dolibarrId: existing.id, dolibarrRef: existing.ref, reused: true, unpriced: 0 }

  const { client } = context
  const { siret, siren } = splitCompanyId(client.siret)
  const socid =
    client.linkedThirdpartyId ||
    (await dolibarr.findThirdparty({ siret, siren, email: client.email })) ||
    (await dolibarr.createThirdparty(buildClientThirdpartyBody(client, context.thirdpartyExtrafields)))

  // Chaque référence de produit n'est cherchée qu'une fois ; son prix, seulement s'il manque.
  const products = new Map<string, FoundProduct | undefined>()
  for (const consumption of plan.consumptions) {
    const ref = consumption.productRef
    if (!ref || products.has(ref)) continue
    const id = await dolibarr.findProductId(ref)
    if (!id) {
      products.set(ref, undefined)
      continue
    }
    const needsPrice = plan.consumptions.some((other) => other.productRef === ref && other.unitPriceCents === null)
    products.set(ref, { id, price: needsPrice ? await dolibarr.productPrice(id) : undefined })
  }

  const { lines, unpriced } = buildInvoiceLines(plan.consumptions, products)
  const dolibarrId = await dolibarr.createInvoice(buildInvoiceBody(plan, { socid, lines, unpriced, today: context.today }))
  const dolibarrRef = await dolibarr.invoiceRef(dolibarrId).catch(() => null)
  return { dolibarrId, dolibarrRef, reused: false, unpriced }
}
