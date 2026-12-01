import {
  CrmApiError,
  basisPointsToPercent,
  SAFE_SEARCH_VALUE,
  cachedAccessToken,
  callCrm,
  centsToDecimal,
  centsToNumber,
  credentialsCacheKey,
  crmFailureMessage,
  decimalToCents,
  forgetAccessToken,
  idText,
  lineTotalCents,
  pathOf,
  percentToBasisPoints,
  textOrNull,
  type CrmApiConnector,
  type CrmApiSession,
  type CrmCompanyInput,
  type CrmCompanySearch,
  type CrmContactInput,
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
 * Zoho CRM (ADR 102) : le site appelle l'API REST v8 de Zoho CRM
 * (https://www.zoho.com/crm/developer/docs/api/v8/) avec un « Self Client »
 * de la console API Zoho.
 *
 * - Jeton : `POST https://accounts.zoho.{région}/oauth/v2/token`
 *   (`grant_type=refresh_token`). La réponse donne le jeton d'une heure **et**
 *   `api_domain` (`https://www.zohoapis.eu`) : les deux sont gardés en
 *   mémoire (`cachedAccessToken`), jamais en base.
 * - Données : `{api_domain}/crm/v8/{module}`, en-tête
 *   `Authorization: Zoho-oauthtoken …`.
 * - Recherche : `/{module}/search?criteria=((Champ:equals:valeur))`. Zoho
 *   rapproche les valeurs (« equals » se comporte presque comme « contient »
 *   sur un texte) : chaque résultat est revérifié ici, à l'identique.
 * - Création : `trigger: []`, pour qu'aucune règle de workflow de Zoho (envoi
 *   de courriel, tâche…) ne parte d'un appel du site.
 *
 * Les devis sont des `Quotes`. Les factures brouillon des consommations ne
 * s'y créent pas : Zoho CRM numérote une facture dès sa création (numéro
 * automatique non modifiable), il n'a pas de vrai brouillon (voir `limits`).
 * Les factures émises se relisent.
 */

const LABEL = 'Zoho CRM'
const API_VERSION = 'v8'

/**
 * Taille des pages lues. Zoho en sert 200 au plus, mais la réponse d'un appel
 * sortant est lue sur 64 Kio au plus (`guardedRequest`) : une page trop
 * grosse serait coupée, donc illisible. Les champs demandés sont réduits au
 * nécessaire (`fields`) et les pages tenues petites.
 */
const ACCOUNTS_PAGE_SIZE = 50
const PRODUCTS_PAGE_SIZE = 100
const INVOICES_PAGE_SIZE = 50
const CONTACTS_PER_ACCOUNT = 100
const DELETED_PAGE_SIZE = 200
/** Zoho CRM refuse plus de 200 lignes dans un devis. */
const MAX_LINES = 200

/* ------------------------------------------------------------------------ */
/* Régions                                                                  */
/* ------------------------------------------------------------------------ */

/**
 * Le centre de données du compte Zoho : le compte, la console API et le jeton
 * vivent dans la même région. L'Europe (zoho.eu) par défaut : hébergement
 * européen (RGPD).
 */
const regions = {
  eu: { label: 'Europe (zoho.eu) — recommandé', accounts: 'https://accounts.zoho.eu', api: 'https://www.zohoapis.eu' },
  com: { label: 'États-Unis (zoho.com)', accounts: 'https://accounts.zoho.com', api: 'https://www.zohoapis.com' },
  in: { label: 'Inde (zoho.in)', accounts: 'https://accounts.zoho.in', api: 'https://www.zohoapis.in' },
  'com.au': { label: 'Australie (zoho.com.au)', accounts: 'https://accounts.zoho.com.au', api: 'https://www.zohoapis.com.au' },
  jp: { label: 'Japon (zoho.jp)', accounts: 'https://accounts.zoho.jp', api: 'https://www.zohoapis.jp' },
  ca: { label: 'Canada (zohocloud.ca)', accounts: 'https://accounts.zohocloud.ca', api: 'https://www.zohoapis.ca' },
  // À vérifier sur un compte de test : adresses de l'Arabie saoudite et du
  // Royaume-Uni, absentes de la page « refresh » de la documentation v8.
  sa: { label: 'Arabie saoudite (zoho.sa)', accounts: 'https://accounts.zoho.sa', api: 'https://www.zohoapis.sa' },
  uk: { label: 'Royaume-Uni (zoho.uk)', accounts: 'https://accounts.zoho.uk', api: 'https://www.zohoapis.uk' },
  'com.cn': { label: 'Chine (zoho.com.cn)', accounts: 'https://accounts.zoho.com.cn', api: 'https://www.zohoapis.com.cn' },
} as const

type ZohoRegion = keyof typeof regions

function regionOf(session: CrmApiSession): (typeof regions)[ZohoRegion] {
  const wanted = (session.credentials.region ?? '').trim() || 'eu'
  if (!Object.hasOwn(regions, wanted)) {
    throw new CrmApiError(`Région Zoho « ${wanted.slice(0, 20)} » inconnue : choisir celle du compte (eu pour l’Europe).`)
  }
  return regions[wanted as ZohoRegion]
}

/**
 * Le domaine d'API rendu avec le jeton : on n'y enverra le jeton que s'il
 * s'agit bien d'un domaine de Zoho (https, `zohoapis.*`).
 */
function trustedApiDomain(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return fallback
    if (!/(^|\.)zohoapis\.[a-z]{2,3}(\.[a-z]{2})?$/.test(url.hostname)) return fallback
    return url.origin
  } catch {
    return fallback
  }
}

/* ------------------------------------------------------------------------ */
/* Identifiants et jeton                                                    */
/* ------------------------------------------------------------------------ */

function credential(session: CrmApiSession, name: string, label: string): string {
  const value = (session.credentials[name] ?? '').trim()
  if (!value) throw new CrmApiError(`${label} manquant : le saisir dans Réglages > Connexion au CRM.`)
  return value
}

/** Nom API d'un champ personnalisé saisi à l'écran (`SIRET`, `Reference_site`), ou nul s'il est laissé vide. */
function optionalFieldName(session: CrmApiSession, name: string, label: string): string | null {
  const value = (session.credentials[name] ?? '').trim()
  if (!value) return null
  if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(value)) {
    throw new CrmApiError(`${label} : le nom API du champ (lettres, chiffres et _), comme « SIRET », pas son libellé.`)
  }
  return value
}

