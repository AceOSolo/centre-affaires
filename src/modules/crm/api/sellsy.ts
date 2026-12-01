import { shortExternalText } from '../connecteurs.ts'
import { readPdfUrl } from '../factures.ts'
import {
  basisPointsToPercent,
  cachedAccessToken,
  callCrm,
  centsToDecimal,
  CrmApiError,
  credentialsCacheKey,
  crmFailureMessage,
  decimalToCents,
  forgetAccessToken,
  idText,
  pathOf,
  percentToBasisPoints,
  SAFE_SEARCH_VALUE,
  textOrNull,
  type CrmApiConnector,
  type CrmApiSession,
  type CrmCompanyInput,
  type CrmDocumentInput,
  type CrmDocumentRef,
  type CrmFoundProduct,
  type CrmLineInput,
  type CrmProductRecord,
  type CrmPullPage,
  type CrmPullQuery,
  type CrmQuoteOutcome,
  type CrmSiteBody,
} from './commun.ts'

/**
 * Sellsy (ADR 102) : le site appelle l'API v2 de Sellsy
 * (`https://api.sellsy.com/v2`, documentation : https://api.sellsy.com/doc/v2/,
 * spécification `dist/sellsy.v2.latest.yaml`, version 2.327 lue le 01/12/2026),
 * avec un jeton OAuth2 obtenu par un accès API « personnel »
 * (`client_credentials` sur `https://login.sellsy.com/oauth2/access-tokens`).
 *
 * Ce que fait le connecteur, flux par flux :
 *
 * - **Devis** : société retrouvée ou créée (`/companies`), contact créé puis
 *   rattaché à la société, produits du catalogue retrouvés par leur référence
 *   (`/items/search`), taxe retrouvée au bon taux (`/taxes`), puis le devis
 *   (`POST /estimates`), créé en brouillon. Sellsy ne cherche pas un devis
 *   par un champ libre : la référence du site est portée par le **sujet** du
 *   devis, que la recherche globale (`GET /search`) indexe ; `find` vérifie
 *   le sujet de chaque candidat, puis relit les 100 derniers devis si la
 *   recherche ne rend rien (index pas encore à jour juste après un envoi).
 *   L'issue se lit dans `status` et se reporte par `PUT /estimates/{id}/status`,
 *   la note (qui, quand) en commentaire du devis.
 * - **Factures brouillon** : `POST /invoices` crée une facture à l'état
 *   `draft`, sans numéro définitif : seule la route `POST /invoices/{id}/validate`
 *   la fait passer à « due » (numérotée, plus modifiable), et le site ne
 *   l'appelle jamais (ADR 101). L'état rendu par Sellsy est vérifié à la
 *   création. Une société prospect est d'abord convertie en client : Sellsy
 *   ne facture qu'un client.
 * - **Tiers** : sociétés clientes et prospects (`POST /companies/search`,
 *   filtrées par `updated_at`), avec leur adresse de facturation et leurs
 *   contacts (`POST /contacts/search`, une recherche par page).
 * - **Contrats** : non. Les « abonnements » de Sellsy sont des factures
 *   récurrentes (route en bêta), sans ressource ni période d'occupation.
 * - **Produits** : `POST /items/search`, services et produits, archivés
 *   compris ; Sellsy ne filtre pas son catalogue par date de mise à jour.
 * - **Factures émises** : `POST /invoices/search`, filtrées par `updated`,
 *   brouillons exclus.
 *
 * Pagination : méthode « seek » de Sellsy, le `offset` rendu par une page
 * (un curseur opaque) sert de `next` au moteur ; pages de 100.
 */

const API = 'https://api.sellsy.com/v2'
const TOKEN_URL = 'https://login.sellsy.com/oauth2/access-tokens'
const LABEL = 'Sellsy'

/** Taille d'une page (le maximum de Sellsy). */
const PAGE = 100
/** Pages de contacts lues au plus pour une page de sociétés. */
const MAX_CONTACT_PAGES = 10
/** Contacts gardés au plus par tiers (`MAX_CONTACTS` du lecteur des tiers). */
const MAX_CONTACTS = 200

/**
 * Droits que l'accès API doit avoir (noms des scopes OAuth2 de la
 * spécification). `accounts.read` sert aux unités du catalogue.
 */
const REQUIRED_SCOPES = [
  'companies.read',
  'companies.write',
  'contacts.read',
  'contacts.write',
  'items.read',
  'taxes.read',
  'estimates.read',
  'estimates.write',
  'invoices.read',
  'invoices.write',
  'comments.write',
  'search.read',
] as const

type Raw = Record<string, unknown>

const rec = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {})
const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.map(rec) : [])
const sameText = (a: unknown, b: string) => typeof a === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase()

/* ------------------------------------------------------------------------ */
/* Jeton et appels                                                          */
/* ------------------------------------------------------------------------ */

function credentialsOf(session: CrmApiSession): { clientId: string; clientSecret: string } {
  const clientId = session.credentials.clientId?.trim()
  const clientSecret = session.credentials.clientSecret?.trim()
  if (!clientId || !clientSecret) {
    throw new CrmApiError('Identifiant ou secret Sellsy absent : les saisir dans Réglages > Connexion au CRM.')
  }
  return { clientId, clientSecret }
}

function tokenKey(session: CrmApiSession): string {
  return credentialsCacheKey('sellsy', session.credentials)
}

