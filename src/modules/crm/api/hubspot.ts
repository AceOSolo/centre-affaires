import {
  basisPointsToPercent,
  centsToDecimal,
  callCrm,
  CrmApiError,
  crmFailureMessage,
  decimalToCents,
  expectCrm,
  idText,
  lineTotalCents,
  percentToBasisPoints,
  SAFE_SEARCH_VALUE,
  textOrNull,
  type CrmApiConnector,
  type CrmApiSession,
  type CrmCall,
  type CrmDocumentInput,
  type CrmDocumentRef,
  type CrmLineInput,
  type CrmProductRecord,
  type CrmPullPage,
  type CrmPullQuery,
  type CrmQuoteOutcome,
  type CrmSiteBody,
} from './commun.ts'

/**
 * HubSpot (ADR 102) : le site appelle l'API CRM v3 de HubSpot avec une clé de
 * service (ou le jeton d'une application privée créée avant le 26/10/2026),
 * envoyée en `Authorization: Bearer`.
 *
 * **Les devis deviennent des transactions.** L'objet « Devis » (Quote) de
 * HubSpot exige un modèle de devis, une signature et Sales Hub payant ; la
 * transaction (deal) existe dans tous les comptes, gratuits compris, et c'est
 * là que l'équipe suit ses ventes. Un devis du site = une transaction :
 * - nom (`dealname`) qui contient la référence du site (`DV-2026-0001`), ce
 *   qui la rend retrouvable par `find` et un envoi rejoué sans doublon ;
 * - montant HT, devise, date de fin de validité en date de clôture prévue ;
 * - ses lignes (line items) créées **avant** elle, puis rattachées dans la même
 *   requête que l'entreprise et le contact : la transaction naît complète ou
 *   pas du tout (une ligne orpheline, en cas d'échec, est sans effet) ;
 * - issue = étape du pipeline : on lit les étapes pour savoir lesquelles sont
 *   « fermées gagnées » (probabilité 1) ou « fermées perdues » (probabilité 0),
 *   plutôt que de supposer `closedwon` / `closedlost`, qu'un compte renomme.
 *
 * **Factures brouillon** : l'objet Facture de HubSpot se crée par l'API en
 * brouillon (`hs_invoice_status` = `draft`), la référence du site dans le
 * numéro de bon de commande (`hs_purchase_order_number`), cherchable à
 * l'identique. Le site ne la passe jamais en `open` : l'équipe la finalise dans
 * HubSpot (ADR 101).
 *
 * **Lecture** : entreprises (avec leurs contacts), produits, factures émises,
 * par la recherche (`POST /crm/v3/objects/{objet}/search`), filtrée sur
 * `hs_lastmodifieddate` et parcourue par identifiant croissant (`hs_object_id`
 * > dernier lu) plutôt que par le curseur `after` : la recherche de HubSpot
 * s'arrête à 10 000 résultats par requête, le parcours par identifiant n'a pas
 * de plafond et ne saute rien si une fiche change pendant la lecture. HubSpot
 * n'a pas de contrats : pas de flux « Contrats ».
 *
 * Pages de 50 : `guardedRequest` lit 64 Kio de réponse au plus.
 */

const LABEL = 'HubSpot'
const API = 'https://api.hubapi.com'
const PAGE_SIZE = 50
/** Contacts relus par appel groupé : une réponse sous 64 Kio. */
const CONTACT_BATCH = 50
/** Au-delà, les contacts de l'entreprise ne sont pas envoyés (le site garderait une liste tronquée). */
const MAX_CONTACTS = 200

/* Types d'association définis par HubSpot (guide des associations v4). */
const ASSOC = {
  contactToCompanyPrimary: 1,
  dealToContact: 3,
  dealToCompanyPrimary: 5,
  dealToLineItem: 19,
  invoiceToContact: 177,
  invoiceToCompany: 179,
  invoiceToLineItem: 409,
} as const

/* ------------------------------------------------------------------------ */
/* Identifiants                                                             */
/* ------------------------------------------------------------------------ */

function token(session: CrmApiSession): string {
  const value = session.credentials.accessToken?.trim()
  if (!value) throw new CrmApiError('Clé HubSpot absente : la saisir dans Réglages > Connexion au CRM.')
  return value
}

/** Le pipeline des transactions : `default` sauf réglage. */
function pipelineId(session: CrmApiSession): string {
  const value = session.credentials.pipelineId?.trim() || 'default'
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new CrmApiError(`Pipeline HubSpot « ${value.slice(0, 40)} » : attendu son identifiant (default, ou des chiffres).`)
  }
  return value
}

/** Nom interne de la propriété d'entreprise qui porte le SIRET, s'il est réglé. */
function siretProperty(session: CrmApiSession): string | null {
  const value = session.credentials.siretProperty?.trim()
  if (!value) return null
  if (!/^[a-z][a-z0-9_]{0,99}$/.test(value)) {
    throw new CrmApiError(
      `Propriété SIRET « ${value.slice(0, 40)} » : attendu le nom interne de la propriété (minuscules, chiffres, _), comme siret.`,
    )
  }
  return value
}

/* ------------------------------------------------------------------------ */
/* Appels                                                                   */
/* ------------------------------------------------------------------------ */

function call(session: CrmApiSession, method: CrmCall['method'], path: string, json?: unknown): CrmCall {
  return { method, url: `${API}${path}`, headers: { authorization: `Bearer ${token(session)}` }, json }
}

async function hs(
  session: CrmApiSession,
  method: CrmCall['method'],
  path: string,
  what: string,
  json?: unknown,
  options: { notFoundIsEmpty?: boolean } = {},
): Promise<unknown> {
  return expectCrm(session, call(session, method, path, json), what, LABEL, options)
}