/** Le message de Zoho quand il refuse de rendre un jeton (il répond souvent 200 avec `error`). */
function tokenFailure(error: string): string {
  if (error === 'invalid_client' || error === 'invalid_client_secret') {
    return 'Jeton Zoho CRM : Client ID ou Client Secret refusé. Vérifier qu’ils viennent du Self Client de la console de la bonne région.'
  }
  if (error === 'invalid_code') {
    return 'Jeton Zoho CRM : jeton de rafraîchissement refusé (expiré, révoqué, ou d’une autre région). En générer un nouveau depuis le Self Client.'
  }
  if (/access denied|too many/i.test(error)) {
    return 'Jeton Zoho CRM : Zoho limite les demandes de jeton. Le prochain passage reprendra.'
  }
  return `Jeton Zoho CRM refusé (${error.slice(0, 80)}).`
}

type ZohoAuth = { token: string; apiDomain: string }

async function accessToken(session: CrmApiSession): Promise<ZohoAuth> {
  const region = regionOf(session)
  const clientId = credential(session, 'clientId', 'Client ID')
  const clientSecret = credential(session, 'clientSecret', 'Client Secret')
  const refreshToken = credential(session, 'refreshToken', 'Jeton de rafraîchissement')
  const { token, extra } = await cachedAccessToken(credentialsCacheKey('zoho', session.credentials), async () => {
    // Le formulaire porte les secrets : il n'est jamais gardé dans l'erreur (`sent`).
    const { status, body } = await callCrm(session, {
      method: 'POST',
      url: `${region.accounts}/oauth/v2/token`,
      form: { grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken },
    })
    const record = asRecord(body)
    const error = typeof record.error === 'string' ? record.error : null
    const access = typeof record.access_token === 'string' ? record.access_token : null
    if (status < 200 || status >= 300 || error || !access) {
      throw new CrmApiError(
        error ? tokenFailure(error) : crmFailureMessage('Jeton Zoho CRM', LABEL, status, body),
        status,
        undefined,
        'POST /oauth/v2/token',
      )
    }
    const expires = typeof record.expires_in === 'number' && record.expires_in > 0 ? record.expires_in : 3600
    return { token: access, expiresInSeconds: expires, extra: { apiDomain: trustedApiDomain(record.api_domain, region.api) } }
  })
  return { token, apiDomain: extra?.apiDomain ?? region.api }
}

/* ------------------------------------------------------------------------ */
/* Appels                                                                   */
/* ------------------------------------------------------------------------ */

type ZohoCall = {
  method: 'GET' | 'POST' | 'PUT'
  /** Chemin sous `/crm/v8` : `/Accounts/search`. */
  path: string
  query?: Record<string, string | undefined>
  json?: unknown
  /** `If-Modified-Since` : ne rendre que ce qui a changé depuis. */
  since?: Date | null
}

/** `2026-12-01T09:30:00+00:00` : le format de date que Zoho attend dans `If-Modified-Since`. */
export function zohoDateTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00')
}

/**
 * Appelle l'API de Zoho CRM et rend le corps d'une réponse réussie. `null` :
 * rien à rendre (204, 304 « rien de changé depuis », ou 404 avec
 * `notFoundIsEmpty`). Un jeton refusé (401) est redemandé une fois.
 */
async function zoho(
  session: CrmApiSession,
  call: ZohoCall,
  what: string,
  options: { notFoundIsEmpty?: boolean; recordErrors?: boolean } = {},
): Promise<unknown> {
  // `encodeURIComponent` plutôt que `URLSearchParams` : une espace devient %20, pas « + ».
  const search = Object.entries(call.query ?? {})
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
  for (let attempt = 0; ; attempt += 1) {
    const auth = await accessToken(session)
    const url = `${auth.apiDomain}/crm/${API_VERSION}${call.path}${search ? `?${search}` : ''}`
    const headers: Record<string, string> = { authorization: `Zoho-oauthtoken ${auth.token}` }
    if (call.since) headers['if-modified-since'] = zohoDateTime(call.since)
    const { status, body } = await callCrm(session, { method: call.method, url, headers, json: call.json })
    if (status === 401 && attempt === 0 && zohoCode(body) !== 'OAUTH_SCOPE_MISMATCH') {
      // Jeton expiré ou révoqué avant l'heure : il est redemandé une fois.
      forgetAccessToken(credentialsCacheKey('zoho', session.credentials))
      continue
    }
    if (status === 204 || status === 304) return null
    if (status >= 200 && status < 300) return body
    if (status === 404 && options.notFoundIsEmpty) return null
    // Une écriture refusée enregistrement par enregistrement (400, 207) : l'appelant lit le détail.
    if (options.recordErrors && (status === 400 || status === 207) && Array.isArray(asRecord(body).data)) return body
    throw new CrmApiError(zohoFailure(what, status, body), status, call.json, `${call.method} ${pathOf(url)}`)
  }
}

function zohoCode(body: unknown): string | null {
  const record = asRecord(body)
  return typeof record.code === 'string' ? record.code : null
}

function zohoFailure(what: string, status: number, body: unknown): string {
  const code = zohoCode(body)
  if (code === 'OAUTH_SCOPE_MISMATCH') {
    return `${what} : le jeton Zoho CRM n’a pas les droits nécessaires. Régénérer le code du Self Client avec les scopes indiqués dans Réglages > Connexion au CRM.`
  }
  if (code === 'INVALID_MODULE' || code === 'NOT_SUPPORTED_FEATURE' || code === 'FEATURE_NOT_SUPPORTED') {
    return `${what} : ce module n’existe pas dans cette édition de Zoho CRM (devis et factures demandent l’édition Standard ou plus).`
  }
  return crmFailureMessage(what, LABEL, status, body)
}

/**
 * Crée un enregistrement (`POST /{module}`) et rend son identifiant. Zoho
 * répond enregistrement par enregistrement : un « succès » HTTP peut porter
 * un refus (`status: "error"`). Un doublon refusé par une règle de Zoho
 * (`DUPLICATE_DATA`) rend la fiche existante.
 */
async function insertRecord(session: CrmApiSession, module: string, record: Record<string, unknown>, what: string): Promise<string> {
  const json = { data: [record], trigger: [] }
  const body = await zoho(session, { method: 'POST', path: `/${module}`, json }, what, { recordErrors: true })
  const first = asRecord(asArray(asRecord(body).data)[0])
  const details = asRecord(first.details)
  if (first.status === 'success') {
    const id = idText(details.id)
    if (id) return id
  }
  if (first.code === 'DUPLICATE_DATA') {
    // À vérifier sur un compte de test : forme de `details.duplicate_record`.
    const existing = idText(asRecord(details.duplicate_record).id)
    if (existing) return existing
  }
  const detail = [textOrNull(first.message, 200), textOrNull(details.api_name, 60)].filter(Boolean).join(' — ')
  throw new CrmApiError(`${what} : ${LABEL} refuse l’enregistrement${detail ? ` (${detail})` : ''}.`, null, json, `POST /crm/${API_VERSION}/${module}`)
}