/** Demande un jeton à Sellsy. Le secret ne paraît jamais dans une erreur. */
async function fetchToken(session: CrmApiSession): Promise<{ token: string; expiresInSeconds: number }> {
  const { clientId, clientSecret } = credentialsOf(session)
  const { status, body } = await callCrm(session, {
    method: 'POST',
    url: TOKEN_URL,
    form: { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret },
  })
  const endpoint = `POST ${pathOf(TOKEN_URL)}`
  if (status === 400 || status === 401) {
    throw new CrmApiError(
      `Connexion à ${LABEL} : l’identifiant ou le secret de l’accès API est refusé (${status}). Vérifier les identifiants dans Réglages > Connexion au CRM.`,
      status,
      undefined,
      endpoint,
    )
  }
  if (status < 200 || status >= 300) {
    throw new CrmApiError(crmFailureMessage(`Connexion à ${LABEL}`, LABEL, status, body), status, undefined, endpoint)
  }
  const reply = rec(body)
  const token = typeof reply.access_token === 'string' ? reply.access_token.trim() : ''
  if (!token) throw new CrmApiError(`Connexion à ${LABEL} : aucun jeton dans la réponse.`, status, undefined, endpoint)
  const expires = Number(reply.expires_in)
  return { token, expiresInSeconds: Number.isFinite(expires) && expires > 0 ? expires : 3600 }
}

type Query = Record<string, string | readonly string[] | undefined>

/** Adresse d'un appel. Une liste devient `nom[]=a&nom[]=b`, comme Sellsy l'attend. */
function urlOf(path: string, query: Query = {}): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue
    if (typeof value === 'string') params.set(name, value)
    else for (const item of value) params.append(`${name}[]`, item)
  }
  const text = params.toString()
  return `${API}${path}${text ? `?${text}` : ''}`
}

type SellsyCall = {
  method?: 'GET' | 'POST' | 'PUT'
  path: string
  query?: Query
  json?: unknown
  notFoundIsEmpty?: boolean
}

/**
 * Appel à l'API de Sellsy avec le jeton gardé en mémoire. Un 401 fait
 * oublier le jeton et le redemander **une** fois (jeton révoqué ou expiré
 * avant l'heure) ; un second 401 est rendu tel quel.
 */
async function sellsy(session: CrmApiSession, call: SellsyCall, what: string): Promise<unknown> {
  const method = call.method ?? 'GET'
  const url = urlOf(call.path, call.query)
  for (let attempt = 0; ; attempt += 1) {
    const { token } = await cachedAccessToken(tokenKey(session), () => fetchToken(session))
    const { status, body } = await callCrm(session, { method, url, headers: { authorization: `Bearer ${token}` }, json: call.json })
    if (status === 401 && attempt === 0) {
      forgetAccessToken(tokenKey(session))
      continue
    }
    if (status >= 200 && status < 300) return body
    if (status === 404 && call.notFoundIsEmpty) return null
    throw new CrmApiError(crmFailureMessage(what, LABEL, status, body), status, call.json, `${method} ${pathOf(url)}`)
  }
}

function createdId(body: unknown, what: string): string {
  const id = idText(rec(body).id)
  if (!id) throw new CrmApiError(`${what} : ${LABEL} n’a pas rendu d’identifiant.`)
  return id
}

/** Identifiant numérique de Sellsy, tel que ses corps l'attendent. */
function numericId(id: string, what: string): number {
  if (!/^\d{1,15}$/.test(id)) throw new CrmApiError(`${what} : « ${shortExternalText(id, 30)} » n’est pas un identifiant ${LABEL}.`)
  return Number(id)
}

/**
 * Une page de recherche (`POST /…/search`), triée par identifiant. `next` :
 * le curseur « seek » rendu par Sellsy tant que la page est pleine.
 */
async function searchPage(
  session: CrmApiSession,
  path: string,
  filters: Raw,
  options: { offset?: string | null; limit?: number; embed?: readonly string[]; fields?: readonly string[]; direction?: 'asc' | 'desc' },
  what: string,
): Promise<{ data: Raw[]; next: string | null }> {
  const limit = options.limit ?? PAGE
  const body = rec(
    await sellsy(
      session,
      {
        method: 'POST',
        path,
        query: {
          limit: String(limit),
          order: 'id',
          direction: options.direction ?? 'asc',
          offset: options.offset ?? undefined,
          embed: options.embed,
          field: options.fields,
        },
        json: { filters },
      },
      what,
    ),
  )
  const data = list(body.data)
  const offset = idText(rec(body.pagination).offset)
  return { data, next: data.length >= limit && offset ? offset : null }
}

/** Une valeur cherchable : rien qui ressemble à une injection. */
const searchable = (value: string | null | undefined): value is string => Boolean(value && SAFE_SEARCH_VALUE.test(value))

/* ------------------------------------------------------------------------ */
/* Taxes et catalogue                                                       */
/* ------------------------------------------------------------------------ */

type Tax = { id: number; rateBp: number | undefined; active: boolean; ecotax: boolean; compliant: boolean; category: string | null }

async function loadTaxes(session: CrmApiSession): Promise<Tax[]> {
  const taxes: Tax[] = []
  let offset: string | null = null
  for (let page = 0; page < 5; page += 1) {
    const body = rec(
      await sellsy(session, { path: '/taxes', query: { limit: String(PAGE), offset: offset ?? undefined } }, 'Lecture des taxes'),
    )
    const data = list(body.data)
    for (const tax of data) {
      const id = idText(tax.id)
      if (!id || !/^\d+$/.test(id)) continue
      taxes.push({
        id: Number(id),
        rateBp: percentToBasisPoints(tax.rate),
        active: tax.is_active !== false,
        ecotax: tax.is_ecotax === true,
        compliant: tax.is_einvoicing_compliant !== false,
        category: typeof tax.category === 'string' ? tax.category : null,
      })
    }
    offset = idText(rec(body.pagination).offset) ?? null
    if (data.length < PAGE || !offset) break
  }
  return taxes
}