type HsObject = { id: string; properties: Record<string, unknown>; archived: boolean }
type HsFilter = { propertyName: string; operator: string; value?: string }

function readObject(value: unknown): HsObject | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as { id?: unknown; properties?: unknown; archived?: unknown }
  const id = idText(record.id)
  if (!id) return undefined
  const properties = record.properties && typeof record.properties === 'object' ? (record.properties as Record<string, unknown>) : {}
  return { id, properties, archived: record.archived === true }
}

function readResults(body: unknown): { results: HsObject[]; more: boolean } {
  const record = (body && typeof body === 'object' ? body : {}) as { results?: unknown; paging?: { next?: { after?: unknown } } }
  const results = Array.isArray(record.results) ? record.results.map(readObject).filter((o): o is HsObject => Boolean(o)) : []
  return { results, more: Boolean(record.paging?.next?.after) }
}

async function search(
  session: CrmApiSession,
  object: string,
  body: { filterGroups: { filters: HsFilter[] }[]; properties: string[]; limit: number; sorts?: unknown[] },
  what: string,
): Promise<{ results: HsObject[]; more: boolean }> {
  return readResults(await hs(session, 'POST', `/crm/v3/objects/${object}/search`, what, body))
}

/** Le premier résultat d'une recherche sur une propriété, les plus anciens d'abord. */
async function searchOne(
  session: CrmApiSession,
  object: string,
  filterGroups: { filters: HsFilter[] }[],
  properties: string[],
  what: string,
  accept: (found: HsObject) => boolean = () => true,
): Promise<HsObject | undefined> {
  const { results } = await search(
    session,
    object,
    { filterGroups, properties, limit: 20, sorts: [{ propertyName: 'hs_object_id', direction: 'ASCENDING' }] },
    what,
  )
  return results.find(accept)
}

const eq = (propertyName: string, value: string): { filters: HsFilter[] } => ({ filters: [{ propertyName, operator: 'EQ', value }] })

function createdId(body: unknown, what: string): string {
  const id = readObject(body)?.id
  if (!id) throw new CrmApiError(`HubSpot n’a pas rendu l’identifiant ${what} créé.`)
  return id
}

type Association = { to: { id: string }; types: { associationCategory: 'HUBSPOT_DEFINED'; associationTypeId: number }[] }
const association = (id: string, typeId: number): Association => ({
  to: { id },
  types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: typeId }],
})

/* ------------------------------------------------------------------------ */
/* Textes                                                                   */
/* ------------------------------------------------------------------------ */

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')
const normalized = (value: unknown): string => text(value).replace(/\s+/g, ' ').toLocaleLowerCase('fr-FR')