/* ------------------------------------------------------------------------ */
/* Recherche                                                                */
/* ------------------------------------------------------------------------ */

/**
 * Valeur admise dans un critère de recherche : le jeu de `SAFE_SEARCH_VALUE`,
 * plus les parenthèses et virgules d'une raison sociale (« Martin (SARL) »),
 * que Zoho demande d'échapper d'une barre oblique inverse. Deux caractères au
 * moins (Zoho refuse en dessous). `undefined` : la valeur n'est pas cherchée.
 */
export function zohoCriterionValue(value: string): string | undefined {
  const text = value.trim()
  if (text.length < 2 || !SAFE_SEARCH_VALUE.test(text.replace(/[(),]/g, ''))) return undefined
  return text.replace(/[(),]/g, (char) => `\\${char}`)
}

/** `((Champ:operateur:valeur))`, la valeur échappée ; `undefined` si elle n'est pas cherchable. */
export function zohoCriteria(field: string, operator: 'equals' | 'starts_with', value: string): string | undefined {
  const escaped = zohoCriterionValue(value)
  return escaped === undefined ? undefined : `((${field}:${operator}:${escaped}))`
}

/**
 * Les enregistrements d'un module qui répondent au critère (première page,
 * 200 au plus). Une valeur non cherchable ne part pas : rien trouvé.
 *
 * À vérifier sur un compte de test : Zoho indexe la recherche avec un léger
 * délai ; une fiche créée l'instant d'avant peut ne pas encore y figurer.
 */
async function searchRecords(
  session: CrmApiSession,
  module: string,
  field: string,
  operator: 'equals' | 'starts_with',
  value: string,
  fields: readonly string[],
  what: string,
): Promise<Record<string, unknown>[]> {
  const criteria = zohoCriteria(field, operator, value)
  if (!criteria) return []
  const body = await zoho(
    session,
    { method: 'GET', path: `/${module}/search`, query: { criteria, fields: fields.join(','), per_page: '200' } },
    what,
    { notFoundIsEmpty: true },
  )
  return asArray(asRecord(body).data).map(asRecord)
}

const sameText = (a: unknown, b: string) => typeof a === 'string' && a.trim().toLocaleLowerCase('fr') === b.trim().toLocaleLowerCase('fr')
const digitsOf = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\D/g, '') : '')

/** L'identifiant d'une recherche (`Account_Name: { id, name }`). */
function lookupId(value: unknown): string | undefined {
  return idText(asRecord(value).id)
}

/* ------------------------------------------------------------------------ */
/* Entreprises et contacts                                                  */
/* ------------------------------------------------------------------------ */

async function findCompany(session: CrmApiSession, by: CrmCompanySearch): Promise<string | undefined> {
  const siretField = optionalFieldName(session, 'siretField', 'Champ SIRET')
  if (siretField && by.siret) {
    const siret = by.siret.replace(/\D/g, '')
    const found = await searchRecords(session, 'Accounts', siretField, 'equals', siret, ['Account_Name', siretField], 'Recherche de l’entreprise par SIRET')
    const hit = found.find((record) => digitsOf(record[siretField]) === siret)
    if (hit) return idText(hit.id)
  }
  if (siretField && by.siren && !by.siret) {
    const siren = by.siren.replace(/\D/g, '')
    const found = await searchRecords(session, 'Accounts', siretField, 'starts_with', siren, ['Account_Name', siretField], 'Recherche de l’entreprise par SIREN')
    const hit = found.find((record) => digitsOf(record[siretField]).slice(0, 9) === siren)
    if (hit) return idText(hit.id)
  }
  if (by.email) {
    // Un compte Zoho n'a pas d'adresse électronique : celle d'un de ses contacts le désigne.
    const found = await searchRecords(session, 'Contacts', 'Email', 'equals', by.email, ['Email', 'Account_Name'], 'Recherche de l’entreprise par adresse')
    for (const record of found) {
      const accountId = lookupId(record.Account_Name)
      if (accountId && sameText(record.Email, by.email)) return accountId
    }
  }
  if (by.name.trim()) {
    const found = await searchRecords(session, 'Accounts', 'Account_Name', 'equals', by.name, ['Account_Name'], 'Recherche de l’entreprise par nom')
    const hit = found.find((record) => sameText(record.Account_Name, by.name))
    if (hit) return idText(hit.id)
  }
  return undefined
}

async function createCompany(session: CrmApiSession, input: CrmCompanyInput): Promise<string> {
  const siretField = optionalFieldName(session, 'siretField', 'Champ SIRET')
  const street = [input.addressLine1, input.addressLine2].filter(Boolean).join(', ')
  const record: Record<string, unknown> = {
    Account_Name: input.name.slice(0, 200),
    // Zoho CRM n'a pas de statut client / prospect : le type de compte le porte.
    Account_Type: input.customer ? 'Customer' : 'Prospect',
  }
  if (input.phone) record.Phone = input.phone.slice(0, 30)
  if (street) record.Billing_Street = street.slice(0, 250)
  if (input.postalCode) record.Billing_Code = input.postalCode.slice(0, 30)
  if (input.city) record.Billing_City = input.city.slice(0, 30)
  if (input.country) record.Billing_Country = input.country.slice(0, 30)
  if (siretField && input.siret) record[siretField] = input.siret
  // Ni SIRET ni TVA natifs : faute de champ réglé, la description les garde lisibles.
  const notes = [!siretField && input.siret ? `SIRET : ${input.siret}` : null, input.vatNumber ? `TVA intracommunautaire : ${input.vatNumber}` : null]
  const description = notes.filter(Boolean).join('\n')
  if (description) record.Description = description
  return insertRecord(session, 'Accounts', record, 'Création de l’entreprise')
}

async function findContact(session: CrmApiSession, companyId: string, email: string): Promise<string | undefined> {
  const found = await searchRecords(session, 'Contacts', 'Email', 'equals', email, ['Email', 'Account_Name'], 'Recherche du contact')
  const hit = found.find((record) => sameText(record.Email, email) && lookupId(record.Account_Name) === companyId)
  return hit ? idText(hit.id) : undefined
}