/**
 * La taxe de Sellsy à ce taux : active, hors écotaxe, conforme à la
 * facturation électronique de préférence (Sellsy refuse les autres sur une
 * facture), catégorie « S » (taux normal) pour un taux non nul.
 */
export function taxIdForRate(taxes: readonly Tax[], rateBp: number): number {
  const candidates = taxes
    .filter((tax) => tax.active && !tax.ecotax && tax.rateBp === rateBp)
    .sort((a, b) => score(b, rateBp) - score(a, rateBp) || a.id - b.id)
  const best = candidates[0]
  if (!best) {
    throw new CrmApiError(
      `Aucune taxe active à ${String(basisPointsToPercent(rateBp)).replace('.', ',')} % dans ${LABEL} : la créer dans Sellsy (Réglages > Taxes), puis relancer l’envoi.`,
    )
  }
  return best.id
}

function score(tax: Tax, rateBp: number): number {
  return (tax.compliant ? 2 : 0) + (rateBp > 0 && tax.category === 'S' ? 1 : 0)
}

/** Le type d'un article du catalogue (`product` ou `service`), pour une ligne « catalogue ». */
async function itemType(session: CrmApiSession, id: string): Promise<'product' | 'service' | undefined> {
  const item = rec(await sellsy(session, { path: `/items/${numericId(id, 'Lecture du produit')}`, notFoundIsEmpty: true }, 'Lecture du produit'))
  return item.type === 'product' || item.type === 'service' ? item.type : undefined
}

/** Quantité au format texte de Sellsy (« 1 », « 1.5 »), sans écriture scientifique. */
function quantityText(quantity: number): string {
  if (!Number.isFinite(quantity)) throw new CrmApiError(`Quantité illisible : ${String(quantity)}.`)
  return Number.isInteger(quantity) ? String(quantity) : String(Number(quantity.toFixed(4)))
}

/**
 * Les lignes d'un devis ou d'une facture. Une ligne qui porte un produit du
 * catalogue devient une ligne « catalogue » (le produit reste lié dans
 * Sellsy, ses codes comptables suivent) ; les autres, des lignes libres. Le
 * prix et la taxe sont toujours ceux du site. Sellsy n'a pas de libellé de
 * ligne distinct : libellé et détail vont dans la description.
 */
async function rowsOf(session: CrmApiSession, lines: readonly CrmLineInput[]): Promise<Raw[]> {
  const taxes = await loadTaxes(session)
  const types = new Map<string, 'product' | 'service' | undefined>()
  const rows: Raw[] = []
  for (const line of lines) {
    const row: Raw = {
      unit_amount: centsToDecimal(line.unitPriceCents),
      quantity: quantityText(line.quantity),
      tax_id: taxIdForRate(taxes, line.vatRateBp),
      description: line.description ? `${line.label}\n${line.description}` : line.label,
    }
    // Remise en pourcentage : 1000 points de base → « 10.00 ».
    if (line.discountBp) row.discount = { type: 'percent', value: centsToDecimal(line.discountBp) }
    let type: 'product' | 'service' | undefined
    if (line.productId) {
      if (!types.has(line.productId)) types.set(line.productId, await itemType(session, line.productId))
      type = types.get(line.productId)
    }
    // Un produit disparu du catalogue entre-temps : ligne libre, au prix du site.
    rows.push(type && line.productId ? { type: 'catalog', related: { id: Number(line.productId), type }, ...row } : { type: 'single', ...row })
  }
  return rows
}

