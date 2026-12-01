import { shortExternalText } from '../connecteurs.ts'
import { readPdfUrl } from '../factures.ts'
import {
  basisPointsToPercent,
  callCrm,
  centsToNumber,
  CrmApiError,
  crmFailureMessage,
  decimalToCents,
  expectCrm,
  idText,
  percentToBasisPoints,
  SAFE_SEARCH_VALUE,
  textOrNull,
  type CrmApiConnector,
  type CrmApiSession,
  type CrmCompanyInput,
  type CrmDocumentInput,
  type CrmDocumentRef,
  type CrmLineInput,
  type CrmProductRecord,
  type CrmPullPage,
  type CrmQuoteOutcome,
  type CrmSiteBody,
} from './commun.ts'

/**
 * Axonaut (ADR 102) : le site appelle l'API v2 d'Axonaut
 * (`https://axonaut.com/api/v2`, documentation : https://axonaut.com/api/v2/doc),
 * avec la clé du compte dans l'en-tête `userApiKey`.
 *
 * Ce que fait le connecteur, flux par flux :
 *
 * - **Devis** : entreprise retrouvée ou créée (`/companies`), contact
 *   (`/employees`), produits retrouvés par leur code (`/products`), puis le
 *   devis (`POST /quotations`). Le devis d'Axonaut n'a ni titre ni référence
 *   libre à l'écriture : la référence du site est portée par le **chapitre**
 *   de ses lignes (le titre du devis), qu'Axonaut rend à la lecture
 *   (`quotation_lines[].chapter`) — c'est ce que `find` relit. L'issue se lit
 *   dans `status` (`accepted`, `refused`, `pending`) et se reporte par
 *   `PATCH /quotations/{id}/accepted` ou `/refused`.
 * - **Factures brouillon** : **non**. `POST /invoices` crée une facture
 *   définitive, numérotée (« date has to be posterior to last invoice's
 *   date »), sans aucun état brouillon : le site ne doit jamais émettre une
 *   vraie facture (ADR 101), `invoices` reste donc absent. (Les « prévisions
 *   de facturation » d'une commande, `/contracts/{id}/forecasts`, ne sont pas
 *   des brouillons de facture : non utilisées.)
 * - **Tiers** : `GET /companies`, actives puis archivées (`is_disabled`),
 *   avec leurs employés.
 * - **Contrats** : les « commandes » d'Axonaut (`GET /contracts`) à
 *   facturation récurrente dont une ligne porte un tarif ou un service
 *   reconnu (voir `contractBody`).
 * - **Produits** : `GET /products`, désactivés compris.
 * - **Factures émises** : `GET /invoices`, filtrées par date de mise à jour.
 *
 * Pagination : Axonaut numérote ses pages dans l'en-tête `page` et ne laisse
 * pas choisir leur taille. Le curseur rendu au moteur (`page:décalage`)
 * découpe chaque page d'Axonaut en tranches de 100 au plus. La fin se voit à
 * une page vide.
 */

const BASE = 'https://axonaut.com/api/v2'
const LABEL = 'Axonaut'

/** Taille d'une page rendue au moteur. */
const CHUNK = 100
/** Pages d'Axonaut lues au plus pour retrouver un devis par sa référence. */
const MAX_FIND_PAGES = 20
/**
 * Fenêtre où `quotes.find` cherche un devis par sa référence : Axonaut ne
 * cherche pas dans le texte d'un devis, le connecteur relit ceux datés de
 * ces derniers jours. Un envoi se rejoue dans l'heure qui suit, pas des mois
 * après.
 */
const FIND_WINDOW_DAYS = 120

type Raw = Record<string, unknown>

const rec = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {})
const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.map(rec) : [])
const same = (a: unknown, b: string) => typeof a === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase()

/* ------------------------------------------------------------------------ */
/* Appels                                                                   */
/* ------------------------------------------------------------------------ */

function apiKey(session: CrmApiSession): string {
  const key = session.credentials.apiKey?.trim()
  if (!key) throw new CrmApiError('Clé d’API Axonaut absente : la saisir dans Réglages > Connexion au CRM.')
  return key
}

type AxonautCall = {
  method?: 'GET' | 'POST' | 'PATCH'
  path: string
  query?: Record<string, string | undefined>
  json?: unknown
  page?: number
  notFoundIsEmpty?: boolean
}

function urlOf(path: string, query: Record<string, string | undefined> = {}): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, value)
  const text = params.toString()
  return `${BASE}${path}${text ? `?${text}` : ''}`
}