async function createContact(session: CrmApiSession, companyId: string, input: CrmContactInput): Promise<string> {
  const record: Record<string, unknown> = {
    // Le nom est obligatoire dans Zoho CRM.
    Last_Name: (input.lastName.trim() || input.firstName.trim() || input.email || 'Contact').slice(0, 80),
    Account_Name: { id: companyId },
  }
  if (input.firstName.trim() && input.lastName.trim()) record.First_Name = input.firstName.trim().slice(0, 40)
  if (input.email) record.Email = input.email
  if (input.phone) record.Phone = input.phone.slice(0, 30)
  return insertRecord(session, 'Contacts', record, 'Création du contact')
}

/* ------------------------------------------------------------------------ */
/* Produits et taxes                                                        */
/* ------------------------------------------------------------------------ */

type ZohoTax = { name: string; bp: number }

/**
 * Les taxes réglées dans Zoho CRM (Configuration > Taxes) : une ligne de
 * devis ne porte une TVA que par le nom d'une de ces taxes.
 *
 * À vérifier sur un compte de test : `GET /org/taxes` et son scope
 * (`ZohoCRM.org.READ` ou `ZohoCRM.settings.READ`) — l'API documente
 * `taxes[]` avec `name`, `display_label` et `value`.
 */
async function orgTaxes(session: CrmApiSession): Promise<ZohoTax[]> {
  const body = await zoho(session, { method: 'GET', path: '/org/taxes' }, 'Lecture des taxes')
  const taxes: ZohoTax[] = []
  for (const raw of asArray(asRecord(body).taxes)) {
    const tax = asRecord(raw)
    const name = textOrNull(tax.name, 100)
    const bp = percentToBasisPoints(tax.value)
    if (name && bp !== undefined) taxes.push({ name, bp })
  }
  return taxes
}

/**
 * Le taux de TVA d'un produit. Zoho rend la taxe d'un produit par son nom
 * (« TVA 20 », ou « TVA - 20.0 % ») : le taux se lit dans le nom quand il y
 * est, sinon dans les taxes réglées. Nul s'il y en a zéro ou plusieurs.
 */
function productVatRate(value: unknown, taxes: readonly ZohoTax[] | null): number | null {
  const entries = asArray(value)
  if (entries.length !== 1) return null
  const entry = entries[0]
  if (entry && typeof entry === 'object') {
    const record = asRecord(entry)
    const bp = percentToBasisPoints(record.value ?? record.percentage)
    if (bp !== undefined) return bp
    return productVatRate([record.name ?? record.display_value], taxes)
  }
  if (typeof entry !== 'string') return null
  const inName = /(\d{1,3}(?:[.,]\d{1,3})?)\s*%/.exec(entry)
  if (inName) return percentToBasisPoints(inName[1]) ?? null
  return taxes?.find((tax) => tax.name.toLocaleLowerCase('fr') === entry.trim().toLocaleLowerCase('fr'))?.bp ?? null
}

/** Les taxes, quand un taux n'a pas pu se lire dans un nom ; nul si Zoho refuse de les donner. */
async function taxesIfNeeded(session: CrmApiSession, values: unknown[]): Promise<ZohoTax[] | null> {
  const needed = values.some((value) => {
    const entries = asArray(value)
    return entries.length === 1 && typeof entries[0] === 'string' && !/%/.test(entries[0])
  })
  if (!needed) return null
  return orgTaxes(session).catch(() => null)
}

const PRODUCT_FIELDS = ['Product_Name', 'Product_Code', 'Unit_Price', 'Tax', 'Product_Active', 'Usage_Unit', 'Modified_Time'] as const

async function findProduct(session: CrmApiSession, ref: string): Promise<CrmFoundProduct | undefined> {
  const found = await searchRecords(session, 'Products', 'Product_Code', 'equals', ref, PRODUCT_FIELDS, 'Recherche du produit')
  const hit = found.find((record) => sameText(record.Product_Code, ref))
  const id = hit ? idText(hit.id) : undefined
  if (!hit || !id) return undefined
  const taxes = await taxesIfNeeded(session, [hit.Tax])
  return { id, priceCents: decimalToCents(hit.Unit_Price) ?? null, vatRateBp: productVatRate(hit.Tax, taxes) }
}

/* ------------------------------------------------------------------------ */
/* Devis                                                                    */
/* ------------------------------------------------------------------------ */

const QUOTE_FIELDS = ['Subject', 'Quote_Stage', 'Quote_Number'] as const

/** Le champ du devis qui porte la référence du site : `siteReferenceField`, sinon le sujet (qui commence par elle). */
function quoteReferenceField(session: CrmApiSession): string | null {
  return optionalFieldName(session, 'siteReferenceField', 'Champ « référence du site »')
}

/** Le sujet du devis : il commence par la référence du site, que la recherche retrouve. */
export function quoteSubject(reference: string, title: string): string {
  const subject = title.trim().startsWith(reference) ? title.trim() : `${reference} — ${title.trim()}`
  return subject.slice(0, 255)
}

async function findQuote(session: CrmApiSession, reference: string): Promise<CrmDocumentRef | undefined> {
  const referenceField = quoteReferenceField(session)
  const fields = referenceField ? [...QUOTE_FIELDS, referenceField] : QUOTE_FIELDS
  const found = referenceField
    ? await searchRecords(session, 'Quotes', referenceField, 'equals', reference, fields, 'Recherche du devis')
    : await searchRecords(session, 'Quotes', 'Subject', 'starts_with', reference, fields, 'Recherche du devis')
  const hit = found.find((record) => {
    if (referenceField) return typeof record[referenceField] === 'string' && (record[referenceField] as string).trim() === reference
    const subject = typeof record.Subject === 'string' ? record.Subject.trim() : ''
    return subject === reference || subject.startsWith(`${reference} `)
  })
  const id = hit ? idText(hit.id) : undefined
  return hit && id ? { id, ref: textOrNull(hit.Quote_Number, 64) } : undefined
}

/**
 * Une ligne de devis Zoho (`Quoted_Items`). Les montants partent exacts :
 * `List_Price` × `Quantity`, moins `Discount` (un **montant**, calculé ici en
 * centimes), donnent le HT de la ligne du site.
 *
 * Zoho veut une quantité entière : une quantité décimale (1,5 heure) part
 * comme une ligne de quantité 1 au prix du total, le détail dans la
 * description.
 *
 * À vérifier sur un compte de test : un prix unitaire négatif (remise en
 * montant) est-il admis par Zoho sur une ligne ?
 */