/* ------------------------------------------------------------------------ */
/* Devis et factures                                                        */
/* ------------------------------------------------------------------------ */

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Le sujet porte-t-il cette référence, entière (« DV-2026-0001 » n'est pas dans « DV-2026-00012 ») ? */
export function subjectCarries(subject: unknown, reference: string): boolean {
  if (typeof subject !== 'string' || !reference.trim()) return false
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(reference.trim())}($|[^\\p{L}\\p{N}])`, 'iu').test(subject)
}

/** Le sujet du document : le titre du site, précédé de la référence s'il ne la porte pas. */
export function subjectOf(input: CrmDocumentInput): string {
  const title = input.title.trim()
  const subject = subjectCarries(title, input.reference) ? title : `${input.reference} — ${title}`
  return subject.slice(0, 250)
}

type DocumentKind = 'estimate' | 'invoice'

const documentPaths: Record<DocumentKind, { path: string; searchType: string; what: string }> = {
  estimate: { path: '/estimates', searchType: 'document.estimate', what: 'Recherche du devis' },
  invoice: { path: '/invoices', searchType: 'document.invoice', what: 'Recherche de la facture' },
}

/** Numéro lisible : celui d'un brouillon de facture n'est pas définitif, il n'est pas rendu. */
function documentRef(kind: DocumentKind, doc: Raw): CrmDocumentRef | undefined {
  const id = idText(doc.id)
  if (!id) return undefined
  const number = kind === 'invoice' && doc.status === 'draft' ? null : textOrNull(doc.number, 64)
  return { id, ref: number }
}

/**
 * Le devis ou la facture créé pour cette référence du site. D'abord la
 * recherche globale de Sellsy (sujet indexé), chaque candidat relu ; puis,
 * si l'index ne rend rien, les 100 derniers documents, sujet comparé ici.
 */
async function findDocument(session: CrmApiSession, kind: DocumentKind, reference: string): Promise<CrmDocumentRef | undefined> {
  const { path, searchType, what } = documentPaths[kind]
  if (!reference.trim()) return undefined
  if (searchable(reference)) {
    // À vérifier sur un compte de test : que la recherche globale trouve bien un document par un mot de son sujet.
    const found = rec(
      await sellsy(session, { path: '/search', query: { q: reference, type: [searchType], limit: '20' } }, what),
    )
    const candidates = list(found.data)
      .filter((hit) => subjectCarries(hit.name, reference))
      .map((hit) => idText(rec(hit.object).id) ?? idText(hit.id))
      .filter((id): id is string => Boolean(id && /^\d+$/.test(id)))
    for (const id of candidates.slice(0, 5)) {
      const doc = rec(await sellsy(session, { path: `${path}/${id}`, notFoundIsEmpty: true }, what))
      if (subjectCarries(doc.subject, reference)) return documentRef(kind, doc)
    }
  }
  const recent = await searchPage(session, `${path}/search`, {}, { direction: 'desc', fields: ['id', 'subject', 'number', 'status'] }, what)
  const doc = recent.data.find((item) => subjectCarries(item.subject, reference))
  return doc ? documentRef(kind, doc) : undefined
}

/**
 * La note interne (à relire, lignes sans prix…) : un commentaire du document,
 * que le client ne voit pas. Le document est déjà créé : un commentaire
 * refusé ne le refait pas (un nouvel envoi le retrouverait par `find`).
 */
async function addPrivateNote(session: CrmApiSession, type: DocumentKind, id: string, note: string | null): Promise<void> {
  if (!note?.trim()) return
  try {
    await sellsy(
      session,
      { method: 'POST', path: '/comments', json: { description: note.trim(), related: [{ type, id: Number(id) }] } },
      'Note interne du document',
    )
  } catch {
    // Sans effet sur le document : la note reste au site.
  }
}

function documentBody(input: CrmDocumentInput, rows: Raw[], what: string): Raw {
  const body: Raw = {
    date: input.issuedOn,
    subject: subjectOf(input),
    currency: input.currency,
    related: [{ type: 'company', id: numericId(input.companyId, what) }],
    rows,
  }
  // À vérifier sur un compte de test : la note de Sellsy est mise en page (HTML) ; un texte brut garde-t-il ses retours à la ligne ?
  if (input.publicNote?.trim()) body.note = input.publicNote.trim()
  return body
}

/** Issue d'un devis de Sellsy. `expired` reste en attente : la validité est tenue par le site. */
export function estimateOutcome(status: unknown): CrmQuoteOutcome {
  switch (status) {
    case 'accepted':
    case 'advanced':
    case 'partialinvoiced':
    case 'invoiced':
      return 'accepted'
    case 'refused':
    case 'cancelled':
      return 'refused'
    default:
      return 'open'
  }
}

/** Sellsy ne facture qu'une société cliente : un prospect est converti (`POST /companies/{id}/convert`). */
async function ensureClient(session: CrmApiSession, companyId: string): Promise<void> {
  const id = numericId(companyId, 'Lecture de la société')
  const company = rec(await sellsy(session, { path: `/companies/${id}` }, 'Lecture de la société'))
  if (company.type === 'client') return
  if (company.type === 'prospect') {
    await sellsy(
      session,
      { method: 'POST', path: `/companies/${id}/convert`, json: { target: 'client', also_enable_custom_fields_on_target: { mode: 'none' } } },
      'Passage du prospect en client',
    )
    return
  }
  throw new CrmApiError(`La société ${companyId} est un fournisseur dans ${LABEL} : une facture ne peut pas lui être adressée.`)
}

/* ------------------------------------------------------------------------ */
/* Lecture : tiers                                                          */
/* ------------------------------------------------------------------------ */

const digitsOf = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/[\s.\-]/g, '') : '')

/** Texte d'une ligne, coupé à `max` : ce qui dépasse le lecteur du site serait refusé entier. */
function oneLine(value: unknown, max: number): string | null {
  return textOrNull(typeof value === 'string' ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ') : value, max)
}

function phoneOf(...values: unknown[]): string | null {
  for (const value of values) {
    const text = oneLine(value, 200)
    if (text && text.length <= 40) return text
  }
  return null
}

function contactBody(contact: Raw, billingContactId: string | undefined): Raw | undefined {
  const id = idText(contact.id)
  const name = oneLine([contact.first_name, contact.last_name].filter((part) => typeof part === 'string' && part.trim()).join(' '), 255)
  if (!id || !name || contact.is_archived === true) return undefined
  return {
    dolibarrId: id,
    nom: name,
    fonction: oneLine(contact.position, 255),
    email: oneLine(contact.email, 254),
    telephone: phoneOf(contact.phone_number, contact.mobile_number),
    facturation: billingContactId !== undefined && id === billingContactId,
  }
}

/** Le corps de `POST /api/dolibarr/tiers` pour une société de Sellsy. */
export function companyBody(company: Raw, contacts: readonly Raw[]): CrmSiteBody | undefined {
  const id = idText(company.id)
  const name = oneLine(company.name, 255)
  if (!id || !name) return undefined
  const legal = rec(company.legal_france)
  const siret = digitsOf(legal.siret)
  const siren = digitsOf(legal.siren)
  const validSiret = /^\d{14}$/.test(siret) ? siret : null
  const validSiren = !validSiret && /^\d{9}$/.test(siren) ? siren : null
  const address = rec(rec(company._embed).invoicing_address)
  const country = typeof address.country_code === 'string' && /^[A-Za-z]{2}$/.test(address.country_code) ? address.country_code.toUpperCase() : 'FR'
  const billing = idText(company.invoicing_contact_id)
  return {
    dolibarrId: id,
    reference: oneLine(company.reference, 64),
    statut: company.is_archived === true ? 'ferme' : company.type === 'client' ? 'client' : 'prospect',
    nom: name,
    formeJuridique: oneLine(legal.company_type, 100),
    siret: validSiret,
    siren: validSiren,
    numeroTva: oneLine(legal.vat, 32),
    email: oneLine(company.email, 254),
    telephone: phoneOf(company.phone_number, company.mobile_number),
    adresse: {
      ligne1: oneLine(address.address_line_1, 255),
      ligne2: oneLine([address.address_line_2, address.address_line_3].filter((part) => typeof part === 'string' && part.trim()).join(' '), 255),
      codePostal: oneLine(address.postal_code, 20),
      ville: oneLine(address.city, 120),
      pays: country,
    },
    contacts: contacts
      .map((contact) => contactBody(contact, billing))
      .filter((contact): contact is Raw => Boolean(contact))
      .slice(0, MAX_CONTACTS),
  }
}

/** Les contacts rattachés à ces sociétés, rangés par société. */
async function contactsByCompany(session: CrmApiSession, companyIds: readonly string[]): Promise<Map<string, Raw[]>> {
  const byCompany = new Map<string, Raw[]>()
  if (companyIds.length === 0) return byCompany
  const wanted = new Set(companyIds)
  let offset: string | null = null
  for (let page = 0; page < MAX_CONTACT_PAGES; page += 1) {
    const result = await searchPage(
      session,
      '/contacts/search',
      { companies: companyIds.map(Number) },
      { offset, embed: ['company'] },
      'Lecture des contacts',
    )
    for (const contact of result.data) {
      for (const company of list(rec(contact._embed).company)) {
        const companyId = idText(company.id)
        if (!companyId || !wanted.has(companyId)) continue
        const contacts = byCompany.get(companyId) ?? []
        if (!contacts.some((known) => idText(known.id) === idText(contact.id))) contacts.push(contact)
        byCompany.set(companyId, contacts)
      }
    }
    offset = result.next
    if (!offset) break
  }
  return byCompany
}

async function pullThirdParties(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const filters: Raw = { type: ['client', 'prospect'] }
  if (query.since) filters.updated_at = { start: query.since.toISOString() }
  const page = await searchPage(session, '/companies/search', filters, { offset: query.page, embed: ['invoicing_address'] }, 'Lecture des sociétés')
  const ids = page.data.map((company) => idText(company.id)).filter((id): id is string => Boolean(id && /^\d+$/.test(id)))
  const contacts = await contactsByCompany(session, ids)
  const items: CrmSiteBody[] = []
  const skipped: string[] = []
  for (const company of page.data) {
    const id = idText(company.id)
    const body = companyBody(company, id ? (contacts.get(id) ?? []) : [])
    if (body) items.push(body)
    else skipped.push(`Société ${id ?? '?'} de ${LABEL} sans nom : écartée.`)
  }
  return { items, next: page.next, skipped }
}

/* ------------------------------------------------------------------------ */
/* Lecture : catalogue                                                      */
/* ------------------------------------------------------------------------ */

/** Unités qui disent un abonnement mensuel : code UN/ECE « MON », ou libellé « mois ». */
async function monthlyUnits(session: CrmApiSession): Promise<Set<string>> {
  const units = new Set<string>()
  const body = rec(await sellsy(session, { path: '/units', query: { limit: String(PAGE) }, notFoundIsEmpty: true }, 'Lecture des unités'))
  for (const unit of list(body.data)) {
    const id = idText(unit.id)
    const code = rec(unit.parameters).code
    const label = typeof unit.label === 'string' ? unit.label.trim().toLowerCase() : ''
    if (id && (code === 'MON' || /^(mois|month|mensuel|par mois)$/.test(label))) units.add(id)
  }
  return units
}

export function productRecord(item: Raw, taxRates: ReadonlyMap<string, number | undefined>, monthly: ReadonlySet<string>): CrmProductRecord | undefined {
  const crmId = idText(item.id)
  const ref = oneLine(item.reference, 128)
  if (!crmId || !ref) return undefined
  const taxId = idText(item.tax_id)
  const unitId = idText(item.unit_id)
  const archived = item.is_archived === true
  return {
    crmId,
    ref,
    label: oneLine(item.name, 255) ?? ref,
    description: textOrNull(item.description, 2000),
    priceCents: decimalToCents(item.reference_price_taxes_exc) ?? null,
    vatRateBp: (taxId ? taxRates.get(taxId) : undefined) ?? null,
    isService: item.type === 'service',
    monthly: unitId !== undefined && monthly.has(unitId),
    active: !archived,
    removed: archived,
  }
}

async function pullProducts(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmProductRecord>> {
  // Sellsy ne filtre pas son catalogue par date de mise à jour : `since` est
  // ignoré, tout est relu (un centre a quelques dizaines d'articles).
  const page = await searchPage(session, '/items/search', { type: ['product', 'service'] }, { offset: query.page }, 'Lecture du catalogue')
  const taxRates = new Map((await loadTaxes(session)).map((tax) => [String(tax.id), tax.rateBp]))
  const monthly = await monthlyUnits(session)
  const items: CrmProductRecord[] = []
  const skipped: string[] = []
  for (const item of page.data) {
    const record = productRecord(item, taxRates, monthly)
    if (record) items.push(record)
    else skipped.push(`Article ${idText(item.id) ?? '?'} de ${LABEL} sans référence : ignoré.`)
  }
  return { items, next: page.next, skipped }
}

/* ------------------------------------------------------------------------ */
/* Lecture : factures émises                                                */
/* ------------------------------------------------------------------------ */

const invoiceStatuses: Record<string, string> = {
  due: 'a_payer',
  late: 'a_payer',
  payinprogress: 'a_payer',
  paid: 'payee',
  cancelled: 'abandonnee',
  draft: 'brouillon',
}

const dayOf = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null)

/** Le corps de `POST /api/dolibarr/factures` pour une facture de Sellsy ; une phrase si elle est illisible. */
export function invoiceBody(invoice: Raw): { body: CrmSiteBody } | { skipped: string } {
  const id = idText(invoice.id) ?? '?'
  const number = oneLine(invoice.number, 64)
  const label = `Facture ${number ?? id} de ${LABEL}`
  const status = typeof invoice.status === 'string' ? invoiceStatuses[invoice.status] : undefined
  if (!status) return { skipped: `${label} : état « ${shortExternalText(String(invoice.status ?? ''), 30)} » inconnu, ignorée.` }
  if (status === 'brouillon') return { body: { dolibarrId: id, statut: 'brouillon' } }
  const company = list(invoice.related).find((related) => related.type === 'company')
  const companyId = company ? idText(company.id) : undefined
  if (!companyId) return { skipped: `${label} : adressée à un particulier, pas à une société, ignorée.` }
  if (!number) return { skipped: `${label} : sans numéro, ignorée.` }
  const date = dayOf(invoice.date)
  if (!date) return { skipped: `${label} : sans date, ignorée.` }
  const due = dayOf(invoice.due_date)
  const amounts = rec(invoice.amounts)
  const excl = decimalToCents(amounts.total_excl_tax)
  const incl = decimalToCents(amounts.total_incl_tax)
  if (excl === undefined || incl === undefined || excl < 0 || incl < 0) return { skipped: `${label} : montants illisibles, ignorée.` }
  let remaining: number | null = null
  if (status === 'a_payer') {
    const left = decimalToCents(amounts.total_remaining_due_incl_tax)
    remaining = left === undefined ? null : Math.min(Math.max(left, 0), incl)
  }
  const publicLink = rec(invoice.public_link)
  // À vérifier sur un compte de test : le lien public (page de la facture) et `pdf_link` s'ouvrent-ils sans session Sellsy ?
  const pdf = (publicLink.enabled === true ? readPdfUrl(publicLink.url) : null) ?? readPdfUrl(invoice.pdf_link) ?? null
  const currency = typeof invoice.currency === 'string' && /^[A-Za-z]{3}$/.test(invoice.currency) ? invoice.currency.toUpperCase() : 'EUR'
  return {
    body: {
      dolibarrId: id,
      tiersDolibarrId: companyId,
      numero: number,
      type: 'facture',
      statut: status,
      date,
      echeance: due && due >= date ? due : null,
      montantHtCentimes: excl,
      montantTtcCentimes: incl,
      resteAPayerCentimes: remaining,
      devise: currency,
      pdf,
    },
  }
}

async function pullInvoices(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  // Les brouillons ne sont pas relus : ce sont ceux que le site a créés, que l'équipe n'a pas encore validés.
  const filters: Raw = { status: ['due', 'payinprogress', 'paid', 'late', 'cancelled'] }
  if (query.since) filters.updated = { start: query.since.toISOString() }
  const page = await searchPage(session, '/invoices/search', filters, { offset: query.page }, 'Lecture des factures')
  const items: CrmSiteBody[] = []
  const skipped: string[] = []
  for (const invoice of page.data) {
    const read = invoiceBody(invoice)
    if ('body' in read) items.push(read.body)
    else skipped.push(read.skipped)
  }
  return { items, next: page.next, skipped }
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

async function findCompanyBy(session: CrmApiSession, filters: Raw, accept: (company: Raw) => boolean): Promise<string | undefined> {
  const page = await searchPage(session, '/companies/search', { type: ['client', 'prospect'], ...filters }, { limit: 25 }, 'Recherche de la société')
  const found = page.data.find(accept)
  return found ? idText(found.id) : undefined
}

export const sellsyConnector: CrmApiConnector = {
  id: 'sellsy',
  label: LABEL,
  credentialFields: [
    {
      name: 'clientId',
      label: 'Identifiant client (Client ID)',
      help: 'Dans Sellsy : Réglages > Portail développeur > API v2, accès de type « Personnel ».',
      secret: false,
      kind: 'text',
    },
    {
      name: 'clientSecret',
      label: 'Secret client (Client Secret)',
      help: 'Affiché une seule fois à la création de l’accès API : le copier aussitôt.',
      secret: true,
      kind: 'text',
    },
  ],
  keyPageUrl: 'https://help.sellsy.com/fr/articles/5876615-types-d-acces-api',
  setupSteps: [
    'Dans Sellsy, ouvrir Réglages > Portail développeur > API v2, puis créer un accès API.',
    'Choisir le type « Personnel » (connexion de serveur à serveur) et l’associer à un collaborateur qui gère les sociétés, le catalogue, les devis et les factures : ses droits et sa licence s’appliquent à l’accès.',
    'Cocher les droits en lecture et en écriture sur les sociétés, les contacts, les devis, les factures et les commentaires, en lecture sur le catalogue (articles), les taxes, la recherche et les droits de l’accès (scopes).',
    'Enregistrer, puis copier l’identifiant client (Client ID) et le secret (Client Secret) : Sellsy n’affiche le secret qu’une fois.',
    'Les coller ici, enregistrer, puis tester la connexion.',
  ],
  limits: [
    'Sellsy n’a pas de contrat d’occupation : ses abonnements sont des factures récurrentes, sans ressource ni période d’occupation. Les contrats se tiennent sur le site.',
    'Les avoirs de Sellsy ne sont pas relus : l’espace client montre les factures, payées, à payer ou annulées.',
    'Les factures adressées à un particulier (fiche « particulier » de Sellsy) ne sont pas relues : le site ne relit que les sociétés.',
    'Le catalogue est relu en entier à chaque passage : Sellsy ne le filtre pas par date de mise à jour.',
    'La note interne d’un devis ou d’une facture devient un commentaire du document dans Sellsy, que le client ne voit pas.',
    'La création de factures par l’API de Sellsy est encore en bêta chez Sellsy : les factures restent en brouillon, à valider par l’équipe dans Sellsy.',
  ],

  async test(session) {
    try {
      const body = await sellsy(session, { path: '/scopes' }, 'Test de connexion')
      const scopes = Array.isArray(body) ? body.filter((scope): scope is string => typeof scope === 'string') : []
      // À vérifier sur un compte de test : que `GET /scopes` rend bien les droits de l'accès sous ces noms.
      const missing = scopes.some((scope) => /\.(read|write)$/.test(scope)) ? REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope)) : []
      if (missing.length > 0) {
        return {
          ok: true,
          statusCode: 200,
          message: `Connexion à ${LABEL} réussie, mais l’accès API n’a pas ces droits : ${missing.join(', ')}. Les ajouter dans Sellsy (Réglages > Portail développeur).`,
        }
      }
      return { ok: true, statusCode: 200, message: `Connexion à ${LABEL} réussie.` }
    } catch (error) {
      if (error instanceof CrmApiError) return { ok: false, statusCode: error.status, message: error.message }
      return { ok: false, statusCode: null, message: `${LABEL} ne répond pas : ${shortExternalText(error instanceof Error ? error.message : String(error), 200)}` }
    }
  },

  companies: {
    async find(session, by) {
      const siret = by.siret ? digitsOf(by.siret) : ''
      if (searchable(siret)) {
        const id = await findCompanyBy(session, { siret }, (company) => digitsOf(rec(company.legal_france).siret) === siret)
        if (id) return id
      }
      const siren = by.siren ? digitsOf(by.siren) : siret.slice(0, 9)
      if (/^\d{9}$/.test(siren)) {
        // Sellsy ne filtre pas ses sociétés par SIREN : la recherche globale
        // propose des candidats, leur SIREN (ou SIRET) est vérifié ici.
        // À vérifier sur un compte de test : que la recherche globale indexe le SIREN des sociétés.
        const found = rec(await sellsy(session, { path: '/search', query: { q: siren, type: ['company'], limit: '10' } }, 'Recherche de la société'))
        const ids = list(found.data)
          .map((hit) => idText(rec(hit.object).id) ?? idText(hit.id))
          .filter((id): id is string => Boolean(id && /^\d+$/.test(id)))
        if (ids.length > 0) {
          const id = await findCompanyBy(session, { id: ids.map(Number) }, (company) => {
            const legal = rec(company.legal_france)
            return digitsOf(legal.siren) === siren || digitsOf(legal.siret).startsWith(siren)
          })
          if (id) return id
        }
      }
      const email = by.email?.trim().toLowerCase()
      if (searchable(email)) {
        const id = await findCompanyBy(session, { email }, (company) => sameText(company.email, email))
        if (id) return id
      }
      const name = by.name.trim()
      if (searchable(name)) {
        const id = await findCompanyBy(session, { name }, (company) => sameText(company.name, name))
        if (id) return id
      }
      return undefined
    },

    async create(session, input: CrmCompanyInput) {
      const legal: Raw = {}
      if (input.siret) legal.siret = input.siret
      if (input.siren ?? input.siret) legal.siren = input.siren ?? input.siret!.slice(0, 9)
      if (input.vatNumber) legal.vat = input.vatNumber
      const body: Raw = { type: input.customer ? 'client' : 'prospect', name: input.name.slice(0, 250) }
      if (input.email) body.email = input.email
      if (input.phone) body.phone_number = input.phone
      if (Object.keys(legal).length > 0) body.legal_france = legal
      const id = createdId(await sellsy(session, { method: 'POST', path: '/companies', json: body }, 'Création de la société'), 'Création de la société')
      // L'adresse est un objet à part dans Sellsy ; elle sert de facturation et de livraison.
      if (input.addressLine1 && input.postalCode && input.city) {
        const address: Raw = {
          name: 'Siège',
          address_line_1: input.addressLine1,
          postal_code: input.postalCode,
          city: input.city,
          country_code: input.country || 'FR',
          is_invoicing_address: true,
          is_delivery_address: true,
        }
        if (input.addressLine2) address.address_line_2 = input.addressLine2
        await sellsy(session, { method: 'POST', path: `/companies/${id}/addresses`, json: address }, 'Adresse de la société')
      }
      return id
    },
  },

  contacts: {
    async find(session, companyId, email) {
      const wanted = email.trim().toLowerCase()
      if (!searchable(wanted)) return undefined
      const page = await searchPage(
        session,
        '/contacts/search',
        { companies: [numericId(companyId, 'Recherche du contact')], email: wanted },
        { limit: 10 },
        'Recherche du contact',
      )
      const found = page.data.find((contact) => sameText(contact.email, wanted))
      return found ? idText(found.id) : undefined
    },

    async create(session, companyId, input) {
      const company = numericId(companyId, 'Création du contact')
      const lastName = input.lastName.trim() || input.firstName.trim() || input.email?.split('@')[0] || 'Contact'
      const body: Raw = { last_name: lastName.slice(0, 100) }
      if (input.firstName.trim() && input.lastName.trim()) body.first_name = input.firstName.trim().slice(0, 100)
      if (input.email) body.email = input.email.trim().toLowerCase()
      if (input.phone) body.phone_number = input.phone
      const id = createdId(await sellsy(session, { method: 'POST', path: '/contacts', json: body }, 'Création du contact'), 'Création du contact')
      await sellsy(session, { method: 'POST', path: `/companies/${company}/contacts/${id}`, json: {} }, 'Rattachement du contact à la société')
      return id
    },
  },

  products: {
    async find(session, ref): Promise<CrmFoundProduct | undefined> {
      const wanted = ref.trim()
      if (!searchable(wanted)) return undefined
      const page = await searchPage(
        session,
        '/items/search',
        { reference: wanted, type: ['product', 'service'] },
        { limit: 25 },
        `Recherche du produit « ${shortExternalText(wanted, 80)} »`,
      )
      const item = page.data.find((candidate) => sameText(candidate.reference, wanted))
      const id = item ? idText(item.id) : undefined
      if (!item || !id) return undefined
      const taxId = idText(item.tax_id)
      let vatRateBp: number | null = null
      if (taxId && /^\d+$/.test(taxId)) {
        const tax = rec(await sellsy(session, { path: `/taxes/${taxId}`, notFoundIsEmpty: true }, 'Lecture de la taxe du produit'))
        vatRateBp = percentToBasisPoints(tax.rate) ?? null
      }
      return { id, priceCents: decimalToCents(item.reference_price_taxes_exc) ?? null, vatRateBp }
    },
  },

  quotes: {
    find(session, reference) {
      return findDocument(session, 'estimate', reference)
    },

    async create(session, input) {
      const what = `Création du devis ${input.reference}`
      const body = documentBody(input, await rowsOf(session, input.lines), what)
      if (input.validUntil) body.expiry_date = input.validUntil
      if (input.contactId) body.contact_id = numericId(input.contactId, what)
      // Sans `status`, Sellsy crée le devis en brouillon.
      const created = await sellsy(session, { method: 'POST', path: '/estimates', json: body }, what)
      const id = createdId(created, what)
      await addPrivateNote(session, 'estimate', id, input.privateNote)
      return { id, ref: textOrNull(rec(created).number, 64) }
    },

    async outcome(session, id) {
      const estimate = await sellsy(session, { path: `/estimates/${numericId(id, 'Lecture du devis')}`, notFoundIsEmpty: true }, 'Lecture du devis')
      if (estimate === null) return 'missing'
      return estimateOutcome(rec(estimate).status)
    },

    async close(session, id, accepted, note) {
      const estimateId = numericId(id, 'Issue du devis')
      const estimate = await sellsy(session, { path: `/estimates/${estimateId}`, notFoundIsEmpty: true }, 'Lecture du devis')
      if (estimate === null) throw new CrmApiError(`Issue du devis : le devis ${id} n’existe plus dans ${LABEL}.`, 404)
      const wanted = accepted ? 'accepted' : 'refused'
      // Déjà reporté (envoi rejoué) : rien à refaire.
      if (estimateOutcome(rec(estimate).status) === wanted) return
      // À vérifier sur un compte de test : que Sellsy accepte de passer un devis brouillon directement à « accepté » ou « refusé ».
      await sellsy(session, { method: 'PUT', path: `/estimates/${estimateId}/status`, json: { status: wanted } }, 'Issue du devis')
      await addPrivateNote(session, 'estimate', id, note)
    },
  },

  invoices: {
    find(session, reference) {
      return findDocument(session, 'invoice', reference)
    },

    async createDraft(session, input) {
      const what = `Création de la facture brouillon ${input.reference}`
      await ensureClient(session, input.companyId)
      const body = documentBody(input, await rowsOf(session, input.lines), what)
      if (input.contactId) (body.related as Raw[]).push({ type: 'contact', id: numericId(input.contactId, what) })
      // Ni `number` ni validation : la facture reste un brouillon (`POST /invoices/{id}/validate` n'est jamais appelé).
      const created = rec(await sellsy(session, { method: 'POST', path: '/invoices', json: body }, what))
      const id = createdId(created, what)
      if (created.status !== undefined && created.status !== 'draft') {
        throw new CrmApiError(
          `${what} : ${LABEL} l’a créée à l’état « ${shortExternalText(String(created.status), 30)} » au lieu de brouillon. La vérifier dans Sellsy : le site ne valide jamais une facture.`,
          null,
          body,
          'POST /v2/invoices',
        )
      }
      await addPrivateNote(session, 'invoice', id, input.privateNote)
      return { id, ref: null }
    },
  },

  pull: {
    third_parties: pullThirdParties,
    products: pullProducts,
    invoices: pullInvoices,
  },
}