function headersOf(session: CrmApiSession, page?: number): Record<string, string> {
  const headers: Record<string, string> = { userApiKey: apiKey(session) }
  if (page !== undefined) headers.page = String(page)
  return headers
}

async function axonaut(session: CrmApiSession, call: AxonautCall, what: string): Promise<unknown> {
  return expectCrm(
    session,
    { method: call.method ?? 'GET', url: urlOf(call.path, call.query), headers: headersOf(session, call.page), json: call.json },
    what,
    LABEL,
    { notFoundIsEmpty: call.notFoundIsEmpty },
  )
}

function createdId(body: unknown, what: string): string {
  const id = idText(rec(body).id)
  if (!id) throw new CrmApiError(`${what} : ${LABEL} n’a pas rendu d’identifiant.`)
  return id
}

/** Identifiant numérique d'Axonaut, tel que ses corps l'attendent. */
function numericId(id: string, what: string): number {
  if (!/^\d{1,15}$/.test(id)) throw new CrmApiError(`${what} : « ${shortExternalText(id, 30)} » n’est pas un identifiant ${LABEL}.`)
  return Number(id)
}

/** Instant au format RFC 3339 sans millisecondes, comme Axonaut l'écrit. */
function rfc3339(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00')
}

/**
 * Jour du centre `AAAA-MM-JJ` vers une date RFC 3339. Midi UTC : le jour ne
 * bascule dans aucun fuseau européen.
 */
function dayToRfc3339(day: string, what: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new CrmApiError(`${what} : date « ${shortExternalText(day, 20)} » illisible (AAAA-MM-JJ attendu).`)
  return `${day}T12:00:00+00:00`
}

/** `AAAA-MM-JJ` d'une date rendue par Axonaut (`2022-05-31` ou `2022-05-31T10:00:00+02:00`), ou nul. */
function dayOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim())
  return match ? match[1]! : null
}

/** `JJ/MM/AAAA`, le format des filtres de date des factures et des commandes. */
function frenchDay(date: Date): string {
  const iso = date.toISOString().slice(0, 10)
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
}

/**
 * Filtre « modifié depuis » : Axonaut ne filtre qu'au jour, la veille de
 * `since` couvre le jour entier et les fuseaux.
 */
function updatedAfter(since: Date | null): string | undefined {
  return since ? frenchDay(new Date(since.getTime() - 86_400_000)) : undefined
}

/* ------------------------------------------------------------------------ */
/* Pagination                                                               */
/* ------------------------------------------------------------------------ */

type Cursor = { page: number; offset: number }

function readCursor(text: string | null): Cursor {
  const match = text ? /^(\d{1,6}):(\d{1,6})$/.exec(text) : null
  if (!match) return { page: 1, offset: 0 }
  return { page: Math.max(1, Number(match[1])), offset: Number(match[2]) }
}

const cursorText = (cursor: Cursor) => `${cursor.page}:${cursor.offset}`

type Mapped<T> = { item?: T; skipped?: string }

/**
 * Une tranche d'une page d'Axonaut. `next` nul : la page lue était vide,
 * tout est lu.
 */
async function readSlice<T>(
  session: CrmApiSession,
  call: { path: string; query: Record<string, string | undefined> },
  what: string,
  cursor: Cursor,
  map: (raw: Raw) => Mapped<T>,
): Promise<{ items: T[]; skipped: string[]; next: Cursor | null }> {
  const body = await axonaut(session, { ...call, page: cursor.page, notFoundIsEmpty: true }, what)
  const rows = list(body)
  if (rows.length === 0) return { items: [], skipped: [], next: null }
  const items: T[] = []
  const skipped: string[] = []
  for (const raw of rows.slice(cursor.offset, cursor.offset + CHUNK)) {
    const mapped = map(raw)
    if (mapped.item !== undefined) items.push(mapped.item)
    if (mapped.skipped) skipped.push(mapped.skipped)
  }
  const next = cursor.offset + CHUNK < rows.length ? { page: cursor.page, offset: cursor.offset + CHUNK } : { page: cursor.page + 1, offset: 0 }
  return { items, skipped, next }
}