export function zohoQuoteLine(line: CrmLineInput, productId: string, taxes: readonly ZohoTax[], currency: string): Record<string, unknown> {
  const gross = Math.round(line.unitPriceCents * line.quantity)
  const discount = gross - lineTotalCents(line)
  const wholeQuantity = Number.isInteger(line.quantity)
  const detail = wholeQuantity ? null : `${line.quantity} × ${centsToDecimal(line.unitPriceCents)} ${currency}`
  const description = [line.label, line.description, detail].filter(Boolean).join('\n').slice(0, 2000)
  const item: Record<string, unknown> = {
    Product_Name: { id: productId },
    Quantity: wholeQuantity ? line.quantity : 1,
    List_Price: centsToNumber(wholeQuantity ? line.unitPriceCents : gross),
    Discount: centsToNumber(discount),
    Description: description,
    Line_Tax: [],
  }
  if (line.vatRateBp > 0) {
    const tax = taxes.find((candidate) => candidate.bp === line.vatRateBp)
    if (!tax) {
      throw new CrmApiError(
        `Création du devis : aucune taxe de ${String(basisPointsToPercent(line.vatRateBp)).replace('.', ',')} % dans Zoho CRM. La créer dans Configuration > Taxes, puis relancer.`,
      )
    }
    item.Line_Tax = [{ name: tax.name, percentage: basisPointsToPercent(tax.bp) }]
  }
  return item
}

async function createQuote(session: CrmApiSession, input: CrmDocumentInput): Promise<CrmDocumentRef> {
  if (input.lines.length === 0) throw new CrmApiError('Création du devis : un devis sans ligne ne part pas vers Zoho CRM.')
  if (input.lines.length > MAX_LINES) throw new CrmApiError(`Création du devis : ${MAX_LINES} lignes au plus dans un devis Zoho CRM.`)
  const referenceField = quoteReferenceField(session)

  // Zoho CRM exige un produit sur chaque ligne : une ligne libre prend le produit « ligne libre » réglé.
  let freeProductId: string | null = null
  if (input.lines.some((line) => !line.productId)) {
    const code = (session.credentials.freeLineProductCode ?? '').trim()
    const free = code ? await findProduct(session, code) : undefined
    if (!free) {
      const missing = input.lines.find((line) => !line.productId)!
      throw new CrmApiError(
        code
          ? `Création du devis : le produit « ${code.slice(0, 40)} » (lignes libres) est introuvable dans Zoho CRM.`
          : `Création du devis : la ligne « ${missing.label.slice(0, 60)} » n’a pas de produit dans Zoho CRM, qui en exige un. Créer le produit, ou régler un produit « ligne libre » dans Réglages > Connexion au CRM.`,
      )
    }
    freeProductId = free.id
  }

  const taxes = input.lines.some((line) => line.vatRateBp > 0) ? await orgTaxes(session) : []
  const record: Record<string, unknown> = {
    Subject: quoteSubject(input.reference, input.title),
    Account_Name: { id: input.companyId },
    Quote_Stage: 'Draft',
    Quoted_Items: input.lines.map((line) => zohoQuoteLine(line, line.productId ?? freeProductId!, taxes, input.currency)),
  }
  if (referenceField) record[referenceField] = input.reference
  if (input.contactId) record.Contact_Name = { id: input.contactId }
  if (input.validUntil) record.Valid_Till = input.validUntil
  if (input.publicNote) record.Terms_and_Conditions = input.publicNote.slice(0, 32_000)
  const description = [`Devis du site, émis le ${input.issuedOn}.`, input.privateNote].filter(Boolean).join('\n')
  record.Description = description.slice(0, 32_000)
  // La devise est celle de l'organisation Zoho (EUR attendu) : `Currency` ne
  // s'envoie que si la multidevise est activée, ce que le site ne sait pas.
  const id = await insertRecord(session, 'Quotes', record, 'Création du devis')
  return { id, ref: null }
}

/** Issue d'un stade de devis Zoho : Closed Won ou Confirmed → accepté ; Closed Lost → refusé. */
export function quoteOutcomeOf(stage: unknown): CrmQuoteOutcome {
  const text = typeof stage === 'string' ? stage.trim().toLowerCase() : ''
  if (text === 'closed won' || text === 'confirmed') return 'accepted'
  if (text === 'closed lost') return 'refused'
  return 'open'
}

async function quoteOutcome(session: CrmApiSession, id: string): Promise<CrmQuoteOutcome> {
  const quoteId = safeId(id)
  // À vérifier sur un compte de test : un devis supprimé répond-il 204, 404 ou 400 (INVALID_DATA) ?
  const body = await zoho(
    session,
    { method: 'GET', path: `/Quotes/${quoteId}`, query: { fields: 'Quote_Stage' } },
    'Lecture de l’issue du devis',
    { notFoundIsEmpty: true },
  )
  const record = asArray(asRecord(body).data)[0]
  if (!record) return 'missing'
  return quoteOutcomeOf(asRecord(record).Quote_Stage)
}

async function closeQuote(session: CrmApiSession, id: string, accepted: boolean, note: string): Promise<void> {
  const quoteId = safeId(id)
  const json = { data: [{ Quote_Stage: accepted ? 'Closed Won' : 'Closed Lost' }], trigger: [] }
  const body = await zoho(session, { method: 'PUT', path: `/Quotes/${quoteId}`, json }, 'Clôture du devis', { recordErrors: true })
  const first = asRecord(asArray(asRecord(body).data)[0])
  if (first.status && first.status !== 'success') {
    throw new CrmApiError(`Clôture du devis : ${LABEL} refuse le changement de stade (${textOrNull(first.message, 200) ?? 'sans détail'}).`, null, json)
  }
  if (note.trim()) {
    await insertRecord(
      session,
      'Notes',
      { Parent_Id: { module: { api_name: 'Quotes' }, id: quoteId }, Note_Content: note.slice(0, 32_000) },
      'Note de clôture du devis',
    )
  }
}

/** Un identifiant Zoho dans un chemin : des chiffres seulement. */
function safeId(id: string): string {
  if (!/^\d{1,30}$/.test(id)) throw new CrmApiError(`Identifiant Zoho CRM illisible : « ${id.slice(0, 30)} ».`)
  return id
}

/* ------------------------------------------------------------------------ */
/* Lecture paginée                                                          */
/* ------------------------------------------------------------------------ */

/**
 * Le curseur rendu au moteur : `p3` (numéro de page), `t…` (`page_token` de
 * Zoho, exigé au-delà de 2 000 fiches), `d2` (page des fiches supprimées,
 * lues après les autres quand `since` est donné).
 */
