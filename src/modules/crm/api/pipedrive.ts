import { shortExternalText } from '../connecteurs.ts'
import {
  basisPointsToPercent,
  callCrm,
  centsToNumber,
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
  type CrmCompanyInput,
  type CrmCompanySearch,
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
 * Pipedrive (ADR 102) : le site l'appelle avec le jeton d'API personnel d'un
 * utilisateur, en en-tête `x-api-token` (jamais dans l'adresse, qui finit dans
 * les journaux des serveurs).
 *
 * Correspondances :
 *
 * - entreprise = **organisation** ; Pipedrive n'a pas de SIRET : un champ
 *   personnalisé d'organisation le porte si la direction en donne la clé
 *   (`siretField`) ;
 * - contact = **personne**, rattachée à l'organisation ;
 * - devis = **affaire** (deal), dont le titre porte la référence du site
 *   (c'est par elle que `find` la retrouve) et à laquelle sont attachés ses
 *   produits ; l'issue est son statut (gagnée, perdue, en cours) ;
 * - produit = **produit**, dont le `code` est la référence.
 *
 * Pipedrive n'a ni factures ni contrats : `invoices`, `pull.invoices` et
 * `pull.contracts` sont absents, les flux correspondants ne s'ouvrent pas.
 *
 * API v2 partout où elle existe (organisations, personnes, affaires,
 * produits, recherches) ; v1 pour ce qu'elle seule fait encore : l'utilisateur
 * courant (`/users/me`) et les notes (`/notes`). Points d'appel et champs
 * relevés dans les spécifications OpenAPI officielles
 * (developers.pipedrive.com/docs/api/v1/openapi-v2.yaml et openapi.yaml).
 */

const LABEL = 'Pipedrive'
const V1 = 'https://api.pipedrive.com/v1'
const V2 = 'https://api.pipedrive.com/api/v2'

/**
 * Taille des pages lues. L'API en accepte 500 ; le site ne lit que 64 Kio
 * d'une réponse (`guardedRequest`) : 50 organisations ou produits y tiennent
 * largement, champs personnalisés compris.
 */
export const PIPEDRIVE_PAGE_SIZE = 50

/** Une clé de champ personnalisé : 40 caractères hexadécimaux. */
const CUSTOM_FIELD_KEY = /^[0-9a-f]{40}$/i

/** Types de champ personnalisé que la recherche de Pipedrive sait lire. */
const SEARCHABLE_FIELD_TYPES = new Set(['varchar', 'text', 'varchar_auto', 'phone', 'double', 'address', 'monetary'])

/** Identifiant Pipedrive : un entier positif. */
const PIPEDRIVE_ID = /^[1-9]\d{0,15}$/

/* ------------------------------------------------------------------------ */
/* Appels                                                                   */
/* ------------------------------------------------------------------------ */

function apiToken(session: CrmApiSession): string {
  const token = session.credentials.apiToken?.trim()
  if (!token) throw new CrmApiError('Jeton d’API Pipedrive absent : le saisir dans Réglages > Connexion au CRM.')
  return token
}

/** La clé du champ SIRET, ou nul s'il n'y en a pas ; illisible : refusée plutôt qu'ignorée. */
function siretFieldOf(session: CrmApiSession): string | null {
  const key = session.credentials.siretField?.trim()
  if (!key) return null
  if (!CUSTOM_FIELD_KEY.test(key)) {
    throw new CrmApiError(
      '« Clé du champ SIRET » illisible : attendu la clé de 40 caractères du champ personnalisé (menu « … » du champ > « Copier la clé API »).',
    )
  }
  return key.toLowerCase()
}

const headers = (session: CrmApiSession) => ({ 'x-api-token': apiToken(session) })

/** Paramètres d'adresse, sans les valeurs vides. */
function query(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') continue
    search.set(name, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

function get(session: CrmApiSession, url: string, what: string, notFoundIsEmpty = false): Promise<unknown> {
  return expectCrm(session, { method: 'GET', url, headers: headers(session) }, what, LABEL, { notFoundIsEmpty })
}

function send(session: CrmApiSession, method: 'POST' | 'PATCH', url: string, json: unknown, what: string): Promise<unknown> {
  return expectCrm(session, { method, url, headers: headers(session), json }, what, LABEL)
}

/* ------------------------------------------------------------------------ */
/* Lecture des réponses                                                     */
/* ------------------------------------------------------------------------ */

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Le `data` d'une réponse Pipedrive (`{ success, data, additional_data }`). */
function dataOf(body: unknown): unknown {
  return isObject(body) ? body.data : undefined
}

/** Les fiches d'une recherche : `data.items[].item`. */
function searchItems(body: unknown): Json[] {
  const data = dataOf(body)
  const items = isObject(data) && Array.isArray(data.items) ? data.items : []
  return items.map((entry) => (isObject(entry) && isObject(entry.item) ? entry.item : null)).filter((item): item is Json => item !== null)
}

/** Le curseur de la page suivante (`additional_data.next_cursor`), nul à la fin. */
function nextCursor(body: unknown): string | null {
  const extra = isObject(body) ? body.additional_data : undefined
  const cursor = isObject(extra) ? extra.next_cursor : undefined
  return typeof cursor === 'string' && cursor.trim() ? cursor.trim() : null
}

/** L'identifiant d'un objet créé (`data.id`), ou une erreur lisible. */
function createdId(body: unknown, what: string): string {
  const data = dataOf(body)
  const id = isObject(data) ? idText(data.id) : undefined
  if (!id || !PIPEDRIVE_ID.test(id)) throw new CrmApiError(`Pipedrive n’a pas rendu l’identifiant ${what} créé.`)
  return id
}

/** Un identifiant Pipedrive reçu du moteur, en nombre pour les corps JSON. */
function pipedriveId(value: string, what: string): number {
  const text = value.trim()
  if (!PIPEDRIVE_ID.test(text)) throw new CrmApiError(`${what} : « ${shortExternalText(text, 40)} » n’est pas un identifiant Pipedrive.`)
  return Number(text)
}

const sameText = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr-FR') === b.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr-FR')

/** Une valeur de recherche admise : sûre, et dans la limite de 100 caractères de Pipedrive. */
const searchable = (value: string | null | undefined): value is string => Boolean(value && value.length <= 100 && SAFE_SEARCH_VALUE.test(value))

const digitsOnly = (value: unknown): string | null => {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : ''
  const digits = text.replace(/[\s.\-]/g, '')
  return digits || null
}

/* ------------------------------------------------------------------------ */
/* Pays                                                                     */
/* ------------------------------------------------------------------------ */

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim()

let countryCodes: Map<string, string> | undefined

/**
 * Pipedrive range dans l'adresse le **nom** du pays (« France », « USA »),
 * pas son code. Les noms français et anglais de chaque code ISO, tirés de
 * `Intl.DisplayNames` : aucune table à tenir à jour.
 */
function countryNames(): Map<string, string> {
  if (countryCodes) return countryCodes
  const names = new Map<string, string>([
    ['usa', 'US'],
    ['uk', 'GB'],
    ['angleterre', 'GB'],
    ['england', 'GB'],
  ])
  const displays = ['fr', 'en'].map((locale) => new Intl.DisplayNames([locale], { type: 'region' }))
  for (let first = 65; first <= 90; first += 1) {
    for (let second = 65; second <= 90; second += 1) {
      const code = String.fromCharCode(first, second)
      if (code === 'ZZ') continue
      for (const display of displays) {
        let name: string | undefined
        try {
          name = display.of(code)
        } catch {
          name = undefined
        }
        if (name && name !== code && !names.has(fold(name))) names.set(fold(name), code)
      }
    }
  }
  countryCodes = names
  return names
}

/** « France » → `FR` ; un code à deux lettres est gardé ; un nom inconnu → nul (le site prend `FR`). */
export function countryCode(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim()
  if (/^[A-Za-z]{2}$/.test(text)) return text.toUpperCase()
  return countryNames().get(fold(text)) ?? null
}

/** `FR` → « France », pour l'adresse d'une organisation créée. */
function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['fr'], { type: 'region' }).of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

/* ------------------------------------------------------------------------ */
/* Test de connexion                                                        */
/* ------------------------------------------------------------------------ */

async function testConnection(session: CrmApiSession) {
  try {
    const { status, body } = await callCrm(session, { method: 'GET', url: `${V1}/users/me`, headers: headers(session) })
    if (status !== 200) {
      return { ok: false, statusCode: status, message: crmFailureMessage('Test de connexion', LABEL, status, body) }
    }
    const user = dataOf(body)
    const company = isObject(user) ? textOrNull(user.company_name, 80) : null
    const siretField = siretFieldOf(session)
    if (siretField) {
      const field = await callCrm(session, {
        method: 'GET',
        url: `${V2}/organizationFields/${encodeURIComponent(siretField)}`,
        headers: headers(session),
      })
      if (field.status === 404) {
        return {
          ok: false,
          statusCode: 404,
          message: 'Jeton accepté, mais aucun champ d’organisation ne porte la « Clé du champ SIRET » donnée : la recopier depuis Pipedrive.',
        }
      }
      if (field.status !== 200) {
        return { ok: false, statusCode: field.status, message: crmFailureMessage('Lecture du champ SIRET', LABEL, field.status, field.body) }
      }
      const data = dataOf(field.body)
      const type = isObject(data) ? data.field_type : undefined
      if (typeof type === 'string' && !SEARCHABLE_FIELD_TYPES.has(type)) {
        return {
          ok: false,
          statusCode: 200,
          message: 'Jeton accepté, mais le champ SIRET n’est pas un champ texte : Pipedrive ne sait pas y chercher. Créer un champ de type « Texte ».',
        }
      }
    }
    return {
      ok: true,
      statusCode: 200,
      message: `Pipedrive accepte le jeton${company ? ` (société « ${shortExternalText(company, 80)} »)` : ''}${siretField ? ', champ SIRET trouvé' : ''}.`,
    }
  } catch (error) {
    return {
      ok: false,
      statusCode: error instanceof CrmApiError ? error.status : null,
      message: error instanceof Error ? error.message : 'Pipedrive injoignable.',
    }
  }
}

/* ------------------------------------------------------------------------ */
/* Entreprises et contacts                                                  */
/* ------------------------------------------------------------------------ */

/**
 * Les organisations, parmi ces candidates, dont le champ SIRET vérifie
 * `matches` : la recherche plein texte de Pipedrive cherche dans **tous** les
 * champs personnalisés, la valeur est donc relue dans le bon.
 */
async function organizationsWithSiret(
  session: CrmApiSession,
  siretField: string,
  term: string,
  exact: boolean,
  matches: (siret: string) => boolean,
): Promise<string | undefined> {
  const found = await get(
    session,
    `${V2}/organizations/search${query({ term, fields: 'custom_fields', exact_match: exact, limit: 10 })}`,
    'Recherche de l’entreprise par SIRET',
  )
  const ids = searchItems(found)
    .map((item) => idText(item.id))
    .filter((id): id is string => Boolean(id && PIPEDRIVE_ID.test(id)))
  if (ids.length === 0) return undefined
  const read = await get(
    session,
    `${V2}/organizations${query({ ids: ids.join(','), custom_fields: siretField, limit: ids.length })}`,
    'Lecture des entreprises trouvées',
  )
  const organizations = Array.isArray(dataOf(read)) ? (dataOf(read) as unknown[]) : []
  const ordered = organizations
    .filter(isObject)
    .filter((organization) => organization.is_deleted !== true)
    .sort((a, b) => Number(a.id) - Number(b.id))
  for (const organization of ordered) {
    const fields = isObject(organization.custom_fields) ? organization.custom_fields : {}
    const siret = digitsOnly(fields[siretField])
    if (siret && matches(siret)) return idText(organization.id)
  }
  return undefined
}

async function findCompany(session: CrmApiSession, by: CrmCompanySearch): Promise<string | undefined> {
  const siretField = siretFieldOf(session)
  if (siretField && by.siret && /^\d{14}$/.test(by.siret)) {
    const id = await organizationsWithSiret(session, siretField, by.siret, true, (siret) => siret === by.siret)
    if (id) return id
  }
  // À vérifier sur un compte de test : la recherche non exacte trouve-t-elle
  // un SIRET par ses 9 premiers chiffres ? Sinon ce pas ne trouve rien, sans
  // dommage : le moteur passe à l'adresse puis au nom.
  const siren = by.siren
  if (siretField && siren && /^\d{9}$/.test(siren)) {
    const id = await organizationsWithSiret(session, siretField, siren, false, (siret) => siret.startsWith(siren))
    if (id) return id
  }

  const email = by.email?.trim().toLowerCase()
  if (searchable(email)) {
    const found = await get(
      session,
      `${V2}/persons/search${query({ term: email, fields: 'email', exact_match: true, limit: 20 })}`,
      'Recherche de l’entreprise par adresse électronique',
    )
    for (const person of searchItems(found)) {
      const emails = Array.isArray(person.emails) ? person.emails : []
      if (!emails.some((value) => sameText(value, email))) continue
      const organization = isObject(person.organization) ? idText(person.organization.id) : undefined
      if (organization) return organization
    }
  }

  const name = by.name.trim()
  if (searchable(name)) {
    const found = await get(
      session,
      `${V2}/organizations/search${query({ term: name, fields: 'name', exact_match: true, limit: 10 })}`,
      'Recherche de l’entreprise par nom',
    )
    const match = searchItems(found).find((item) => sameText(item.name, name))
    const id = match ? idText(match.id) : undefined
    if (id) return id
  }
  return undefined
}

/** Le corps de création d'une organisation : nom, adresse, SIRET dans son champ. */
export function organizationBody(input: CrmCompanyInput, siretField: string | null): Json {
  const street = [input.addressLine1, input.addressLine2].filter(Boolean).join(', ')
  const city = [input.postalCode, input.city].filter(Boolean).join(' ')
  const country = input.country ? countryName(input.country) : null
  const value = [street, city, country].filter(Boolean).join(', ')
  const body: Json = { name: input.name.trim().slice(0, 255) }
  // À vérifier sur un compte de test : Pipedrive garde-t-il les morceaux
  // d'adresse envoyés, ou les recalcule-t-il d'après `value` ?
  if (street || city) {
    body.address = {
      value,
      route: input.addressLine1 ?? null,
      subpremise: input.addressLine2 ?? null,
      postal_code: input.postalCode ?? null,
      locality: input.city ?? null,
      country,
    }
  }
  if (siretField && input.siret) body.custom_fields = { [siretField]: input.siret }
  return body
}

async function createCompany(session: CrmApiSession, input: CrmCompanyInput): Promise<string> {
  // Pipedrive ne range ni adresse électronique, ni téléphone, ni TVA sur une
  // organisation : ils vont sur la personne (contact) que le moteur crée ensuite.
  const body = organizationBody(input, siretFieldOf(session))
  return createdId(await send(session, 'POST', `${V2}/organizations`, body, 'Création de l’entreprise'), 'de l’entreprise')
}

async function findContact(session: CrmApiSession, companyId: string, email: string): Promise<string | undefined> {
  const wanted = email.trim().toLowerCase()
  if (!searchable(wanted)) return undefined
  const organization = pipedriveId(companyId, 'Recherche du contact')
  const found = await get(
    session,
    `${V2}/persons/search${query({ term: wanted, fields: 'email', exact_match: true, organization_id: organization, limit: 20 })}`,
    'Recherche du contact',
  )
  const match = searchItems(found).find((person) => {
    const emails = Array.isArray(person.emails) ? person.emails : []
    const org = isObject(person.organization) ? idText(person.organization.id) : undefined
    return org === String(organization) && emails.some((value) => sameText(value, wanted))
  })
  return match ? idText(match.id) : undefined
}

async function createContact(
  session: CrmApiSession,
  companyId: string,
  input: { firstName: string; lastName: string; email: string | null; phone: string | null },
): Promise<string> {
  const name = [input.firstName, input.lastName].map((part) => part.trim()).filter(Boolean).join(' ') || input.email || 'Contact'
  const body: Json = { name: name.slice(0, 255), org_id: pipedriveId(companyId, 'Création du contact') }
  if (input.email) body.emails = [{ value: input.email.trim().toLowerCase(), primary: true, label: 'work' }]
  if (input.phone) body.phones = [{ value: input.phone.trim(), primary: true, label: 'work' }]
  return createdId(await send(session, 'POST', `${V2}/persons`, body, 'Création du contact'), 'du contact')
}

/* ------------------------------------------------------------------------ */
/* Produits                                                                 */
/* ------------------------------------------------------------------------ */

/** Le prix en euros (ou dans `currency`) d'un produit, en centimes ; nul s'il n'y en a pas. */
function priceIn(product: Json, currency = 'EUR'): number | null {
  const prices = Array.isArray(product.prices) ? product.prices.filter(isObject) : []
  const price = prices.find((entry) => typeof entry.currency === 'string' && entry.currency.toUpperCase() === currency)
  return price ? (decimalToCents(price.price) ?? null) : null
}

async function findProduct(session: CrmApiSession, ref: string) {
  const wanted = ref.trim()
  if (!searchable(wanted)) return undefined
  // À vérifier sur un compte de test : la recherche exacte sur `code` trouve
  // bien une référence à points (`tarif.salle.heure`).
  const found = await get(
    session,
    `${V2}/products/search${query({ term: wanted, fields: 'code', exact_match: true, limit: 10 })}`,
    `Recherche du produit « ${wanted} »`,
  )
  const match = searchItems(found).find((item) => sameText(item.code, wanted))
  const id = match ? idText(match.id) : undefined
  if (!id || !PIPEDRIVE_ID.test(id)) return undefined
  const read = await get(session, `${V2}/products/${id}`, `Lecture du produit « ${wanted} »`, true)
  const product = dataOf(read)
  if (!isObject(product) || product.is_deleted === true) return undefined
  return { id, priceCents: priceIn(product), vatRateBp: percentToBasisPoints(product.tax) ?? null }
}

/** Un produit Pipedrive, tel que le site le lit (ADR 049). */
export function productRecord(product: Json): CrmProductRecord | undefined {
  const crmId = idText(product.id)
  if (!crmId) return undefined
  const removed = product.is_deleted === true
  return {
    crmId,
    ref: textOrNull(product.code, 255) ?? '',
    label: textOrNull(product.name, 255) ?? '',
    description: textOrNull(product.description, 2000),
    priceCents: priceIn(product),
    vatRateBp: percentToBasisPoints(product.tax) ?? null,
    // Pipedrive ne distingue pas service et bien : tout produit est lu comme un service.
    isService: true,
    monthly: product.billing_frequency === 'monthly',
    active: !removed && product.is_linkable !== false,
    removed,
  }
}

/* ------------------------------------------------------------------------ */
/* Devis = affaires                                                         */
/* ------------------------------------------------------------------------ */

/** La référence du site figure-t-elle dans ce titre, comme un mot entier ? */
export function titleHasReference(title: unknown, reference: string): boolean {
  if (typeof title !== 'string' || !reference) return false
  const haystack = title.toLowerCase()
  const needle = reference.toLowerCase()
  const isWordChar = (char: string | undefined) => Boolean(char && /[\p{L}\p{N}_-]/u.test(char))
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    if (!isWordChar(haystack[at - 1]) && !isWordChar(haystack[at + needle.length])) return true
  }
  return false
}

/** Le titre de l'affaire : celui du devis, qui doit porter la référence du site. */
function dealTitle(input: CrmDocumentInput): string {
  const title = input.title.trim()
  const withReference = titleHasReference(title, input.reference) ? title : `${input.reference} — ${title}`
  return withReference.slice(0, 255)
}

/** Une ligne qui s'attache à l'affaire comme produit : un produit Pipedrive, à prix positif ou nul. */
const attachable = (line: CrmLineInput): line is CrmLineInput & { productId: string } =>
  Boolean(line.productId && PIPEDRIVE_ID.test(line.productId) && line.unitPriceCents >= 0)

/** Une ligne de l'affaire (`POST /deals/{id}/products`), montants HT. */
export function dealProductBody(line: CrmLineInput & { productId: string }): Json {
  const comments = [line.label, line.description].map((text) => text?.trim()).filter(Boolean).join(' — ')
  return {
    product_id: Number(line.productId),
    item_price: centsToNumber(line.unitPriceCents),
    quantity: line.quantity,
    tax: basisPointsToPercent(line.vatRateBp),
    tax_method: 'exclusive',
    discount: line.discountBp ? basisPointsToPercent(line.discountBp) : 0,
    discount_type: 'percentage',
    ...(comments ? { comments: comments.slice(0, 1000) } : {}),
  }
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const euros = (cents: number) => `${centsToNumber(cents).toFixed(2).replace('.', ',')} €`

/**
 * La note de l'affaire (HTML, comme Pipedrive les range) : textes du devis et
 * lignes qui n'ont pas pu s'attacher comme produits. Nulle s'il n'y a rien à dire.
 */
export function dealNote(input: CrmDocumentInput, loose: readonly CrmLineInput[]): string | null {
  const paragraphs: string[] = []
  const block = (title: string, text: string) =>
    paragraphs.push(`<p><b>${escapeHtml(title)}</b><br>${escapeHtml(text.trim()).replace(/\r?\n/g, '<br>')}</p>`)
  if (input.publicNote?.trim()) block('Pour le client', input.publicNote)
  if (input.privateNote?.trim()) block('Pour l’équipe', input.privateNote)
  if (loose.length > 0) {
    const items = loose.map((line) => {
      const discount = line.discountBp ? `, remise ${basisPointsToPercent(line.discountBp)} %` : ''
      return `<li>${escapeHtml(line.label)} : ${line.quantity} × ${euros(line.unitPriceCents)} HT${discount}, TVA ${basisPointsToPercent(line.vatRateBp)} % — total ${euros(lineTotalCents(line))} HT</li>`
    })
    paragraphs.push(`<p><b>Lignes sans produit Pipedrive (comptées dans la valeur, à reprendre à la main)</b></p><ul>${items.join('')}</ul>`)
  }
  if (paragraphs.length === 0) return null
  return `<p>Devis ${escapeHtml(input.reference)} du ${escapeHtml(input.issuedOn)}, envoyé par le site.</p>${paragraphs.join('')}`
}

async function findDeal(session: CrmApiSession, reference: string): Promise<CrmDocumentRef | undefined> {
  if (!searchable(reference)) return undefined
  // À vérifier sur un compte de test : la recherche plein texte découpe-t-elle
  // `DV-2026-0001` en mots ? La correspondance est de toute façon vérifiée ici
  // sur le titre.
  const found = await get(
    session,
    `${V2}/deals/search${query({ term: reference, fields: 'title', limit: 50 })}`,
    'Recherche du devis',
  )
  const matches = searchItems(found)
    .filter((deal) => titleHasReference(deal.title, reference))
    .map((deal) => idText(deal.id))
    .filter((id): id is string => Boolean(id))
    .sort((a, b) => Number(a) - Number(b))
  return matches[0] ? { id: matches[0], ref: null } : undefined
}

async function createDeal(session: CrmApiSession, input: CrmDocumentInput): Promise<CrmDocumentRef> {
  const attached = input.lines.filter(attachable)
  const loose = input.lines.filter((line) => !attachable(line))
  const totalCents = input.lines.reduce((sum, line) => sum + lineTotalCents(line), 0)
  const deal: Json = {
    title: dealTitle(input),
    org_id: pipedriveId(input.companyId, 'Création du devis'),
    // À vérifier sur un compte de test : Pipedrive recalcule la valeur de
    // l'affaire d'après ses produits attachés ; les lignes libres (dans la
    // note) en sortiraient alors.
    value: centsToNumber(totalCents),
    currency: input.currency.toUpperCase(),
  }
  if (input.contactId) deal.person_id = pipedriveId(input.contactId, 'Création du devis')
  if (input.validUntil) deal.expected_close_date = input.validUntil
  const id = createdId(await send(session, 'POST', `${V2}/deals`, deal, 'Création du devis'), 'du devis')

  // Une affaire interrompue ici (produits non attachés) est retrouvée par
  // `find` au passage suivant et n'est pas recréée : à compléter à la main.
  for (let start = 0; start < attached.length; start += 100) {
    const data = attached.slice(start, start + 100).map(dealProductBody)
    await send(session, 'POST', `${V2}/deals/${id}/products/bulk`, { data }, 'Ajout des lignes au devis')
  }
  const note = dealNote(input, loose)
  if (note) await send(session, 'POST', `${V1}/notes`, { content: note, deal_id: Number(id) }, 'Note du devis')
  return { id, ref: null }
}

async function readDeal(session: CrmApiSession, id: string): Promise<Json | null> {
  const dealId = pipedriveId(id, 'Lecture du devis')
  const body = await get(session, `${V2}/deals/${dealId}`, 'Lecture du devis', true)
  const deal = dataOf(body)
  return isObject(deal) && deal.is_deleted !== true ? deal : null
}

async function dealOutcome(session: CrmApiSession, id: string): Promise<CrmQuoteOutcome> {
  const deal = await readDeal(session, id)
  if (!deal) return 'missing'
  if (deal.status === 'won') return 'accepted'
  if (deal.status === 'lost') return 'refused'
  if (deal.status === 'deleted') return 'missing'
  return 'open'
}

async function closeDeal(session: CrmApiSession, id: string, accepted: boolean, note: string): Promise<void> {
  const deal = await readDeal(session, id)
  if (!deal) throw new CrmApiError('Devis introuvable dans Pipedrive (affaire supprimée).', 404, undefined, `GET /api/v2/deals/${id}`)
  // Déjà gagnée ou perdue : l'équipe l'a tranchée dans Pipedrive, rien n'est réécrit.
  if (deal.status !== 'open') return
  // À vérifier sur un compte de test : si le compte impose une liste de motifs
  // de perte, un motif libre peut être refusé.
  const change: Json = accepted ? { status: 'won' } : { status: 'lost', lost_reason: shortExternalText(note, 250) || 'Refusé dans l’espace client' }
  await send(session, 'PATCH', `${V2}/deals/${id}`, change, accepted ? 'Devis passé gagné' : 'Devis passé perdu')
  if (note.trim()) {
    await send(session, 'POST', `${V1}/notes`, { content: escapeHtml(note.trim()).replace(/\r?\n/g, '<br>'), deal_id: Number(id) }, 'Note de l’issue du devis')
  }
}

/* ------------------------------------------------------------------------ */
/* Lecture : organisations et produits                                      */
/* ------------------------------------------------------------------------ */

/** Un instant au format RFC 3339 sans millièmes, comme Pipedrive l'attend. */
const rfc3339 = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

/**
 * Une organisation, au format de `POST /api/dolibarr/tiers`.
 *
 * Pipedrive ne connaît ni client ni prospect : une organisation qui a au
 * moins une affaire gagnée est lue « client », les autres « prospect » (le
 * site ne crée pas de fiche pour un prospect). Ses personnes ne sont pas
 * relues (`contacts` absent : les contacts du site ne changent pas). Un SIRET
 * mal saisi dans Pipedrive est rendu tel quel : le moteur écarte la fiche en
 * le disant, plutôt que d'effacer le SIRET du site.
 */
export function thirdPartyBody(organization: Json, siretField: string | null): CrmSiteBody | undefined {
  const id = idText(organization.id)
  if (!id) return undefined
  if (organization.is_deleted === true) return { dolibarrId: id, supprime: true }
  const address = isObject(organization.address) ? organization.address : {}
  const streetLine = [textOrNull(address.street_number, 20), textOrNull(address.route, 200)].filter(Boolean).join(' ')
  const fields = isObject(organization.custom_fields) ? organization.custom_fields : {}
  const siretRaw = siretField ? textOrNull(fields[siretField], 32) : null
  const won = Number(organization.won_deals_count ?? 0)
  return {
    dolibarrId: id,
    reference: null,
    statut: Number.isFinite(won) && won > 0 ? 'client' : 'prospect',
    nom: textOrNull(organization.name, 255),
    formeJuridique: null,
    siret: siretRaw ? (digitsOnly(siretRaw) ?? siretRaw) : null,
    siren: null,
    numeroTva: null,
    email: null,
    telephone: null,
    adresse: {
      // Sans rue détaillée (adresse saisie d'un bloc, non reconnue), la ligne complète.
      ligne1: streetLine || (textOrNull(address.locality, 120) ? null : textOrNull(address.value, 255)),
      ligne2: textOrNull(address.subpremise, 255),
      codePostal: textOrNull(address.postal_code, 20),
      ville: textOrNull(address.locality, 120),
      pays: countryCode(address.country),
    },
  }
}

async function pullThirdParties(session: CrmApiSession, { since, page }: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const siretField = siretFieldOf(session)
  const body = await get(
    session,
    `${V2}/organizations${query({
      limit: PIPEDRIVE_PAGE_SIZE,
      sort_by: 'update_time',
      sort_direction: 'asc',
      updated_since: since ? rfc3339(since) : null,
      include_fields: 'won_deals_count',
      custom_fields: siretField,
      cursor: page,
    })}`,
    'Lecture des entreprises',
  )
  const rows = Array.isArray(dataOf(body)) ? (dataOf(body) as unknown[]) : []
  const items: CrmSiteBody[] = []
  const skipped: string[] = []
  for (const row of rows) {
    const item = isObject(row) ? thirdPartyBody(row, siretField) : undefined
    if (!item) skipped.push('organisation Pipedrive sans identifiant')
    else if (item.supprime !== true && !item.nom) skipped.push(`organisation Pipedrive ${String(item.dolibarrId)} sans nom`)
    else items.push(item)
  }
  return { items, next: nextCursor(body), ...(skipped.length ? { skipped } : {}) }
}

async function pullProducts(session: CrmApiSession, { since, page }: CrmPullQuery): Promise<CrmPullPage<CrmProductRecord>> {
  const body = await get(
    session,
    `${V2}/products${query({
      limit: PIPEDRIVE_PAGE_SIZE,
      sort_by: 'update_time',
      sort_direction: 'asc',
      updated_since: since ? rfc3339(since) : null,
      cursor: page,
    })}`,
    'Lecture des produits',
  )
  const rows = Array.isArray(dataOf(body)) ? (dataOf(body) as unknown[]) : []
  const items: CrmProductRecord[] = []
  const skipped: string[] = []
  for (const row of rows) {
    const record = isObject(row) ? productRecord(row) : undefined
    if (record) items.push(record)
    else skipped.push('produit Pipedrive sans identifiant')
  }
  return { items, next: nextCursor(body), ...(skipped.length ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

export const pipedriveConnector: CrmApiConnector = {
  id: 'pipedrive',
  label: LABEL,
  credentialFields: [
    {
      name: 'apiToken',
      label: 'Jeton d’API personnel',
      help: 'Dans Pipedrive : menu du compte (en haut à droite) > Réglages personnels > API, ou app.pipedrive.com/settings/api.',
      secret: true,
    },
    {
      name: 'siretField',
      label: 'Clé du champ SIRET',
      help: 'Facultatif. Pipedrive n’a pas de SIRET : créez un champ texte « SIRET » sur les organisations et collez ici sa clé (menu « … » du champ > « Copier la clé API »).',
      secret: false,
      optional: true,
      example: '9dc80c50d78a15643bfc4ca79d76156a73a1ca0e',
    },
  ],
  keyPageUrl: 'https://pipedrive.readme.io/docs/how-to-find-the-api-token',
  setupSteps: [
    'Choisissez l’utilisateur Pipedrive au nom duquel le site écrira : de préférence un utilisateur dédié (« Site du centre »), qui voit toutes les organisations, personnes, affaires et produits de la société.',
    'Connecté sous cet utilisateur, ouvrez le menu du compte (en haut à droite) > Réglages personnels > API, ou l’adresse app.pipedrive.com/settings/api, et copiez le « jeton d’API personnel ».',
    'Collez-le dans « Jeton d’API personnel ». Il donne exactement les droits de cet utilisateur ; le régénérer dans Pipedrive coupe la connexion jusqu’à ce que le nouveau soit saisi ici.',
    'Facultatif, pour retrouver les entreprises par leur SIRET : dans Réglages de l’entreprise > Champs de données > Organisation, créez un champ de type texte « SIRET ».',
    'Survolez ce champ, ouvrez son menu « … » > « Copier la clé API » : collez cette suite de 40 caractères dans « Clé du champ SIRET ».',
  ],
  limits: [
    'Pipedrive n’a pas de factures : les factures se font hors de Pipedrive, le site n’y crée pas de facture brouillon des consommations et n’en relit aucune.',
    'Pipedrive n’a pas de contrats : les contrats restent tenus sur le site.',
    'Un devis devient une affaire Pipedrive, dont le titre porte la référence du site ; ses lignes sans produit Pipedrive sont recopiées dans une note de l’affaire.',
    'Pipedrive ne distingue pas client et prospect : une organisation qui a au moins une affaire gagnée est lue comme cliente, les autres comme prospects.',
    'Les personnes des organisations ne sont pas relues : les contacts du site ne changent pas. Adresse électronique, téléphone et TVA d’une entreprise ne sont pas tenus par Pipedrive.',
    'Sans « Clé du champ SIRET », le site retrouve les entreprises par l’adresse électronique de leurs contacts, puis par leur nom exact.',
  ],

  test: testConnection,
  companies: { find: findCompany, create: createCompany },
  contacts: { find: findContact, create: createContact },
  products: { find: findProduct },
  quotes: { find: findDeal, create: createDeal, outcome: dealOutcome, close: closeDeal },
  pull: { third_parties: pullThirdParties, products: pullProducts },
}