function pageOf<T>(slice: { items: T[]; skipped: string[]; next: Cursor | null }): CrmPullPage<T> {
  return { items: slice.items, next: slice.next ? cursorText(slice.next) : null, ...(slice.skipped.length ? { skipped: slice.skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Pays                                                                     */
/* ------------------------------------------------------------------------ */

/**
 * Axonaut tient le pays en toutes lettres (« France »). Les pays voisins
 * d'un centre français ; un autre pays part sous son code ISO, et se relit
 * sans pays (France par défaut sur le site).
 */
const countryNames: Record<string, string> = {
  FR: 'France',
  BE: 'Belgique',
  CH: 'Suisse',
  LU: 'Luxembourg',
  MC: 'Monaco',
  DE: 'Allemagne',
  ES: 'Espagne',
  IT: 'Italie',
  GB: 'Royaume-Uni',
  NL: 'Pays-Bas',
  PT: 'Portugal',
  IE: 'Irlande',
  AT: 'Autriche',
  US: 'États-Unis',
  CA: 'Canada',
}

const countryAliases: Record<string, string> = {
  belgium: 'BE',
  switzerland: 'CH',
  germany: 'DE',
  spain: 'ES',
  italy: 'IT',
  'united kingdom': 'GB',
  'royaume uni': 'GB',
  netherlands: 'NL',
  ireland: 'IE',
  austria: 'AT',
  'united states': 'US',
  'etats unis': 'US',
}

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim()

/** « France », « FR », « Belgium » → code ISO ; nul si inconnu. */
export function countryCode(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim()
  if (/^[A-Za-z]{2}$/.test(text)) return text.toUpperCase()
  const wanted = plain(text)
  const byName = Object.entries(countryNames).find(([, name]) => plain(name) === wanted)?.[0]
  return byName ?? countryAliases[wanted] ?? null
}

/* ------------------------------------------------------------------------ */
/* Entreprises et contacts                                                  */
/* ------------------------------------------------------------------------ */

function companyBody(input: CrmCompanyInput): Raw {
  const street = [input.addressLine1, input.addressLine2].filter((line): line is string => Boolean(line?.trim())).join('\n')
  // L'entreprise d'Axonaut n'a ni courriel ni téléphone (ils sont portés par
  // ses employés) : ceux du site sont gardés en commentaire, pour l'équipe.
  const reach = [input.email && `Courriel : ${input.email}`, input.phone && `Téléphone : ${input.phone}`].filter(Boolean).join('\n')
  return {
    name: input.name,
    is_customer: input.customer,
    is_prospect: !input.customer,
    address_street: street || undefined,
    address_zip_code: input.postalCode ?? undefined,
    address_city: input.city ?? undefined,
    address_country: countryNames[input.country.toUpperCase()] ?? input.country,
    // Axonaut n'a qu'un champ SIRET : un SIREN seul n'y est pas rangé.
    siret: input.siret ?? undefined,
    intracommunity_number: input.vatNumber ?? undefined,
    comments: reach || undefined,
    currency: 'EUR',
    language: 'fr',
  }
}

const digitsOf = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\D/g, '') : '')

async function findCompanyBySiret(session: CrmApiSession, value: string, matches: (siret: string) => boolean): Promise<string | undefined> {
  // À vérifier sur un compte de test : le filtre `siret` est-il exact ou
  // « contient » ? Le résultat est revérifié ici dans les deux cas.
  const body = await axonaut(session, { path: '/companies', query: { siret: value }, page: 1, notFoundIsEmpty: true }, 'Recherche de l’entreprise')
  const found = list(body).find((company) => matches(digitsOf(company.siret)))
  return found ? idText(found.id) : undefined
}

async function findCompany(session: CrmApiSession, by: { siret: string | null; siren: string | null; email: string | null; name: string }) {
  const safe = (value: string | null | undefined): value is string => Boolean(value && SAFE_SEARCH_VALUE.test(value))
  const siret = by.siret ? digitsOf(by.siret) : null
  if (safe(siret) && siret.length === 14) {
    const id = await findCompanyBySiret(session, siret, (found) => found === siret)
    if (id) return id
  }
  const siren = by.siren ? digitsOf(by.siren) : siret?.slice(0, 9) ?? null
  if (safe(siren) && siren.length === 9) {
    // À vérifier sur un compte de test : un SIREN dans le filtre `siret`
    // ne trouve rien si Axonaut compare à l'identique.
    const id = await findCompanyBySiret(session, siren, (found) => found.length === 14 && found.startsWith(siren))
    if (id) return id
  }
  const email = by.email?.trim().toLowerCase()
  if (safe(email)) {
    const body = await axonaut(session, { path: '/employees', query: { email }, page: 1, notFoundIsEmpty: true }, 'Recherche de l’entreprise')
    const employee = list(body).find((row) => same(row.email, email) && idText(row.company_id))
    if (employee) return idText(employee.company_id)
  }
  const name = by.name.trim()
  if (safe(name)) {
    // `search` cherche les noms qui contiennent le texte : l'égalité se vérifie ici.
    const body = await axonaut(session, { path: '/companies', query: { search: name }, page: 1, notFoundIsEmpty: true }, 'Recherche de l’entreprise')
    const wanted = name.replace(/\s+/g, ' ').toLowerCase()
    const found = list(body).find((company) => typeof company.name === 'string' && company.name.trim().replace(/\s+/g, ' ').toLowerCase() === wanted)
    if (found) return idText(found.id)
  }
  return undefined
}

/* ------------------------------------------------------------------------ */
/* Devis                                                                    */
/* ------------------------------------------------------------------------ */

/** La référence du site apparaît-elle, comme un mot entier, dans ce texte ? */
export function mentionsReference(text: unknown, reference: string): boolean {
  if (typeof text !== 'string' || !reference) return false
  const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{L}\\p{N}-])${escaped}(?![\\p{L}\\p{N}]|-[\\p{L}\\p{N}])`, 'iu').test(text)
}

/** Le chapitre des lignes : le titre du devis, qui porte toujours la référence du site. */
export function chapterOf(input: Pick<CrmDocumentInput, 'reference' | 'title'>): string {
  const title = input.title.trim()
  const chapter = mentionsReference(title, input.reference) ? title : `${input.reference} — ${title}`
  return chapter.slice(0, 255)
}

function lineBody(line: CrmLineInput, chapter: string): Raw {
  return {
    // Sans `id`, Axonaut crée un produit à son catalogue pour la ligne (sa documentation le dit).
    id: line.productId ? numericId(line.productId, 'Création du devis') : undefined,
    name: line.label,
    description: line.description ?? undefined,
    price: centsToNumber(line.unitPriceCents),
    tax_rate: basisPointsToPercent(line.vatRateBp),
    quantity: line.quantity,
    chapter,
    discount_percent: line.discountBp ? basisPointsToPercent(line.discountBp) : undefined,
  }
}

/** Le corps de `POST /quotations`. Montants HT en euros, exacts au centime. */
export function quotationBody(input: CrmDocumentInput): Raw {
  const chapter = chapterOf(input)
  return {
    company_id: numericId(input.companyId, 'Création du devis'),
    date: dayToRfc3339(input.issuedOn, 'Création du devis'),
    expiry_date: input.validUntil ? dayToRfc3339(input.validUntil, 'Création du devis') : undefined,
    comments: input.publicNote ?? undefined,
    products: input.lines.map((line) => lineBody(line, chapter)),
  }
}

/**
 * Une note sur la fiche de l'entreprise (`POST /events`, nature 6) : Axonaut
 * n'a pas de note interne sur un devis.
 */
async function companyNote(session: CrmApiSession, companyId: number, title: string, content: string, what: string): Promise<void> {
  await axonaut(
    session,
    {
      method: 'POST',
      path: '/events',
      json: { company_id: companyId, date: rfc3339(new Date()), nature: 6, title: title.slice(0, 255), content, is_done: false },
    },
    what,
  )
}

function quoteRef(quotation: Raw): CrmDocumentRef | undefined {
  const id = idText(quotation.id)
  return id ? { id, ref: textOrNull(quotation.number, 64) } : undefined
}

/* ------------------------------------------------------------------------ */
/* Lectures                                                                 */
/* ------------------------------------------------------------------------ */

/** Une entreprise d'Axonaut, au format de `POST /api/dolibarr/tiers`. */
export function thirdPartyBody(company: Raw, disabled: boolean): Mapped<CrmSiteBody> {
  const id = idText(company.id)
  if (!id) return { skipped: 'Entreprise sans identifiant : écartée.' }
  // Un fournisseur seul n'est pas un tiers du site.
  if (company.is_customer !== true && company.is_prospect !== true) return {}
  const name = textOrNull(company.name, 255)
  if (!name) return { skipped: `Entreprise ${id} sans nom : écartée.` }

  const number = digitsOf(company.siret)
  const [line1, ...rest] = typeof company.address_street === 'string' ? company.address_street.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : []

  const employees = list(company.employees)
  const seen = new Set<string>()
  const contacts: Raw[] = []
  for (const employee of employees) {
    const contactId = idText(employee.id)
    if (!contactId || seen.has(contactId) || contacts.length >= 200) continue
    seen.add(contactId)
    const fullName = [employee.firstname, employee.lastname].filter((part) => typeof part === 'string' && part.trim()).join(' ').trim()
    contacts.push({
      dolibarrId: contactId,
      nom: (fullName || textOrNull(employee.email) || `Contact ${contactId}`).slice(0, 255),
      fonction: textOrNull(employee.job),
      email: textOrNull(employee.email),
      telephone: textOrNull(employee.phone_number, 40) ?? textOrNull(employee.cellphone_number, 40),
      facturation: employee.is_billing_contact === true,
    })
  }
  // Axonaut ne donne ni courriel ni téléphone à l'entreprise : ceux du
  // contact de facturation en tiennent lieu.
  const billing = employees.find((employee) => employee.is_billing_contact === true)

  return {
    item: {
      dolibarrId: id,
      reference: textOrNull(company.thirdparty_code, 64),
      statut: disabled || company.is_disabled === true ? 'ferme' : company.is_customer === true ? 'client' : 'prospect',
      nom: name,
      formeJuridique: null,
      siret: number.length === 14 ? number : null,
      siren: number.length === 9 ? number : null,
      numeroTva: textOrNull(company.intracommunity_number, 32),
      email: billing ? textOrNull(billing.email) : null,
      telephone: billing ? (textOrNull(billing.phone_number, 40) ?? textOrNull(billing.cellphone_number, 40)) : null,
      adresse: {
        ligne1: line1 ? line1.slice(0, 255) : null,
        ligne2: rest.length ? rest.join(', ').slice(0, 255) : null,
        codePostal: textOrNull(company.address_zip_code, 20),
        ville: textOrNull(company.address_city, 120),
        pays: countryCode(company.address_country),
      },
      contacts,
    },
  }
}

/** Une facture d'Axonaut, au format de `POST /api/dolibarr/factures`. */
export function invoiceBody(invoice: Raw): Mapped<CrmSiteBody> {
  const id = idText(invoice.id)
  if (!id) return { skipped: 'Facture sans identifiant : écartée.' }
  const number = textOrNull(invoice.number, 64)
  const thirdParty = idText(rec(invoice.company).id)
  const date = dayOf(invoice.date)
  // À vérifier sur un compte de test : `total` est le TTC, `tax_amount` la TVA.
  const totalIncl = decimalToCents(invoice.total)
  const tax = decimalToCents(invoice.tax_amount ?? 0)
  if (!number || !thirdParty || !date || totalIncl === undefined || tax === undefined) {
    return { skipped: `Facture ${number ?? id} : numéro, entreprise, date ou montants illisibles, écartée.` }
  }
  const creditNote = totalIncl < 0
  const outstanding = decimalToCents(invoice.outstanding_amount)
  const paid = Boolean(dayOf(invoice.paid_date)) || (!creditNote && totalIncl > 0 && outstanding === 0)
  const due = dayOf(invoice.due_date)
  const pdf = typeof invoice.public_path === 'string' ? readPdfUrl(invoice.public_path) : null
  return {
    item: {
      dolibarrId: id,
      tiersDolibarrId: thirdParty,
      numero: number,
      type: creditNote ? 'avoir' : 'facture',
      statut: paid ? 'payee' : 'a_payer',
      date,
      echeance: due && due >= date ? due : null,
      montantHtCentimes: totalIncl - tax,
      montantTtcCentimes: totalIncl,
      resteAPayerCentimes: !paid && !creditNote && outstanding !== undefined && outstanding >= 0 && outstanding <= totalIncl ? outstanding : null,
      devise: typeof invoice.currency === 'string' && /^[A-Za-z]{3}$/.test(invoice.currency) ? invoice.currency.toUpperCase() : 'EUR',
      pdf: pdf ?? null,
    },
  }
}

const periodWords: Record<number, string> = { 1: 'mensuel', 3: 'trimestriel', 12: 'annuel' }
const usualVatBp = [2000, 1000, 850, 550, 210, 0]

/** Ce qu'une référence de produit dit d'un contrat d'occupation : son type et sa ressource. */
export function contractKindOf(code: string): { type: string; ressource: string | null } | undefined {
  const ref = code.trim().toLowerCase()
  const tariff = /^tarif\.([a-z_]+)\.(?:([^.]+)\.)?[^.]+$/.exec(ref)
  if (tariff) {
    const resource = tariff[2] ?? null
    if (tariff[1] === 'bureau') return { type: 'bureau', ressource: resource }
    if (tariff[1] === 'boite_aux_lettres') return { type: 'domiciliation', ressource: resource }
    if (tariff[1] === 'casier') return { type: 'autre', ressource: resource }
    return undefined
  }
  if (ref.startsWith('domiciliation')) return { type: 'domiciliation', ressource: null }
  if (ref.includes('coworking')) return { type: 'coworking', ressource: null }
  return undefined
}

/**
 * Une commande d'Axonaut, au format de `POST /api/dolibarr/contrats`.
 *
 * Axonaut appelle « contrats » ses commandes : un devis accepté en crée une,
 * même pour une salle louée une heure. Ne devient un contrat du site que la
 * commande facturée **périodiquement** (mensuel, trimestriel ou annuel) dont
 * une ligne porte le tarif d'un bureau, d'une boîte aux lettres ou d'un
 * casier (`tarif.<type>[.<code>].<unité>`, ADR 049), ou un service de
 * domiciliation ou de coworking. Les autres sont ignorées sans bruit, sauf
 * une commande récurrente sans référence reconnue, dite au journal.
 */
export function contractBody(contract: Raw, today: string): Mapped<CrmSiteBody> {
  const id = idText(contract.id)
  if (!id) return { skipped: 'Commande sans identifiant : écartée.' }
  const forecast = list(contract.contract_forecasts).find((row) => typeof row.frequency_in_months === 'number' && periodWords[row.frequency_in_months])
  if (!forecast) return {}
  const reference = textOrNull(contract.reference, 64) ?? `AXO-${id}`
  const thirdParty = idText(rec(contract.company).id)
  if (!thirdParty) return { skipped: `Commande ${reference} sans entreprise : écartée.` }

  // À vérifier sur un compte de test : la forme des éléments de `products`
  // (la documentation ne la donne pas) ; `product_code` est lu, ou `code`.
  const codes = list(contract.products)
    .map((product) => product.product_code ?? product.code)
    .filter((code): code is string => typeof code === 'string' && code.trim() !== '')
  const kind = codes.map(contractKindOf).find((found) => found !== undefined)
  if (!kind) {
    return { skipped: `Commande ${reference} : aucune ligne ne porte un tarif de bureau, de boîte aux lettres ou de casier, ni un service de domiciliation : écartée.` }
  }

  const start = dayOf(forecast.start_date) ?? dayOf(contract.start_date)
  if (!start) return { skipped: `Commande ${reference} sans date de début : écartée.` }
  const endRaw = dayOf(forecast.end_date)
  const end = endRaw && endRaw >= start ? endRaw : null
  const amount = decimalToCents(forecast.pre_tax_amount)
  if (amount === undefined || amount < 0) return { skipped: `Commande ${reference} : montant illisible, écartée.` }
  const total = decimalToCents(forecast.total_amount)
  let vatBp = 2000
  if (total !== undefined && amount > 0 && total >= amount) {
    const computed = Math.round(((total - amount) * 10_000) / amount)
    vatBp = usualVatBp.find((rate) => Math.abs(rate - computed) <= 15) ?? computed
  }

  return {
    item: {
      dolibarrId: id,
      reference,
      tiersDolibarrId: thirdParty,
      type: kind.type,
      statut: end && end < today ? 'termine' : 'en_cours',
      debut: start,
      fin: end,
      resilieLe: null,
      motifResiliation: null,
      ressource: kind.ressource,
      prix: {
        montantHtCentimes: amount,
        periodicite: periodWords[forecast.frequency_in_months as number],
        tauxTva: String(basisPointsToPercent(vatBp)),
        devise: 'EUR',
      },
    },
  }
}

/** Un produit d'Axonaut, pour le catalogue du site. Sans code produit : ignoré. */
export function productRecord(product: Raw): Mapped<CrmProductRecord> {
  const id = idText(product.id)
  const ref = textOrNull(product.product_code, 128)
  if (!id || !ref) return {}
  const disabled = product.disabled === true || product.disabled === 'true'
  return {
    item: {
      crmId: id,
      ref,
      label: textOrNull(product.name) ?? ref,
      description: textOrNull(product.description, 2000),
      priceCents: decimalToCents(product.price) ?? null,
      vatRateBp: percentToBasisPoints(product.tax_rate) ?? null,
      // À vérifier sur un compte de test : le libellé de `type` d'un service
      // (« Service », « Services »… ; 706 = « Sales of services » à la création).
      isService: typeof product.type === 'string' ? /servi|706/i.test(product.type) : false,
      monthly: typeof product.unit === 'string' && /mois|month|mensuel/i.test(product.unit),
      active: !disabled,
      // Axonaut désactive un produit, il ne le supprime pas : un produit
      // désactivé sort de la vente, sans disparaître du site.
      removed: false,
    },
  }
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

export const axonautConnector: CrmApiConnector = {
  id: 'axonaut',
  label: LABEL,
  credentialFields: [
    {
      name: 'apiKey',
      label: 'Clé d’API Axonaut',
      help: 'Dans Axonaut : Paramètres, puis API, puis « Afficher ma clé API ». Copier la clé entière.',
      secret: true,
    },
  ],
  keyPageUrl: 'https://axonaut.com/api/v2/doc',
  setupSteps: [
    'Se connecter à Axonaut avec un compte administrateur.',
    'Ouvrir Paramètres, puis la rubrique API.',
    'Afficher la clé API et la copier.',
    'La coller ici, puis cliquer sur « Tester la connexion ».',
    'Cette clé ouvre tout le compte Axonaut : la garder comme un mot de passe.',
  ],
  limits: [
    'Axonaut ne crée par son API que des factures définitives, numérotées : le site n’y crée pas les factures brouillon des consommations. Elles restent à faire dans Axonaut.',
    'Un devis d’Axonaut n’a pas d’interlocuteur : le contact est créé sur l’entreprise, sans être rattaché au devis.',
    'Un devis d’Axonaut n’a pas de note interne : elle devient une note sur la fiche de l’entreprise, comme l’issue reportée depuis l’espace client.',
    'Une ligne de devis sans produit Axonaut de même code crée un produit dans le catalogue d’Axonaut : donner aux produits d’Axonaut les références du site l’évite.',
    'Seules les commandes d’Axonaut facturées chaque mois, trimestre ou année, dont une ligne porte le tarif d’un bureau, d’une boîte aux lettres ou d’un casier, ou un service de domiciliation, deviennent des contrats du site.',
    'Les entreprises et les produits se relisent en entier à chaque passage : Axonaut ne dit pas ce qui a changé.',
    'Une entreprise d’Axonaut n’a ni courriel ni téléphone : le site prend ceux de son contact de facturation.',
  ],

  async test(session) {
    try {
      const { status, body } = await callCrm(session, { method: 'GET', url: urlOf('/me'), headers: headersOf(session) })
      if (status >= 200 && status < 300) {
        // `/me` rend aussi la clé : seul le nom du compte est lu.
        const account = rec(Array.isArray(rec(body).account) ? (rec(body).account as unknown[])[0] : rec(body).account)
        const name = textOrNull(account.company_name, 80)
        return { ok: true, statusCode: status, message: `Clé acceptée par Axonaut${name ? ` — compte « ${shortExternalText(name, 80)} »` : ''}.` }
      }
      return { ok: false, statusCode: status, message: crmFailureMessage('Test de connexion', LABEL, status, body) }
    } catch (error) {
      const message = error instanceof CrmApiError ? error.message : 'Test de connexion : Axonaut ne répond pas. Réessayer dans quelques minutes.'
      return { ok: false, statusCode: error instanceof CrmApiError ? error.status : null, message }
    }
  },

  companies: {
    find: (session, by) => findCompany(session, by),
    async create(session, input) {
      const body = await axonaut(session, { method: 'POST', path: '/companies', json: companyBody(input) }, 'Création de l’entreprise')
      return createdId(body, 'Création de l’entreprise')
    },
  },

  contacts: {
    async find(session, companyId, email) {
      const wanted = email.trim().toLowerCase()
      if (!SAFE_SEARCH_VALUE.test(wanted)) return undefined
      const body = await axonaut(session, { path: '/employees', query: { email: wanted }, page: 1, notFoundIsEmpty: true }, 'Recherche du contact')
      const found = list(body).find((employee) => same(employee.email, wanted) && idText(employee.company_id) === companyId)
      return found ? idText(found.id) : undefined
    },
    async create(session, companyId, input) {
      const lastName = input.lastName.trim() || input.firstName.trim() || input.email || 'Contact'
      const body = await axonaut(
        session,
        {
          method: 'POST',
          path: '/employees',
          json: {
            company_id: numericId(companyId, 'Création du contact'),
            firstname: input.lastName.trim() ? input.firstName.trim() || undefined : undefined,
            lastname: lastName,
            email: input.email ?? undefined,
            phone_number: input.phone ?? undefined,
          },
        },
        'Création du contact',
      )
      return createdId(body, 'Création du contact')
    },
  },

  products: {
    async find(session, ref) {
      const wanted = ref.trim()
      if (!SAFE_SEARCH_VALUE.test(wanted)) return undefined
      // `product_code` cherche les codes qui contiennent le texte : l'égalité se vérifie ici.
      const body = await axonaut(session, { path: '/products', query: { product_code: wanted }, page: 1, notFoundIsEmpty: true }, `Recherche du produit « ${shortExternalText(wanted, 80)} »`)
      const found = list(body).find((product) => same(product.product_code, wanted))
      const id = found ? idText(found.id) : undefined
      if (!found || !id) return undefined
      return { id, priceCents: decimalToCents(found.price) ?? null, vatRateBp: percentToBasisPoints(found.tax_rate) ?? null }
    },
  },

  quotes: {
    async find(session, reference) {
      if (!reference.trim()) return undefined
      const since = new Date(Date.now() - FIND_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10)
      for (let page = 1; page <= MAX_FIND_PAGES; page += 1) {
        const body = await axonaut(
          session,
          { path: '/quotations', query: { date_after: since, sort: 'id' }, page, notFoundIsEmpty: true },
          'Recherche du devis',
        )
        const rows = list(body)
        if (rows.length === 0) return undefined
        const found = rows.find(
          (quotation) => mentionsReference(quotation.title, reference) || list(quotation.quotation_lines).some((line) => mentionsReference(line.chapter, reference)),
        )
        if (found) return quoteRef(found)
      }
      return undefined
    },
    async create(session, input) {
      const json = quotationBody(input)
      const body = await axonaut(session, { method: 'POST', path: '/quotations', json }, 'Création du devis')
      const ref = quoteRef(rec(body))
      if (!ref) throw new CrmApiError(`Création du devis : ${LABEL} n’a pas rendu d’identifiant.`, null, json)
      if (input.privateNote?.trim()) {
        await companyNote(
          session,
          json.company_id as number,
          `Devis ${ref.ref ?? input.reference} — à l’attention de l’équipe`,
          input.privateNote,
          `Note interne du devis (devis ${ref.ref ?? ref.id} créé)`,
        )
      }
      return ref
    },
    async outcome(session, id): Promise<CrmQuoteOutcome> {
      const body = await axonaut(session, { path: `/quotations/${encodeURIComponent(id)}`, notFoundIsEmpty: true }, 'Lecture du devis')
      if (body === null) return 'missing'
      const status = rec(body).status
      return status === 'accepted' ? 'accepted' : status === 'refused' ? 'refused' : 'open'
    },
    async close(session, id, accepted, note) {
      const what = accepted ? 'Acceptation du devis' : 'Refus du devis'
      const body = await axonaut(session, { path: `/quotations/${encodeURIComponent(id)}`, notFoundIsEmpty: true }, what)
      if (body === null) throw new CrmApiError(`${what} : le devis ${shortExternalText(id, 20)} n’existe plus dans ${LABEL}.`, 404)
      const quotation = rec(body)
      const target = accepted ? 'accepted' : 'refused'
      if (quotation.status === target) return
      // Accepté, Axonaut crée la commande du devis ; un devis accepté ne se refuse plus.
      await axonaut(session, { method: 'PATCH', path: `/quotations/${encodeURIComponent(id)}/${target}` }, what)
      const companyId = idText(quotation.company_id)
      if (note.trim() && companyId) {
        const number = textOrNull(quotation.number, 64) ?? id
        await companyNote(session, Number(companyId), `Devis ${number} ${accepted ? 'accepté' : 'refusé'} dans l’espace client`, note, `${what} (note)`)
      }
    },
  },

  pull: {
    /**
     * Les entreprises actives, puis les archivées (rendues « ferme »).
     * `since` est sans effet : `/companies` n'a pas de filtre de date de
     * modification, tout est relu.
     */
    async third_parties(session, query) {
      const match = query.page ? /^([ad]):(.+)$/.exec(query.page) : null
      const phase = match?.[1] === 'd' ? 'd' : 'a'
      const disabled = phase === 'd'
      const slice = await readSlice(
        session,
        { path: '/companies', query: { sort: 'id', is_disabled: disabled ? 'true' : undefined } },
        'Lecture des entreprises',
        readCursor(match?.[2] ?? null),
        (company) => thirdPartyBody(company, disabled),
      )
      const page = pageOf(slice)
      if (page.next) return { ...page, next: `${phase}:${page.next}` }
      return { ...page, next: disabled ? null : 'd:1:0' }
    },
    async contracts(session, query) {
      const today = new Date().toISOString().slice(0, 10)
      // À vérifier sur un compte de test : la documentation inverse les
      // descriptions de `updated_after` et `updated_before`.
      const slice = await readSlice(
        session,
        { path: '/contracts', query: { updated_after: updatedAfter(query.since) } },
        'Lecture des contrats',
        readCursor(query.page),
        (contract) => contractBody(contract, today),
      )
      return pageOf(slice)
    },
    /** `since` est sans effet : `/products` n'a pas de filtre de date, tout est relu. */
    async products(session, query) {
      const slice = await readSlice(session, { path: '/products', query: { with_disabled: 'true' } }, 'Lecture des produits', readCursor(query.page), productRecord)
      return pageOf(slice)
    },
    async invoices(session, query) {
      const slice = await readSlice(
        session,
        { path: '/invoices', query: { updated_after: updatedAfter(query.since) } },
        'Lecture des factures',
        readCursor(query.page),
        invoiceBody,
      )
      return pageOf(slice)
    },
  },
}