type Cursor = { phase: 'records'; page: number; token: string | null } | { phase: 'deleted'; page: number }

export function readCursor(value: string | null): Cursor {
  if (!value) return { phase: 'records', page: 1, token: null }
  if (value.startsWith('t') && value.length > 1) return { phase: 'records', page: 0, token: value.slice(1) }
  const page = Number(value.slice(1))
  if (!Number.isInteger(page) || page < 1) throw new CrmApiError('Lecture de Zoho CRM : curseur de page illisible, la lecture reprend du début au prochain passage.')
  return value.startsWith('d') ? { phase: 'deleted', page } : { phase: 'records', page, token: null }
}

type RecordsPage = { records: Record<string, unknown>[]; next: string | null }

/** Une page d'un module, triée par date de modification, avec ce qui a changé depuis `since`. */
async function listPage(
  session: CrmApiSession,
  module: string,
  fields: readonly string[],
  perPage: number,
  query: CrmPullQuery,
  what: string,
): Promise<RecordsPage & { deleted: string[] }> {
  const cursor = readCursor(query.page)
  if (cursor.phase === 'deleted') {
    const body = await zoho(
      session,
      { method: 'GET', path: `/${module}/deleted`, query: { type: 'all', page: String(cursor.page), per_page: String(DELETED_PAGE_SIZE) }, since: query.since },
      `${what} (supprimées)`,
      { notFoundIsEmpty: true },
    )
    const deleted = asArray(asRecord(body).data)
      .map((raw) => idText(asRecord(raw).id))
      .filter((id): id is string => Boolean(id))
    const more = asRecord(asRecord(body).info).more_records === true
    return { records: [], deleted, next: more ? `d${cursor.page + 1}` : null }
  }
  const body = await zoho(
    session,
    {
      method: 'GET',
      path: `/${module}`,
      query: {
        fields: fields.join(','),
        per_page: String(perPage),
        sort_by: 'Modified_Time',
        sort_order: 'asc',
        ...(cursor.token ? { page_token: cursor.token } : { page: String(cursor.page) }),
      },
      since: query.since,
    },
    what,
    { notFoundIsEmpty: true },
  )
  const info = asRecord(asRecord(body).info)
  const records = asArray(asRecord(body).data).map(asRecord)
  let next: string | null = null
  if (info.more_records === true) {
    const token = typeof info.next_page_token === 'string' && info.next_page_token ? info.next_page_token : null
    next = token ? `t${token}` : `p${(cursor.token ? 0 : cursor.page) + 1}`
    if (!token && cursor.token) next = null // Zoho ne rend plus de jeton : rien de sûr pour continuer.
  } else if (query.since) {
    // Après les fiches modifiées, celles supprimées depuis.
    next = 'd1'
  }
  return { records, deleted: [], next }
}

/* ------------------------------------------------------------------------ */
/* Lecture : entreprises                                                    */
/* ------------------------------------------------------------------------ */

const ACCOUNT_FIELDS = ['Account_Name', 'Account_Type', 'Account_Number', 'Phone', 'Billing_Street', 'Billing_Code', 'Billing_City', 'Billing_Country', 'Modified_Time'] as const
const CONTACT_FIELDS = ['First_Name', 'Last_Name', 'Full_Name', 'Email', 'Phone', 'Mobile', 'Title'] as const

/** Code pays ISO d'une adresse Zoho (texte libre) : `FR`, « France » ; nul sinon (le site prend FR). */
function countryCode(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  if (/^[A-Za-z]{2}$/.test(text)) return text.toUpperCase()
  const known: Record<string, string> = { france: 'FR', belgique: 'BE', belgium: 'BE', suisse: 'CH', switzerland: 'CH', luxembourg: 'LU', monaco: 'MC' }
  return known[text.toLowerCase()] ?? null
}

/** Statut du site : le type de compte « Customer » est un client, tout autre type (ou aucun) un prospect. */
function accountStatus(type: unknown): 'client' | 'prospect' {
  return typeof type === 'string' && type.trim().toLowerCase() === 'customer' ? 'client' : 'prospect'
}

/** Les contacts d'un compte (liste liée). `undefined` s'il y en a trop pour une page : ceux du site ne sont alors pas remplacés. */
async function accountContacts(session: CrmApiSession, accountId: string): Promise<CrmSiteBody[] | undefined> {
  const body = await zoho(
    session,
    { method: 'GET', path: `/Accounts/${safeId(accountId)}/Contacts`, query: { fields: CONTACT_FIELDS.join(','), per_page: String(CONTACTS_PER_ACCOUNT) } },
    'Lecture des contacts',
    { notFoundIsEmpty: true },
  )
  if (asRecord(asRecord(body).info).more_records === true) return undefined
  const contacts: CrmSiteBody[] = []
  for (const raw of asArray(asRecord(body).data)) {
    const contact = asRecord(raw)
    const id = idText(contact.id)
    const fullName =
      textOrNull(contact.Full_Name, 255) ?? textOrNull([contact.First_Name, contact.Last_Name].filter((part) => typeof part === 'string').join(' '), 255)
    if (!id || !fullName) continue
    contacts.push({
      dolibarrId: id,
      nom: fullName,
      fonction: textOrNull(contact.Title, 255),
      email: textOrNull(contact.Email, 255),
      telephone: textOrNull(contact.Phone, 40) ?? textOrNull(contact.Mobile, 40),
      facturation: false,
    })
  }
  return contacts
}

/** Le corps `POST /api/dolibarr/tiers` d'un compte Zoho. */
export function accountBody(account: Record<string, unknown>, siretField: string | null, contacts: CrmSiteBody[] | undefined): CrmSiteBody | string {
  const id = idText(account.id)
  if (!id) return 'Compte Zoho sans identifiant : écarté.'
  const name = textOrNull(account.Account_Name, 255)
  if (!name) return `Compte Zoho ${id} sans nom : écarté.`
  const siret = siretField ? digitsOf(account[siretField]) : ''
  const [line1 = null, ...rest] = (typeof account.Billing_Street === 'string' ? account.Billing_Street : '')
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)
  const body: CrmSiteBody = {
    dolibarrId: id,
    reference: textOrNull(account.Account_Number, 64),
    statut: accountStatus(account.Account_Type),
    nom: name,
    siret: siret.length === 14 ? siret : null,
    numeroTva: null,
    // Un compte Zoho n'a pas d'adresse électronique : celle du premier contact qui en a une.
    email: contacts?.map((contact) => contact.email).find((email): email is string => typeof email === 'string') ?? null,
    telephone: textOrNull(account.Phone, 40),
    adresse: {
      ligne1: line1 ? line1.slice(0, 255) : null,
      ligne2: rest.length ? rest.join(', ').slice(0, 255) : null,
      codePostal: textOrNull(account.Billing_Code, 20),
      ville: textOrNull(account.Billing_City, 120),
      pays: countryCode(account.Billing_Country),
    },
  }
  if (contacts) body.contacts = contacts.slice(0, 200)
  return body
}