/** La référence du site, entière : `DV-2026-0001` n'est pas dans `DV-2026-00012`. */
function containsReference(value: unknown, reference: string): boolean {
  const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\p{L}\\p{N}_-])${escaped}($|[^\\p{L}\\p{N}_-])`, 'iu').test(text(value))
}

/** Messageries grand public : leur domaine ne désigne pas une entreprise. */
const PUBLIC_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.fr', 'hotmail.com', 'hotmail.fr', 'outlook.com', 'outlook.fr',
  'live.com', 'live.fr', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr',
  'neuf.fr', 'bbox.fr', 'laposte.net', 'gmx.fr', 'gmx.com', 'protonmail.com', 'proton.me',
])

/** Le domaine d'une adresse professionnelle (`atelier-martin.fr`), nul pour une messagerie grand public. */
function companyDomain(email: string | null): string | null {
  const domain = email?.trim().toLowerCase().split('@')[1]
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) || PUBLIC_MAIL_DOMAINS.has(domain)) return null
  return domain
}

/** Le pays d'une entreprise HubSpot est un texte libre (« France ») : son code ISO, par les noms français et anglais. */
let countryIndex: Map<string, string> | undefined
const plain = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]/g, '')

function countryCode(value: unknown): string | null {
  const raw = text(value)
  if (!raw) return null
  if (!countryIndex) {
    countryIndex = new Map()
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    const names = ['fr', 'en'].map((locale) => new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' }))
    for (const a of letters) {
      for (const b of letters) {
        const code = `${a}${b}`
        if (code === 'ZZ') continue
        for (const display of names) {
          let name: string | undefined
          try {
            name = display.of(code)
          } catch {
            name = undefined
          }
          if (name) {
            countryIndex.set(code.toLowerCase(), code)
            if (!countryIndex.has(plain(name))) countryIndex.set(plain(name), code)
          }
        }
      }
    }
    for (const [alias, code] of [['uk', 'GB'], ['usa', 'US'], ['angleterre', 'GB'], ['etatsunis', 'US']] as const) {
      countryIndex.set(alias, code)
    }
  }
  return countryIndex.get(plain(raw)) ?? null
}

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['fr'], { type: 'region' }).of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

/** Jour du centre (`AAAA-MM-JJ`) d'une date de HubSpot : instant ISO ou millisecondes, lu à l'heure de Paris. */
function dayOf(value: unknown): string | null {
  const raw = text(value)
  if (!raw) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  const date = new Date(/^\d{10,15}$/.test(raw) ? Number(raw) : raw)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

/* ------------------------------------------------------------------------ */
/* Lecture paginée                                                          */
/* ------------------------------------------------------------------------ */

/**
 * La recherche d'une page : ce qui a changé depuis `since`, par identifiant
 * croissant au-delà du dernier lu (`page`).
 */
function pageSearch(query: CrmPullQuery, properties: string[]) {
  const filters: HsFilter[] = []
  if (query.since) filters.push({ propertyName: 'hs_lastmodifieddate', operator: 'GTE', value: String(query.since.getTime()) })
  if (query.page !== null) {
    if (!/^\d{1,20}$/.test(query.page)) throw new CrmApiError('Lecture de HubSpot : page suivante illisible, la lecture reprendra du début.')
    filters.push({ propertyName: 'hs_object_id', operator: 'GT', value: query.page })
  }
  return {
    filterGroups: filters.length ? [{ filters }] : [],
    sorts: [{ propertyName: 'hs_object_id', direction: 'ASCENDING' }],
    properties,
    limit: PAGE_SIZE,
  }
}

const nextOf = (page: { results: HsObject[]; more: boolean }): string | null => (page.more && page.results.length ? page.results.at(-1)!.id : null)

/** Les associations de plusieurs fiches (`POST /crm/v4/associations/{de}/{vers}/batch/read`). */
async function associations(
  session: CrmApiSession,
  from: string,
  to: string,
  ids: readonly string[],
  what: string,
): Promise<Map<string, { ids: string[]; complete: boolean }>> {
  const found = new Map<string, { ids: string[]; complete: boolean }>()
  if (ids.length === 0) return found
  const body = await hs(session, 'POST', `/crm/v4/associations/${from}/${to}/batch/read`, what, { inputs: ids.map((id) => ({ id })) })
  const results = body && typeof body === 'object' ? (body as { results?: unknown }).results : undefined
  for (const result of Array.isArray(results) ? results : []) {
    const r = (result ?? {}) as { from?: { id?: unknown }; to?: unknown; paging?: { next?: unknown } }
    const fromId = idText(r.from?.id)
    if (!fromId) continue
    const targets = (Array.isArray(r.to) ? r.to : []).map((t) => idText((t as { toObjectId?: unknown })?.toObjectId)).filter((t): t is string => Boolean(t))
    found.set(fromId, { ids: targets, complete: !r.paging?.next })
  }
  return found
}

/* ------------------------------------------------------------------------ */
/* Pipeline des transactions                                                */
/* ------------------------------------------------------------------------ */

type Stage = { id: string; order: number; closed: boolean; won: boolean; lost: boolean }

async function readStages(session: CrmApiSession, pipeline: string, what: string): Promise<Stage[]> {
  const body = await hs(session, 'GET', `/crm/v3/pipelines/deals/${encodeURIComponent(pipeline)}`, what, undefined, { notFoundIsEmpty: true })
  if (body === null) {
    throw new CrmApiError(
      `${what} : le pipeline de transactions « ${pipeline} » n’existe pas dans HubSpot. Corriger son identifiant dans Réglages > Connexion au CRM.`,
      404,
    )
  }
  const stages = (body as { stages?: unknown }).stages
  return (Array.isArray(stages) ? stages : [])
    .map((raw, index): Stage | undefined => {
      const s = (raw ?? {}) as { id?: unknown; stageId?: unknown; displayOrder?: unknown; metadata?: { isClosed?: unknown; probability?: unknown } }
      const id = idText(s.id ?? s.stageId)
      if (!id) return undefined
      const probability = Number(s.metadata?.probability)
      const isClosed = s.metadata?.isClosed
      // `isClosed` vaut « true » / « false » (texte). Sans lui, la probabilité seule (1 gagnée, 0 perdue).
      const closed = isClosed === undefined ? probability === 1 || probability === 0 : isClosed === true || isClosed === 'true'
      return {
        id,
        order: Number.isFinite(Number(s.displayOrder)) ? Number(s.displayOrder) : index,
        closed,
        won: closed && probability === 1,
        lost: closed && probability === 0,
      }
    })
    .filter((s): s is Stage => Boolean(s))
    .sort((a, b) => a.order - b.order)
}

async function readDeal(session: CrmApiSession, id: string, what: string): Promise<HsObject | undefined> {
  const body = await hs(session, 'GET', `/crm/v3/objects/deals/${encodeURIComponent(id)}?properties=dealstage,pipeline`, what, undefined, {
    notFoundIsEmpty: true,
  })
  const deal = readObject(body)
  return deal && !deal.archived ? deal : undefined
}

/* ------------------------------------------------------------------------ */
/* Lignes                                                                   */
/* ------------------------------------------------------------------------ */

/** Les taux de taxe actifs du compte, par taux en points de base. Vide sans droit `tax_rates.read`. */
async function taxRates(session: CrmApiSession, lines: readonly CrmLineInput[]): Promise<Map<number, string>> {
  const rates = new Map<number, string>()
  if (!lines.some((line) => line.vatRateBp > 0)) return rates
  const { status, body } = await callCrm(session, call(session, 'GET', '/tax-rates/v1/tax-rates?limit=100&active=true'))
  if (status < 200 || status >= 300) return rates
  const results = body && typeof body === 'object' ? (body as { results?: unknown }).results : undefined
  for (const raw of Array.isArray(results) ? results : []) {
    const r = (raw ?? {}) as { id?: unknown; percentageRate?: unknown; active?: unknown }
    const id = idText(r.id)
    const bp = percentToBasisPoints(r.percentageRate)
    if (id && bp !== undefined && r.active !== false && !rates.has(bp)) rates.set(bp, id)
  }
  return rates
}

type HsLine = CrmLineInput & { unitDiscountCents: number | null }

/**
 * HubSpot refuse un prix négatif. Le site exprime une remise en montant par
 * une ligne négative juste après la ligne qu'elle réduit (`buildProposalLines`) :
 * elle devient la remise unitaire (`discount`) de cette ligne. Une ligne
 * négative qui ne peut pas s'y ramener est refusée, plutôt qu'envoyée fausse.
 */
export function foldNegativeLines(lines: readonly CrmLineInput[]): HsLine[] {
  const folded: HsLine[] = []
  for (const line of lines) {
    if (line.unitPriceCents >= 0) {
      folded.push({ ...line, unitDiscountCents: null })
      continue
    }
    const previous = folded.at(-1)
    const discount = -line.unitPriceCents
    if (
      !previous ||
      previous.quantity !== line.quantity ||
      previous.discountBp ||
      previous.unitDiscountCents !== null ||
      line.discountBp ||
      discount > previous.unitPriceCents
    ) {
      throw new CrmApiError(
        `HubSpot n’accepte pas de prix négatif : la remise « ${line.label.slice(0, 80)} » ne réduit pas la ligne qui la précède. Remplacer la remise en montant par un pourcentage, ou créer ce document à la main.`,
      )
    }
    previous.unitDiscountCents = discount
  }
  return folded
}

/** Crée les lignes, sans parent : le document qui les porte les rattache en naissant. */
async function createLineItems(session: CrmApiSession, lines: readonly CrmLineInput[], currency: string): Promise<string[]> {
  const folded = foldNegativeLines(lines)
  const rates = await taxRates(session, folded)
  const ids: string[] = []
  for (const line of folded) {
    const properties: Record<string, string> = {
      name: line.label.slice(0, 255),
      quantity: String(line.quantity),
      price: centsToDecimal(line.unitPriceCents),
      hs_line_item_currency_code: currency,
    }
    if (line.description) properties.description = line.description
    if (line.productId) properties.hs_product_id = line.productId
    if (line.discountBp) properties.hs_discount_percentage = String(basisPointsToPercent(line.discountBp))
    // À vérifier sur un compte de test : `discount` = remise unitaire en montant (« Unit discount »).
    if (line.unitDiscountCents) properties.discount = centsToDecimal(line.unitDiscountCents)
    const taxRate = rates.get(line.vatRateBp)
    if (taxRate) properties.hs_tax_rate_group_id = taxRate
    ids.push(createdId(await hs(session, 'POST', '/crm/v3/objects/line_items', 'Création d’une ligne', { properties }), 'de la ligne'))
  }
  return ids
}

/* ------------------------------------------------------------------------ */
/* Entreprises lues                                                         */
/* ------------------------------------------------------------------------ */

const COMPANY_PROPERTIES = ['name', 'domain', 'phone', 'address', 'address2', 'zip', 'city', 'country', 'hs_country_code', 'lifecyclestage']
const CONTACT_PROPERTIES = ['firstname', 'lastname', 'email', 'phone', 'jobtitle']

function phoneOrNull(value: unknown): string | null {
  const phone = textOrNull(value, 100)
  return phone && phone.length <= 40 ? phone : null
}

function contactBody(contact: HsObject): CrmSiteBody | undefined {
  const p = contact.properties
  const name = [text(p.firstname), text(p.lastname)].filter(Boolean).join(' ') || text(p.email)
  if (!name) return undefined
  return {
    dolibarrId: contact.id,
    nom: name.slice(0, 255),
    fonction: textOrNull(p.jobtitle),
    email: textOrNull(p.email),
    telephone: phoneOrNull(p.phone),
    facturation: false,
  }
}

function companyBody(company: HsObject, siretKey: string | null, contacts: CrmSiteBody[] | undefined): CrmSiteBody {
  const p = company.properties
  const identifier = siretKey ? text(p[siretKey]).replace(/\D/g, '') : ''
  const stage = text(p.lifecyclestage)
  const body: CrmSiteBody = {
    dolibarrId: company.id,
    reference: null,
    // HubSpot n'a pas de tiers fermé : une entreprise archivée ne sort plus de la recherche.
    statut: stage === 'customer' || stage === 'evangelist' ? 'client' : 'prospect',
    nom: (text(p.name) || text(p.domain) || `Entreprise HubSpot ${company.id}`).slice(0, 255),
    formeJuridique: null,
    siret: identifier.length === 14 ? identifier : null,
    siren: identifier.length === 9 ? identifier : null,
    numeroTva: null,
    email: null,
    telephone: phoneOrNull(p.phone),
    adresse: {
      ligne1: textOrNull(p.address),
      ligne2: textOrNull(p.address2),
      codePostal: textOrNull(p.zip, 20),
      ville: textOrNull(p.city, 120),
      pays: countryCode(p.hs_country_code) ?? countryCode(p.country),
    },
    clientId: null,
  }
  if (contacts) body.contacts = contacts
  return body
}

async function pullCompanies(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const siretKey = siretProperty(session)
  const page = await search(
    session,
    'companies',
    pageSearch(query, siretKey ? [...COMPANY_PROPERTIES, siretKey] : COMPANY_PROPERTIES),
    'Lecture des entreprises',
  )
  const links = await associations(session, 'companies', 'contacts', page.results.map((c) => c.id), 'Lecture des contacts des entreprises')
  const wanted = [...new Set([...links.values()].filter((l) => l.complete && l.ids.length <= MAX_CONTACTS).flatMap((l) => l.ids))]
  const contacts = new Map<string, HsObject>()
  for (let start = 0; start < wanted.length; start += CONTACT_BATCH) {
    const chunk = wanted.slice(start, start + CONTACT_BATCH)
    const body = await hs(session, 'POST', '/crm/v3/objects/contacts/batch/read', 'Lecture des contacts', {
      properties: CONTACT_PROPERTIES,
      inputs: chunk.map((id) => ({ id })),
    })
    for (const contact of readResults(body).results) contacts.set(contact.id, contact)
  }
  const skipped: string[] = []
  const items = page.results.map((company) => {
    const link = links.get(company.id)
    let list: CrmSiteBody[] | undefined = []
    if (link && (!link.complete || link.ids.length > MAX_CONTACTS)) {
      list = undefined
      skipped.push(`Entreprise HubSpot ${company.id} : plus de ${MAX_CONTACTS} contacts, ses contacts ne sont pas relus.`)
    } else if (link) {
      list = link.ids.map((id) => contacts.get(id)).flatMap((c) => (c ? [contactBody(c)].filter((b): b is CrmSiteBody => Boolean(b)) : []))
    }
    return companyBody(company, siretKey, list)
  })
  return { items, next: nextOf(page), ...(skipped.length ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Produits lus                                                             */
/* ------------------------------------------------------------------------ */

const PRODUCT_PROPERTIES = ['name', 'hs_sku', 'price', 'description', 'hs_product_type', 'recurringbillingfrequency', 'hs_recurring_billing_period']

function productRecord(product: HsObject): CrmProductRecord | undefined {
  const p = product.properties
  const ref = text(p.hs_sku)
  if (!ref) return undefined
  const type = text(p.hs_product_type)
  return {
    crmId: product.id,
    ref: ref.slice(0, 128),
    label: (text(p.name) || ref).slice(0, 255),
    description: textOrNull(p.description, 2000),
    priceCents: decimalToCents(p.price) ?? null,
    // HubSpot ne porte pas de TVA sur un produit (elle se pose par ligne).
    vatRateBp: null,
    // `inventory` : bien stocké ; sans type, ou `service` / `non_inventory`, une prestation.
    isService: type !== 'inventory',
    monthly: text(p.recurringbillingfrequency) === 'monthly',
    active: !product.archived,
    removed: product.archived,
  }
}

async function pullProducts(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmProductRecord>> {
  const page = await search(session, 'products', pageSearch(query, PRODUCT_PROPERTIES), 'Lecture des produits')
  const items: CrmProductRecord[] = []
  let withoutRef = 0
  for (const product of page.results) {
    const record = productRecord(product)
    if (record) items.push(record)
    else withoutRef += 1
  }
  const skipped = withoutRef ? [`${withoutRef} produit(s) HubSpot sans référence (SKU) : ignorés.`] : undefined
  return { items, next: nextOf(page), ...(skipped ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Factures lues                                                            */
/* ------------------------------------------------------------------------ */

// À vérifier sur un compte de test : noms internes `hs_number`, `hs_amount_billed` (TTC), `hs_tax` (total
// des taxes), `hs_balance_due` ; la doc ne les donne que par leur libellé (Numéro, Montant facturé…).
const INVOICE_PROPERTIES = [
  'hs_number',
  'hs_invoice_status',
  'hs_invoice_date',
  'hs_due_date',
  'hs_currency',
  'hs_amount_billed',
  'hs_tax',
  'hs_balance_due',
  'hs_invoice_link',
]

const INVOICE_STATUS: Record<string, string> = { draft: 'brouillon', open: 'a_payer', paid: 'payee', voided: 'abandonnee' }

function invoiceBody(invoice: HsObject, companyId: string | undefined): { body?: CrmSiteBody; skipped?: string } {
  const p = invoice.properties
  const where = `Facture HubSpot ${invoice.id}`
  const statut = INVOICE_STATUS[text(p.hs_invoice_status)]
  if (!statut) return { skipped: `${where} : état « ${text(p.hs_invoice_status).slice(0, 30)} » inconnu.` }
  // Un brouillon ne se montre pas au client : rendu comme tel, il retire une copie éventuelle.
  if (statut === 'brouillon') return { body: { dolibarrId: invoice.id, statut } }
  if (!companyId) return { skipped: `${where} : aucune entreprise associée, la facture ne peut pas être rangée.` }
  const total = decimalToCents(p.hs_amount_billed)
  if (total === undefined) return { skipped: `${where} : montant facturé illisible.` }
  const tax = text(p.hs_tax) ? decimalToCents(p.hs_tax) : 0
  if (tax === undefined) return { skipped: `${where} : total des taxes illisible.` }
  const date = dayOf(p.hs_invoice_date)
  if (!date) return { skipped: `${where} : date illisible.` }
  const due = dayOf(p.hs_due_date)
  const balance = decimalToCents(p.hs_balance_due)
  const link = text(p.hs_invoice_link)
  return {
    body: {
      dolibarrId: invoice.id,
      tiersDolibarrId: companyId,
      numero: text(p.hs_number) || invoice.id,
      type: 'facture',
      statut,
      date,
      echeance: due && due >= date ? due : null,
      montantHtCentimes: total - tax,
      montantTtcCentimes: total,
      resteAPayerCentimes: statut === 'a_payer' && balance !== undefined && balance >= 0 && balance <= total ? balance : null,
      devise: text(p.hs_currency).toUpperCase() || 'EUR',
      pdf: link.startsWith('https://') ? link : null,
    },
  }
}

async function pullInvoices(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const page = await search(session, 'invoices', pageSearch(query, INVOICE_PROPERTIES), 'Lecture des factures')
  const companies = await associations(session, 'invoices', 'companies', page.results.map((i) => i.id), 'Lecture des entreprises des factures')
  const items: CrmSiteBody[] = []
  const skipped: string[] = []
  for (const invoice of page.results) {
    const read = invoiceBody(invoice, companies.get(invoice.id)?.ids[0])
    if (read.body) items.push(read.body)
    if (read.skipped) skipped.push(read.skipped)
  }
  return { items, next: nextOf(page), ...(skipped.length ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Documents envoyés                                                        */
/* ------------------------------------------------------------------------ */

/** Le nom de la transaction : le titre, qui porte la référence du site ; sinon la référence devant. */
export function dealName(input: Pick<CrmDocumentInput, 'reference' | 'title'>): string {
  const name = containsReference(input.title, input.reference) ? input.title : `${input.reference} — ${input.title}`
  return name.slice(0, 255)
}

const documentTotalCents = (lines: readonly CrmLineInput[]): number => lines.reduce((sum, line) => sum + lineTotalCents(line), 0)

function dealDescription(input: CrmDocumentInput): string | null {
  const parts = [input.publicNote && `Pour le client : ${input.publicNote}`, input.privateNote && `Pour l’équipe : ${input.privateNote}`]
  const joined = parts.filter(Boolean).join('\n\n')
  return joined ? joined.slice(0, 65_000) : null
}

/**
 * Le document trouvé pour cette référence. Une valeur hors du jeu admis n'est
 * pas cherchée : le document serait recréé, jamais une recherche détournée.
 */
async function findDeal(session: CrmApiSession, reference: string): Promise<CrmDocumentRef | undefined> {
  if (!SAFE_SEARCH_VALUE.test(reference)) return undefined
  // À vérifier sur un compte de test : découpage en mots de `DV-2026-0001` par CONTAINS_TOKEN.
  // Les deux formes sont tentées, l'égalité exacte de la référence est vérifiée ici.
  const deal = await searchOne(
    session,
    'deals',
    [
      { filters: [{ propertyName: 'dealname', operator: 'CONTAINS_TOKEN', value: reference }] },
      { filters: [{ propertyName: 'dealname', operator: 'CONTAINS_TOKEN', value: `*${reference}*` }] },
    ],
    ['dealname'],
    'Recherche de la transaction',
    (found) => containsReference(found.properties.dealname, reference),
  )
  return deal ? { id: deal.id, ref: null } : undefined
}

async function createDeal(session: CrmApiSession, input: CrmDocumentInput): Promise<CrmDocumentRef> {
  const pipeline = pipelineId(session)
  const stages = await readStages(session, pipeline, 'Lecture du pipeline des transactions')
  const firstOpen = stages.find((stage) => !stage.closed)
  if (!firstOpen) throw new CrmApiError(`Le pipeline HubSpot « ${pipeline} » n’a pas d’étape ouverte où poser la transaction.`)
  const lineIds = await createLineItems(session, input.lines, input.currency)
  const properties: Record<string, string> = {
    dealname: dealName(input),
    pipeline,
    dealstage: firstOpen.id,
    amount: centsToDecimal(documentTotalCents(input.lines)),
    // À vérifier sur un compte de test : refusé si la devise n'est pas activée dans le compte.
    deal_currency_code: input.currency,
  }
  if (input.validUntil) properties.closedate = `${input.validUntil}T12:00:00.000Z`
  const description = dealDescription(input)
  if (description) properties.description = description
  const associations = [
    association(input.companyId, ASSOC.dealToCompanyPrimary),
    ...(input.contactId ? [association(input.contactId, ASSOC.dealToContact)] : []),
    ...lineIds.map((id) => association(id, ASSOC.dealToLineItem)),
  ]
  const body = await hs(session, 'POST', '/crm/v3/objects/deals', 'Création de la transaction', { properties, associations })
  return { id: createdId(body, 'de la transaction'), ref: null }
}

async function dealOutcome(session: CrmApiSession, id: string): Promise<CrmQuoteOutcome> {
  const deal = await readDeal(session, id, 'Lecture de la transaction')
  if (!deal) return 'missing'
  const pipeline = text(deal.properties.pipeline) || pipelineId(session)
  const stages = await readStages(session, pipeline, 'Lecture du pipeline des transactions')
  const stage = stages.find((s) => s.id === text(deal.properties.dealstage))
  if (stage?.won) return 'accepted'
  if (stage?.lost) return 'refused'
  return 'open'
}

async function closeDeal(session: CrmApiSession, id: string, accepted: boolean, note: string): Promise<void> {
  const deal = await readDeal(session, id, 'Lecture de la transaction')
  if (!deal) throw new CrmApiError('Transaction introuvable dans HubSpot : supprimée ou archivée.', 404, undefined, `GET /crm/v3/objects/deals/${id}`)
  const pipeline = text(deal.properties.pipeline) || pipelineId(session)
  const stages = await readStages(session, pipeline, 'Lecture du pipeline des transactions')
  const current = stages.find((s) => s.id === text(deal.properties.dealstage))
  // Déjà gagnée ou perdue dans HubSpot : l'équipe a tranché, rien n'est réécrit.
  if (current?.closed) return
  const target = stages.find((s) => (accepted ? s.won : s.lost))
  if (!target) {
    throw new CrmApiError(
      `Le pipeline HubSpot « ${pipeline} » n’a pas d’étape « fermée ${accepted ? 'gagnée' : 'perdue'} » : l’issue est à reporter à la main.`,
    )
  }
  await hs(session, 'PATCH', `/crm/v3/objects/deals/${encodeURIComponent(id)}`, 'Clôture de la transaction', {
    // `closed_won_reason` / `closed_lost_reason` : propriétés standard « Raison de la vente conclue / perdue ».
    properties: { dealstage: target.id, [accepted ? 'closed_won_reason' : 'closed_lost_reason']: note.slice(0, 65_000) },
  })
}

async function findInvoice(session: CrmApiSession, reference: string): Promise<CrmDocumentRef | undefined> {
  if (!SAFE_SEARCH_VALUE.test(reference)) return undefined
  const invoice = await searchOne(
    session,
    'invoices',
    [eq('hs_purchase_order_number', reference)],
    ['hs_purchase_order_number', 'hs_number'],
    'Recherche de la facture',
    (found) => normalized(found.properties.hs_purchase_order_number) === normalized(reference),
  )
  return invoice ? { id: invoice.id, ref: textOrNull(invoice.properties.hs_number, 64) } : undefined
}

async function createDraftInvoice(session: CrmApiSession, input: CrmDocumentInput): Promise<CrmDocumentRef> {
  const lineIds = await createLineItems(session, input.lines, input.currency)
  const properties: Record<string, string> = {
    // Brouillon, toujours : le site ne passe jamais une facture en `open` (ADR 101).
    hs_invoice_status: 'draft',
    hs_currency: input.currency,
    hs_invoice_date: input.issuedOn,
    hs_purchase_order_number: input.reference,
  }
  if (input.publicNote) properties.hs_comments = input.publicNote.slice(0, 65_000)
  const associations = [
    association(input.companyId, ASSOC.invoiceToCompany),
    ...(input.contactId ? [association(input.contactId, ASSOC.invoiceToContact)] : []),
    ...lineIds.map((id) => association(id, ASSOC.invoiceToLineItem)),
  ]
  // À vérifier sur un compte de test : associations dans le corps de création d'une facture (la doc
  // montre l'ajout après coup, `PUT /crm/v4/objects/invoices/{id}/associations/default/…`).
  const body = await hs(session, 'POST', '/crm/v3/objects/invoices', 'Création de la facture brouillon', { properties, associations })
  const created = readObject(body)
  if (!created) throw new CrmApiError('HubSpot n’a pas rendu l’identifiant de la facture créée.')
  return { id: created.id, ref: textOrNull(created.properties.hs_number, 64) }
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

export const hubspotConnector: CrmApiConnector = {
  id: 'hubspot',
  label: LABEL,
  credentialFields: [
    {
      name: 'accessToken',
      label: 'Clé de service HubSpot',
      help: 'Paramètres > Intégrations > Clés de service, puis « Copier ». Le jeton d’une application privée (onglet « Auth ») convient aussi.',
      secret: true,
    },
    {
      name: 'pipelineId',
      label: 'Pipeline des transactions',
      help: 'Identifiant du pipeline où poser les devis (Paramètres > Objets > Transactions > Pipelines). Vide : le pipeline par défaut.',
      secret: false,
      defaultValue: 'default',
      example: 'default',
      optional: true,
    },
    {
      name: 'siretProperty',
      label: 'Propriété SIRET des entreprises',
      help: 'HubSpot n’a pas de champ SIRET : le nom interne de la propriété d’entreprise créée pour le porter. Vide : rapprochement par domaine puis par nom.',
      secret: false,
      example: 'siret',
      optional: true,
    },
  ],
  keyPageUrl: 'https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys',
  setupSteps: [
    'Dans HubSpot, avec un compte super administrateur : Paramètres > Intégrations > Clés de service, « Créer une clé de service », nommée « Centre d’affaires ».',
    'Cocher les droits : crm.objects.companies.read et .write, crm.objects.contacts.read et .write, crm.objects.deals.read et .write, crm.objects.line_items.read et .write, e-commerce (produits), tax_rates.read (taux de TVA), et pour les factures crm.objects.invoices.read et .write.',
    'Copier la clé et la coller ici. Une application privée créée avant le 26 octobre 2026 convient aussi : son jeton est dans son onglet « Auth ».',
    'Facultatif : l’identifiant du pipeline des transactions, et le nom interne de la propriété d’entreprise qui porte le SIRET.',
  ],
  limits: [
    'HubSpot n’a pas de devis dans tous ses abonnements (l’objet « Devis » exige Sales Hub payant) : chaque devis du site devient une transaction, avec ses lignes, posée à la première étape du pipeline réglé.',
    'L’issue d’un devis se lit à l’étape de la transaction : une étape « fermée gagnée » l’accepte, « fermée perdue » le refuse.',
    'Les lignes partent hors taxes ; le taux de TVA n’est posé que s’il existe dans la bibliothèque de taxes de HubSpot et que la clé a le droit tax_rates.read.',
    'HubSpot refuse un prix négatif : une remise en montant devient la remise unitaire de la ligne qu’elle suit ; sinon le document est refusé, à saisir à la main.',
    'Factures brouillon : objet Facture de HubSpot, créé en brouillon et jamais finalisé par le site. La note destinée à l’équipe n’y est pas reportée (HubSpot n’a pas de champ interne sur la facture).',
    'HubSpot n’a pas de contrats : le flux « Contrats » ne s’ouvre pas.',
    'HubSpot n’a pas de champ SIRET : sans propriété personnalisée réglée ici, une entreprise est retrouvée par le domaine de son adresse électronique, puis par son nom exact.',
    'Une entreprise, un produit ou une facture supprimés (archivés) dans HubSpot ne sont plus lus : la fiche du site reste, à retirer à la main.',
    'Une entreprise est « cliente » quand sa phase de cycle de vie est Client (ou Ambassadeur), sinon prospect. Un contact modifié seul n’est relu qu’au prochain changement de son entreprise.',
    'HubSpot n’a pas d’avoirs : une facture annulée (« voided ») arrive « abandonnée ».',
    'HubSpot cesse de maintenir son API v3 en septembre 2027 : le connecteur devra passer à ses versions datées d’ici là.',
  ],

  async test(session) {
    try {
      const account = await callCrm(session, call(session, 'GET', '/account-info/v3/details'))
      if (account.status === 401) {
        return { ok: false, statusCode: 401, message: 'HubSpot refuse la clé (401) : la recopier depuis Paramètres > Intégrations > Clés de service.' }
      }
      if (account.status < 200 || account.status >= 300) {
        return { ok: false, statusCode: account.status, message: `HubSpot répond ${account.status} à la lecture du compte.` }
      }
      const details = (account.body ?? {}) as { portalId?: unknown; dataHostingLocation?: unknown }
      const pipeline = pipelineId(session)
      await readStages(session, pipeline, 'Lecture du pipeline des transactions')
      const where = text(details.dataHostingLocation)
      const hosting = !where
        ? ''
        : where.toLowerCase().startsWith('eu')
          ? `, hébergé en Europe (${where})`
          : `, hébergé hors d’Europe (${where}) : à signaler, les données des clients y partiront`
      const portal = idText(details.portalId)
      return { ok: true, statusCode: account.status, message: `HubSpot répond : compte ${portal ?? 'reconnu'}${hosting}, pipeline « ${pipeline} » lu.` }
    } catch (error) {
      if (error instanceof CrmApiError) return { ok: false, statusCode: error.status, message: error.message }
      return { ok: false, statusCode: null, message: (error as Error).message || 'HubSpot injoignable.' }
    }
  },

  companies: {
    async find(session, by) {
      const siretKey = siretProperty(session)
      const properties = ['name', 'domain']
      if (siretKey && by.siret && SAFE_SEARCH_VALUE.test(by.siret)) {
        const found = await searchOne(session, 'companies', [eq(siretKey, by.siret)], [siretKey], 'Recherche de l’entreprise par SIRET')
        if (found) return found.id
      }
      if (siretKey && by.siren && /^\d{9}$/.test(by.siren)) {
        const found = await searchOne(
          session,
          'companies',
          [{ filters: [{ propertyName: siretKey, operator: 'CONTAINS_TOKEN', value: `${by.siren}*` }] }],
          [siretKey],
          'Recherche de l’entreprise par SIREN',
          (company) => text(company.properties[siretKey]).replace(/\D/g, '').startsWith(by.siren!),
        )
        if (found) return found.id
      }
      const domain = companyDomain(by.email)
      if (domain && SAFE_SEARCH_VALUE.test(domain)) {
        const found = await searchOne(session, 'companies', [eq('domain', domain)], properties, 'Recherche de l’entreprise par domaine')
        if (found) return found.id
      }
      const name = by.name.trim()
      if (name && SAFE_SEARCH_VALUE.test(name)) {
        const found = await searchOne(
          session,
          'companies',
          [eq('name', name)],
          properties,
          'Recherche de l’entreprise par nom',
          (company) => normalized(company.properties.name) === normalized(name),
        )
        if (found) return found.id
      }
      return undefined
    },
    async create(session, input) {
      const siretKey = siretProperty(session)
      const properties: Record<string, string> = {
        name: input.name.slice(0, 255),
        lifecyclestage: input.customer ? 'customer' : 'lead',
        country: countryName(input.country || 'FR'),
      }
      const domain = companyDomain(input.email)
      if (domain) properties.domain = domain
      if (input.phone) properties.phone = input.phone
      if (input.addressLine1) properties.address = input.addressLine1
      if (input.addressLine2) properties.address2 = input.addressLine2
      if (input.postalCode) properties.zip = input.postalCode
      if (input.city) properties.city = input.city
      if (siretKey && input.siret) properties[siretKey] = input.siret
      return createdId(await hs(session, 'POST', '/crm/v3/objects/companies', 'Création de l’entreprise', { properties }), 'de l’entreprise')
    },
  },

  contacts: {
    async find(session, companyId, email) {
      const wanted = email.trim().toLowerCase()
      if (!SAFE_SEARCH_VALUE.test(wanted)) return undefined
      // À vérifier sur un compte de test : le filtre pseudo-propriété `associations.company`.
      const found = await searchOne(
        session,
        'contacts',
        [{ filters: [{ propertyName: 'email', operator: 'EQ', value: wanted }, { propertyName: 'associations.company', operator: 'EQ', value: companyId }] }],
        ['email'],
        'Recherche du contact',
        (contact) => normalized(contact.properties.email) === wanted,
      )
      return found?.id
    },
    async create(session, companyId, input) {
      const properties: Record<string, string> = { lastname: input.lastName.slice(0, 255) }
      if (input.firstName) properties.firstname = input.firstName.slice(0, 255)
      if (input.email) properties.email = input.email.trim().toLowerCase()
      if (input.phone) properties.phone = input.phone
      const json = { properties, associations: [association(companyId, ASSOC.contactToCompanyPrimary)] }
      const sent = call(session, 'POST', '/crm/v3/objects/contacts', json)
      const { status, body } = await callCrm(session, sent)
      if (status >= 200 && status < 300) return createdId(body, 'du contact')
      // L'adresse est unique dans HubSpot : le contact existe déjà (rattaché ailleurs, ou à rien).
      // HubSpot le dit par un 409 « Contact already exists. Existing ID: 123 » : on le rattache.
      const existing = status === 409 ? /Existing ID:\s*(\d+)/i.exec(text((body as { message?: unknown } | null)?.message))?.[1] : undefined
      if (existing) {
        await hs(
          session,
          'PUT',
          `/crm/v4/objects/contacts/${existing}/associations/default/companies/${encodeURIComponent(companyId)}`,
          'Rattachement du contact à l’entreprise',
        )
        return existing
      }
      throw new CrmApiError(crmFailureMessage('Création du contact', LABEL, status, body), status, json, 'POST /crm/v3/objects/contacts')
    },
  },

  products: {
    async find(session, ref) {
      const wanted = ref.trim()
      if (!SAFE_SEARCH_VALUE.test(wanted)) return undefined
      const found = await searchOne(
        session,
        'products',
        [eq('hs_sku', wanted)],
        ['hs_sku', 'price', 'name'],
        `Recherche du produit « ${wanted.slice(0, 80)} »`,
        (product) => normalized(product.properties.hs_sku) === normalized(wanted),
      )
      if (!found) return undefined
      return { id: found.id, priceCents: decimalToCents(found.properties.price) ?? null, vatRateBp: null }
    },
  },

  quotes: {
    find: findDeal,
    create: createDeal,
    outcome: dealOutcome,
    close: closeDeal,
  },

  invoices: {
    find: findInvoice,
    createDraft: createDraftInvoice,
  },

  pull: {
    third_parties: pullCompanies,
    products: pullProducts,
    invoices: pullInvoices,
  },
}