async function pullThirdParties(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const siretField = optionalFieldName(session, 'siretField', 'Champ SIRET')
  const fields = siretField ? [...ACCOUNT_FIELDS, siretField] : ACCOUNT_FIELDS
  const page = await listPage(session, 'Accounts', fields, ACCOUNTS_PAGE_SIZE, query, 'Lecture des entreprises')
  const items: CrmSiteBody[] = page.deleted.map((id) => ({ dolibarrId: id, supprime: true }))
  const skipped: string[] = []
  for (const account of page.records) {
    const id = idText(account.id)
    const contacts = id && /^\d+$/.test(id) ? await accountContacts(session, id) : undefined
    const body = accountBody(account, siretField, contacts)
    if (typeof body === 'string') skipped.push(body)
    else items.push(body)
  }
  return { items, next: page.next, ...(skipped.length ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Lecture : produits                                                       */
/* ------------------------------------------------------------------------ */

/** Un produit Zoho, lu comme un produit Dolibarr (ADR 049). */
export function productRecord(product: Record<string, unknown>, taxes: readonly ZohoTax[] | null): CrmProductRecord | string {
  const id = idText(product.id)
  if (!id) return 'Produit Zoho sans identifiant : écarté.'
  const ref = textOrNull(product.Product_Code, 128)
  if (!ref) return `Produit Zoho ${id} sans code produit : écarté (la référence fait tout).`
  const unit = typeof product.Usage_Unit === 'string' ? product.Usage_Unit : ''
  return {
    crmId: id,
    ref,
    label: textOrNull(product.Product_Name, 255) ?? ref,
    // La description n'est pas lue en liste : elle peut peser 32 000 caractères par produit.
    description: null,
    priceCents: decimalToCents(product.Unit_Price) ?? null,
    vatRateBp: productVatRate(product.Tax, taxes),
    // Zoho CRM ne distingue pas service et bien : tout produit est lu comme un service.
    isService: true,
    // Pas d'abonnement natif : une unité d'usage « mois » / « month » (valeur à ajouter à la liste) le dit.
    monthly: /mois|month/i.test(unit),
    active: product.Product_Active !== false,
    removed: false,
  }
}

async function pullProducts(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmProductRecord>> {
  const page = await listPage(session, 'Products', PRODUCT_FIELDS, PRODUCTS_PAGE_SIZE, query, 'Lecture des produits')
  const items: CrmProductRecord[] = page.deleted.map((id) => ({
    crmId: id,
    ref: '',
    label: '',
    description: null,
    priceCents: null,
    vatRateBp: null,
    isService: true,
    monthly: false,
    active: false,
    removed: true,
  }))
  const skipped: string[] = []
  const taxes = await taxesIfNeeded(
    session,
    page.records.map((record) => record.Tax),
  )
  for (const product of page.records) {
    const record = productRecord(product, taxes)
    if (typeof record === 'string') skipped.push(record)
    else items.push(record)
  }
  return { items, next: page.next, ...(skipped.length ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Lecture : factures émises                                                */
/* ------------------------------------------------------------------------ */

const INVOICE_FIELDS = ['Invoice_Number', 'Subject', 'Status', 'Invoice_Date', 'Due_Date', 'Grand_Total', 'Tax', 'Sub_Total', 'Discount', 'Account_Name', 'Currency', 'Modified_Time'] as const

/**
 * Statut du site d'un statut de facture Zoho (liste modifiable par chaque
 * organisation ; par défaut Created, Approved, Delivered, Cancelled).
 * « Created » est le brouillon : la facture n'est pas montrée au client.
 */
export function invoiceStatusOf(status: unknown): 'a_payer' | 'payee' | 'abandonnee' | 'brouillon' {
  const text = typeof status === 'string' ? status.trim().toLowerCase() : ''
  if (/paid|payée|payee|réglée|reglee/.test(text)) return 'payee'
  if (/cancel|annul|void/.test(text)) return 'abandonnee'
  if (!text || text === 'created' || /draft|brouillon/.test(text)) return 'brouillon'
  return 'a_payer'
}

const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)

/** Le corps `POST /api/dolibarr/factures` d'une facture Zoho. */
export function invoiceBody(invoice: Record<string, unknown>): CrmSiteBody | string {
  const id = idText(invoice.id)
  if (!id) return 'Facture Zoho sans identifiant : écartée.'
  const statut = invoiceStatusOf(invoice.Status)
  if (statut === 'brouillon') return { dolibarrId: id, statut }
  const accountId = lookupId(invoice.Account_Name)
  if (!accountId) return `Facture Zoho ${id} sans compte : écartée.`
  const numero = textOrNull(invoice.Invoice_Number, 64)
  if (!numero) return `Facture Zoho ${id} sans numéro : écartée.`
  if (!isDate(invoice.Invoice_Date)) return `Facture Zoho ${numero} sans date de facture : écartée.`
  const ttc = decimalToCents(invoice.Grand_Total)
  if (ttc === undefined) return `Facture Zoho ${numero} sans montant total : écartée.`
  // Le HT : le total moins la taxe ; à défaut, le sous-total moins la remise.
  const tax = decimalToCents(invoice.Tax)
  const subTotal = decimalToCents(invoice.Sub_Total)
  const ht = tax !== undefined ? ttc - tax : subTotal !== undefined ? subTotal - (decimalToCents(invoice.Discount) ?? 0) : undefined
  if (ht === undefined) return `Facture Zoho ${numero} sans montant HT lisible : écartée.`
  const currency = typeof invoice.Currency === 'string' && /^[A-Z]{3}$/.test(invoice.Currency) ? invoice.Currency : 'EUR'
  const due = isDate(invoice.Due_Date) && invoice.Due_Date >= invoice.Invoice_Date ? invoice.Due_Date : null
  // Zoho CRM n'a pas d'avoir : une facture négative en tient lieu.
  const credit = ttc < 0
  return {
    dolibarrId: id,
    tiersDolibarrId: accountId,
    numero,
    type: credit ? 'avoir' : 'facture',
    statut,
    date: invoice.Invoice_Date,
    echeance: due,
    montantHtCentimes: ht,
    montantTtcCentimes: ttc,
    // Zoho CRM ne suit pas les règlements : le reste à payer est le TTC.
    resteAPayerCentimes: null,
    devise: currency,
    pdf: null,
  }
}

async function pullInvoices(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const page = await listPage(session, 'Invoices', INVOICE_FIELDS, INVOICES_PAGE_SIZE, query, 'Lecture des factures')
  const items: CrmSiteBody[] = page.deleted.map((id) => ({ dolibarrId: id, supprime: true }))
  const skipped: string[] = []
  for (const invoice of page.records) {
    const body = invoiceBody(invoice)
    if (typeof body === 'string') skipped.push(body)
    else items.push(body)
  }
  return { items, next: page.next, ...(skipped.length ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Outils                                                                   */
/* ------------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

/** Les droits à cocher dans le Self Client, séparés par des virgules. */
export const ZOHO_SCOPES = 'ZohoCRM.modules.ALL,ZohoCRM.org.READ,ZohoCRM.settings.READ,ZohoSearch.securesearch.READ'

export const zohoConnector: CrmApiConnector = {
  id: 'zoho',
  label: LABEL,
  credentialFields: [
    {
      name: 'region',
      label: 'Région du compte Zoho',
      help: 'Celle de l’adresse où vous vous connectez à Zoho : zoho.eu pour un compte européen.',
      secret: false,
      kind: 'select',
      options: Object.entries(regions).map(([value, region]) => ({ value, label: region.label })),
      defaultValue: 'eu',
    },
    {
      name: 'clientId',
      label: 'Client ID',
      help: 'Console API Zoho > Self Client > onglet « Client Secret » : la ligne « Client ID ».',
      secret: false,
      example: '1000.XXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    },
    {
      name: 'clientSecret',
      label: 'Client Secret',
      help: 'Même onglet que le Client ID, ligne « Client Secret ».',
      secret: true,
    },
    {
      name: 'refreshToken',
      label: 'Jeton de rafraîchissement',
      help: 'Le « refresh_token » obtenu en échangeant le code généré par le Self Client (voir les étapes). Il n’expire pas tant qu’il n’est pas révoqué.',
      secret: true,
      example: '1000.xxxxxxxx.xxxxxxxx',
    },
    {
      name: 'siretField',
      label: 'Champ SIRET des comptes (facultatif)',
      help: 'Zoho CRM n’a pas de SIRET : si vous avez créé un champ personnalisé pour lui dans les comptes, son nom API (Configuration > Modules et champs > Comptes).',
      secret: false,
      example: 'SIRET',
      optional: true,
    },
    {
      name: 'siteReferenceField',
      label: 'Champ « référence du site » des devis (facultatif)',
      help: 'Nom API d’un champ texte des devis où ranger la référence du site (DV-2026-0001). Vide : le sujet du devis commence par elle.',
      secret: false,
      example: 'Reference_site',
      optional: true,
    },
    {
      name: 'freeLineProductCode',
      label: 'Produit « ligne libre » (facultatif)',
      help: 'Zoho CRM exige un produit sur chaque ligne de devis : le code d’un produit générique, utilisé pour les lignes du site sans produit.',
      secret: false,
      example: 'LIGNE-LIBRE',
      optional: true,
    },
  ],
  keyPageUrl: 'https://api-console.zoho.eu/',
  setupSteps: [
    'Ouvrir la console API Zoho de sa région (https://api-console.zoho.eu/ pour l’Europe) avec un compte administrateur de Zoho CRM.',
    'Choisir « Self Client » puis « Create » : l’onglet « Client Secret » donne le Client ID et le Client Secret.',
    `Onglet « Generate Code » : coller les scopes ${ZOHO_SCOPES}, choisir 10 minutes, une description (« Site du centre »), puis l’organisation Zoho CRM ; copier le code affiché.`,
    'Dans les 10 minutes, échanger ce code contre le jeton de rafraîchissement : envoyer à https://accounts.zoho.eu/oauth/v2/token (adresse de sa région) les champs grant_type=authorization_code, client_id, client_secret et code — par exemple avec la commande curl -X POST "https://accounts.zoho.eu/oauth/v2/token" -d grant_type=authorization_code -d client_id=… -d client_secret=… -d code=… ; la réponse donne « refresh_token ».',
    'Saisir ici la région, le Client ID, le Client Secret et le jeton de rafraîchissement, puis « Tester la connexion ».',
    'Dans Zoho CRM, créer dans Configuration > Taxes les taux de TVA utilisés (20 %, 10 %…) et, si des lignes de devis n’ont pas de produit, un produit « ligne libre » dont vous saisirez le code.',
  ],
  limits: [
    'Les devis (Quotes) et les factures n’existent que dans les éditions Standard et plus de Zoho CRM : en édition gratuite, le flux « Devis » échoue.',
    'Zoho CRM numérote une facture dès sa création (numéro automatique), sans vrai brouillon : le site n’y crée pas les factures brouillon des consommations.',
    'Zoho CRM n’a pas de contrats : le flux « Contrats » ne s’y ouvre pas.',
    'Pas de SIRET ni de numéro de TVA natifs sur un compte : un champ personnalisé peut porter le SIRET (« Champ SIRET »).',
    'Pas de statut client / prospect : le type de compte « Customer » est lu comme client, tout autre comme prospect.',
    'Chaque ligne de devis doit porter un produit Zoho et une taxe réglée dans Zoho : régler un produit « ligne libre » pour les lignes sans produit.',
    'Les factures émises se relisent sans lien PDF ni suivi des règlements (Zoho CRM ne les tient pas).',
  ],

  async test(session) {
    try {
      const body = await zoho(session, { method: 'GET', path: '/org' }, 'Test de connexion')
      const org = asRecord(asArray(asRecord(body).org)[0])
      const name = textOrNull(org.company_name, 80)
      return { ok: true, statusCode: 200, message: `Connexion à Zoho CRM réussie${name ? ` (organisation « ${name} »)` : ''}.` }
    } catch (error) {
      if (error instanceof CrmApiError) return { ok: false, statusCode: error.status, message: error.message }
      return { ok: false, statusCode: null, message: error instanceof Error ? error.message : 'Zoho CRM injoignable.' }
    }
  },

  companies: { find: findCompany, create: createCompany },
  contacts: { find: findContact, create: createContact },
  products: { find: findProduct },
  quotes: { find: findQuote, create: createQuote, outcome: quoteOutcome, close: closeQuote },
  pull: {
    third_parties: pullThirdParties,
    products: pullProducts,
    invoices: pullInvoices,
  },
}
