import { shortExternalText } from '../connecteurs.ts'
import {
  CrmApiError,
  SAFE_SEARCH_VALUE,
  basisPointsToPercent,
  cachedAccessToken,
  callCrm,
  centsToNumber,
  credentialsCacheKey,
  crmFailureMessage,
  decimalToCents,
  externalMessage,
  forgetAccessToken,
  idText,
  pathOf,
  splitFullName,
  textOrNull,
  type CrmApiConnector,
  type CrmApiSession,
  type CrmDocumentInput,
  type CrmLineInput,
  type CrmProductRecord,
  type CrmPullPage,
  type CrmPullQuery,
  type CrmQuoteOutcome,
  type CrmSiteBody,
} from './commun.ts'

/**
 * Salesforce (ADR 102) : le site l'appelle lui-même, par l'API REST, avec une
 * application connectée (ou External Client App) au flux OAuth « client
 * credentials » : aucune personne ne se connecte, les appels se font au nom
 * de l'utilisateur d'exécution choisi dans l'application.
 *
 * Ce que le connecteur fait :
 *
 * - **Entreprises** : `Account`. Salesforce n'a ni SIRET ni numéro de TVA en
 *   standard : le SIRET se lit et s'écrit dans un champ personnalisé désigné à
 *   l'écran (`siretField`, comme `SIRET__c`) ; sans lui, la recherche passe
 *   par l'adresse électronique des contacts, puis par le nom exact. Un compte
 *   n'a pas non plus d'adresse électronique : celle du plus ancien contact en
 *   tient lieu à la lecture.
 * - **Contacts** : `Contact`, rattaché par `AccountId`.
 * - **Devis** : une `Opportunity` et ses `OpportunityLineItem`, créés d'un
 *   seul appel `composite` « tout ou rien » : un envoi interrompu ne laisse
 *   jamais une opportunité sans ses lignes. La référence du site est dans le
 *   nom de l'opportunité (cherchable par `LIKE`), ou dans un champ désigné à
 *   l'écran (`siteReferenceField`) : `find` la retrouve, un envoi rejoué ne
 *   crée pas de doublon. Les montants sont HT : Salesforce n'a pas de TVA sur
 *   une opportunité, le taux est écrit dans la description de chaque ligne.
 * - **Lignes libres** : une ligne d'opportunité exige une entrée du catalogue
 *   standard (`PricebookEntryId`). Choix : un **produit générique** (code
 *   `SITE-LIGNE-LIBRE` par défaut, prix standard 0), créé une fois par la
 *   direction (`setupSteps`), porte toute ligne sans produit ; le libellé, la
 *   description et le prix du site vont sur la ligne. Décrire ces lignes dans
 *   la description de l'opportunité aurait faussé son montant.
 * - **Issue** : `IsClosed` / `IsWon`. Clôture : la première étape active
 *   gagnée (ou perdue) lue dans `OpportunityStage`, jamais un nom codé en dur.
 * - **Lecture** : comptes (avec leurs contacts), produits (avec le prix du
 *   catalogue standard), contrats (`Contract`), par `SystemModstamp`, par
 *   pages de 200 (`nextRecordsUrl`). Après un premier passage, la lecture se
 *   fait par `queryAll` : une fiche supprimée remonte avec `IsDeleted`, et se
 *   rend « supprimée ».
 * - **Factures** : pas dans Salesforce standard (Billing, Revenue Cloud sont
 *   payants) — ni factures brouillon, ni factures émises.
 *
 * Toute valeur insérée dans une requête SOQL passe par `SAFE_SEARCH_VALUE`
 * puis par `soqlQuote` (apostrophes, antislashs) ; un nom de champ réglé à
 * l'écran est vérifié (`FIELD_NAME`) avant d'entrer dans une requête.
 */

/** Version de l'API REST : Summer '25, stable, soutenue plusieurs années. */
export const SALESFORCE_API_VERSION = 'v64.0'
const DATA = `/services/data/${SALESFORCE_API_VERSION}`
const LABEL = 'Salesforce'
/** Taille d'une page de lecture (`Sforce-Query-Options`) : Salesforce n'accepte pas moins de 200. */
const PAGE_SIZE = 200
/**
 * Salesforce ne dit pas la durée de son jeton (`expires_in` absent) : elle
 * suit le délai d'inactivité de la session de l'organisation, 15 minutes au
 * plus court. On le garde 15 minutes ; un 401 le fait redemander de toute
 * façon.
 */
const TOKEN_LIFETIME_SECONDS = 15 * 60
/** Code du produit générique qui porte les lignes libres. */
export const FREE_LINE_PRODUCT_CODE = 'SITE-LIGNE-LIBRE'
/** Lignes par sous-requête `composite/sobjects` ; une requête `composite` en admet 5. */
const LINES_PER_COLLECTION = 200
const MAX_LINES = LINES_PER_COLLECTION * 5

/** Identifiant Salesforce : 15 ou 18 caractères alphanumériques. */
const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/
/** Nom d'API d'un champ (`SIRET__c`, `ns__Code__c`) : rien d'autre ne peut entrer dans une requête. */
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,78}[A-Za-z0-9]$/
/** Suite d'une lecture, telle que Salesforce la donne : `/services/data/v64.0/query/01gD0000002HU6KIAW-2000`. */
const NEXT_RECORDS_PATH = /^\/services\/data\/v\d{2,3}\.0\/query(?:All)?\/[A-Za-z0-9-]{1,80}$/

type SfRecord = Record<string, unknown>

/* ------------------------------------------------------------------------ */
/* SOQL                                                                     */
/* ------------------------------------------------------------------------ */

/**
 * Chaîne SOQL entre apostrophes : antislash et apostrophe échappés, ainsi que
 * les sauts de ligne et tabulations (séquences de la référence SOQL).
 */
export function soqlQuote(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  return `'${escaped}'`
}

/** Motif `LIKE` qui contient `value` : en plus, `%` et `_` perdent leur sens de joker. */
export function soqlLikeContains(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
  return `'%${escaped}%'`
}

/** Instant SOQL (`2026-12-01T09:30:00Z`), à la seconde inférieure : relire un peu plus, jamais moins. */
export function soqlDateTime(date: Date): string {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

/** Valeur que l'on accepte de chercher : le jeu de caractères commun, puis l'échappement. */
const searchable = (value: string | null | undefined): value is string => Boolean(value) && SAFE_SEARCH_VALUE.test(value!)

/* ------------------------------------------------------------------------ */
/* Identifiants, jeton, appels                                              */
/* ------------------------------------------------------------------------ */

function baseUrlOf(session: CrmApiSession): string {
  const base = (session.credentials.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!/^https:\/\/[^/?#\s]+$/.test(base)) {
    throw new CrmApiError(
      'Adresse Salesforce absente ou illisible : l’adresse « My Domain », comme https://societe.my.salesforce.com, dans Réglages > Connexion au CRM.',
    )
  }
  return base
}

/** Un nom de champ réglé à l'écran, ou nul s'il ne l'est pas. Illisible : refusé, jamais mis dans une requête. */
function configuredField(session: CrmApiSession, name: string, label: string): string | null {
  const value = (session.credentials[name] ?? '').trim()
  if (!value) return null
  if (!FIELD_NAME.test(value)) {
    throw new CrmApiError(`« ${label} » : le nom d’API d’un champ Salesforce est attendu, comme SIRET__c (lettres, chiffres et « _ »).`)
  }
  return value
}

function freeLineProductCode(session: CrmApiSession): string {
  const code = (session.credentials.freeLineProductCode ?? '').trim() || FREE_LINE_PRODUCT_CODE
  if (!SAFE_SEARCH_VALUE.test(code)) {
    throw new CrmApiError('« Code du produit des lignes libres » : lettres, chiffres, « . », « - » ou « _ ».')
  }
  return code
}

const cacheKey = (session: CrmApiSession) => credentialsCacheKey('salesforce', session.credentials)

/** Phrase d'échec de la demande de jeton : ce que la direction doit corriger dans Salesforce. */
function tokenFailureMessage(status: number, body: unknown): string {
  const what = 'Obtention du jeton Salesforce'
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const error = typeof record.error === 'string' ? record.error : ''
  const description = typeof record.error_description === 'string' ? record.error_description.toLowerCase() : ''
  if (error === 'invalid_client_id' || error === 'invalid_client') {
    return `${what} : Salesforce refuse la clé ou le secret du consommateur (${error}). Les recopier depuis l’application connectée (Gérer les détails du consommateur).`
  }
  if (error === 'unsupported_grant_type' || description.includes('grant type not supported')) {
    return `${what} : le flux « client credentials » n’est pas activé dans l’application connectée (${error || status}).`
  }
  if (error === 'invalid_grant' && description.includes('user')) {
    return `${what} : aucun utilisateur d’exécution (« Run As ») n’est choisi pour le flux « client credentials », ou il est inactif (${error}).`
  }
  if (status === 404) {
    return `${what} : cette adresse ne répond pas comme un Salesforce (404). Mettre l’adresse « My Domain », comme https://societe.my.salesforce.com.`
  }
  if (status >= 200 && status < 300) return `${what} : Salesforce n’a pas rendu de jeton.`
  return crmFailureMessage(what, LABEL, status, body)
}

async function fetchToken(session: CrmApiSession): Promise<{ token: string; expiresInSeconds: number }> {
  const base = baseUrlOf(session)
  const clientId = (session.credentials.clientId ?? '').trim()
  const clientSecret = (session.credentials.clientSecret ?? '').trim()
  if (!clientId || !clientSecret) {
    throw new CrmApiError('Clé ou secret du consommateur Salesforce absent : Réglages > Connexion au CRM.')
  }
  const { status, body } = await callCrm(session, {
    method: 'POST',
    url: `${base}/services/oauth2/token`,
    form: { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret },
  })
  const token = status >= 200 && status < 300 && body && typeof body === 'object' ? (body as { access_token?: unknown }).access_token : undefined
  // Le corps envoyé n'est jamais gardé : il porte le secret.
  if (typeof token !== 'string' || !token) throw new CrmApiError(tokenFailureMessage(status, body), status, undefined, 'POST /services/oauth2/token')
  const expiresIn = Number((body as { expires_in?: unknown }).expires_in)
  return { token, expiresInSeconds: Number.isFinite(expiresIn) && expiresIn > 120 ? expiresIn : TOKEN_LIFETIME_SECONDS }
}

async function accessToken(session: CrmApiSession): Promise<string> {
  return (await cachedAccessToken(cacheKey(session), () => fetchToken(session))).token
}

type SfCall = {
  method: 'GET' | 'POST' | 'PATCH'
  /** Chemin depuis l'adresse de l'instance : `/services/data/v64.0/…`. */
  path: string
  what: string
  json?: unknown
  headers?: Record<string, string>
  notFoundIsEmpty?: boolean
}

/**
 * Un appel à l'API, jeton compris. Sur 401 (jeton expiré ou révoqué), le
 * jeton est oublié et l'appel refait une fois avec un jeton neuf.
 */
async function sf(session: CrmApiSession, call: SfCall): Promise<unknown> {
  const url = `${baseUrlOf(session)}${call.path}`
  for (let attempt = 0; ; attempt += 1) {
    const token = await accessToken(session)
    const { status, body } = await callCrm(session, {
      method: call.method,
      url,
      headers: { authorization: `Bearer ${token}`, ...call.headers },
      json: call.json,
    })
    if (status === 401 && attempt === 0) {
      forgetAccessToken(cacheKey(session))
      continue
    }
    if (status >= 200 && status < 300) return body
    if (status === 404 && call.notFoundIsEmpty) return null
    // Le journal garde le chemin, jamais la requête SOQL (`pathOf` ôte `?q=`).
    throw new CrmApiError(crmFailureMessage(call.what, LABEL, status, body), status, call.json, `${call.method} ${pathOf(url)}`)
  }
}

type QueryPage = { records: SfRecord[]; next: string | null }

function readQueryPage(body: unknown, what: string): QueryPage {
  const page = body && typeof body === 'object' ? (body as { records?: unknown; done?: unknown; nextRecordsUrl?: unknown }) : null
  if (!page || !Array.isArray(page.records)) {
    throw new CrmApiError(`${what} : réponse illisible de Salesforce (coupée, ou d’un autre format).`)
  }
  const records = page.records.filter((record): record is SfRecord => Boolean(record) && typeof record === 'object')
  const next = page.done === false && typeof page.nextRecordsUrl === 'string' ? page.nextRecordsUrl : null
  return { records, next }
}

/** Une requête SOQL ; `all` : `queryAll`, qui rend aussi les fiches supprimées (corbeille, fusion). */
async function soql(session: CrmApiSession, query: string, what: string, all = false): Promise<QueryPage> {
  const body = await sf(session, {
    method: 'GET',
    path: `${DATA}/${all ? 'queryAll' : 'query'}?q=${encodeURIComponent(query)}`,
    what,
    headers: { 'Sforce-Query-Options': `batchSize=${PAGE_SIZE}` },
  })
  return readQueryPage(body, what)
}

/** La page suivante d'une lecture : seul un chemin de suite Salesforce est suivi. */
async function queryMore(session: CrmApiSession, next: string, what: string): Promise<QueryPage> {
  if (!NEXT_RECORDS_PATH.test(next)) throw new CrmApiError(`${what} : page suivante illisible, la lecture reprendra du début.`)
  const body = await sf(session, { method: 'GET', path: next, what, headers: { 'Sforce-Query-Options': `batchSize=${PAGE_SIZE}` } })
  return readQueryPage(body, what)
}

async function firstId(session: CrmApiSession, query: string, what: string, field = 'Id'): Promise<string | undefined> {
  const { records } = await soql(session, query, what)
  return records[0] ? idText(records[0][field]) : undefined
}

/** Identifiant d'un objet créé (`POST /sobjects/…` rend `{ id, success, errors }`). */
async function createRecord(session: CrmApiSession, object: string, fields: SfRecord, what: string): Promise<string> {
  // Un champ sans valeur n'est pas envoyé : il garde la valeur par défaut de Salesforce.
  const json = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
  const body = await sf(session, { method: 'POST', path: `${DATA}/sobjects/${object}`, what, json })
  const id = body && typeof body === 'object' ? idText((body as { id?: unknown }).id) : undefined
  if (!id) throw new CrmApiError(`${what} : Salesforce n’a pas rendu l’identifiant créé.`, null, json)
  return id
}

/** L'identifiant du catalogue de prix standard. */
async function standardPricebookId(session: CrmApiSession): Promise<string> {
  const id = await firstId(session, 'SELECT Id FROM Pricebook2 WHERE IsStandard = true LIMIT 1', 'Lecture du catalogue de prix standard')
  if (!id || !SF_ID.test(id)) throw new CrmApiError('Salesforce n’a pas de catalogue de prix standard lisible par l’utilisateur d’exécution.')
  return id
}

/* ------------------------------------------------------------------------ */
/* Lecture des fiches                                                        */
/* ------------------------------------------------------------------------ */

const text = (value: unknown, max = 255) => textOrNull(value, max)
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
/** Champ facultatif d'un corps envoyé : absent plutôt que vide. */
const put = (value: string | null | undefined, max: number) => (value && value.trim() ? cut(value.trim(), max) : undefined)

/** Les pays que l'on reconnaît écrits en toutes lettres ; un code à deux lettres passe tel quel. */
const COUNTRY_NAMES: Record<string, string> = {
  france: 'FR',
  belgique: 'BE',
  belgium: 'BE',
  suisse: 'CH',
  switzerland: 'CH',
  luxembourg: 'LU',
  monaco: 'MC',
  allemagne: 'DE',
  germany: 'DE',
  espagne: 'ES',
  spain: 'ES',
  italie: 'IT',
  italy: 'IT',
  'royaume-uni': 'GB',
  'united kingdom': 'GB',
}

export function countryCode(value: unknown): string | null {
  const country = text(value, 80)
  if (!country) return null
  if (/^[A-Za-z]{2}$/.test(country)) return country.toUpperCase()
  return COUNTRY_NAMES[country.toLowerCase()] ?? null
}

/** Les enregistrements d'une sous-requête (`Contacts`, `PricebookEntries`) ; `undefined` si elle n'est pas complète. */
function childRecords(value: unknown): SfRecord[] | undefined {
  if (value === null || value === undefined) return []
  if (typeof value !== 'object') return undefined
  const page = value as { records?: unknown; done?: unknown }
  if (!Array.isArray(page.records) || page.done === false) return undefined
  return page.records.filter((record): record is SfRecord => Boolean(record) && typeof record === 'object')
}

/** Un compte Salesforce, au format de `POST /api/dolibarr/tiers`. */
export function accountToSiteBody(record: SfRecord, siretField: string | null): CrmSiteBody | undefined {
  const id = idText(record.Id)
  if (!id) return undefined
  if (record.IsDeleted === true) return { dolibarrId: id, supprime: true }

  const identifier = siretField ? (text(record[siretField], 40) ?? '').replace(/[\s.\-]/g, '') : ''
  const street = (text(record.BillingStreet, 1000) ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const type = text(record.Type, 255) ?? ''

  const children = childRecords(record.Contacts)
  const contacts = children?.flatMap((contact) => {
    const contactId = idText(contact.Id)
    if (!contactId) return []
    const name = [text(contact.FirstName), text(contact.LastName)].filter(Boolean).join(' ') || text(contact.Email) || contactId
    return [
      {
        dolibarrId: contactId,
        nom: name,
        fonction: text(contact.Title),
        email: text(contact.Email, 254),
        telephone: text(contact.Phone, 40),
        facturation: false,
      },
    ]
  })
  // Un compte Salesforce n'a pas d'adresse électronique : celle du plus
  // ancien contact qui en a une en tient lieu (sinon le site la viderait).
  const email = contacts?.find((contact) => contact.email)?.email ?? null

  return {
    dolibarrId: id,
    reference: text(record.AccountNumber, 64),
    // Salesforce ne ferme pas un compte : client, sauf un type « Prospect ».
    statut: /^prospect/i.test(type) ? 'prospect' : 'client',
    nom: text(record.Name, 255),
    formeJuridique: null,
    siret: /^\d{14}$/.test(identifier) ? identifier : null,
    siren: /^\d{9}$/.test(identifier) ? identifier : null,
    numeroTva: null,
    email,
    telephone: text(record.Phone, 40),
    adresse: {
      ligne1: street[0] ?? null,
      ligne2: street.slice(1).join(', ') || null,
      codePostal: text(record.BillingPostalCode, 20),
      ville: text(record.BillingCity, 120),
      pays: countryCode(record.BillingCountry),
    },
    clientId: null,
    // Sous-requête incomplète (plus de 200 contacts) : les contacts du site ne changent pas.
    ...(contacts ? { contacts } : {}),
  }
}

const CONTRACT_TYPES = ['domiciliation', 'bureau', 'coworking', 'autre'] as const

function contractType(value: unknown): (typeof CONTRACT_TYPES)[number] {
  const word = (text(value, 80) ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
  return (CONTRACT_TYPES as readonly string[]).includes(word) ? (word as (typeof CONTRACT_TYPES)[number]) : 'autre'
}

const dateOnly = (value: unknown): string | null => {
  const day = text(value, 40)
  return day && /^\d{4}-\d{2}-\d{2}/.test(day) ? day.slice(0, 10) : null
}

export type ContractFields = { type: string | null; resource: string | null; amount: string }

/**
 * Un contrat Salesforce, au format de `POST /api/dolibarr/contrats` ; une
 * phrase pour le journal s'il ne peut pas l'être (loyer absent).
 */
export function contractToSiteBody(record: SfRecord, fields: ContractFields): CrmSiteBody | string {
  const id = idText(record.Id)
  if (!id) return 'Contrat sans identifiant : ignoré.'
  if (record.IsDeleted === true) return { dolibarrId: id, supprime: true }
  const amountCents = decimalToCents(record[fields.amount])
  if (amountCents === undefined || amountCents < 0) {
    return `Contrat ${text(record.ContractNumber, 64) ?? id} : loyer mensuel HT absent ou illisible, non repris.`
  }
  // `StatusCode` est la catégorie du statut, stable quels que soient les libellés de l'organisation.
  const statusCode = text(record.StatusCode, 40)
  const statut = statusCode === 'Activated' ? 'en_cours' : statusCode === 'Terminated' || statusCode === 'Expired' ? 'termine' : 'brouillon'
  const term = Number(record.ContractTerm)
  return {
    dolibarrId: id,
    reference: text(record.ContractNumber, 64),
    tiersDolibarrId: idText(record.AccountId) ?? null,
    type: fields.type ? contractType(record[fields.type]) : 'autre',
    statut,
    debut: dateOnly(record.StartDate),
    fin: dateOnly(record.EndDate),
    // Pas de date de résiliation en standard : un contrat résilié ou échu finit à sa date de fin.
    resilieLe: null,
    motifResiliation: null,
    ressource: fields.resource ? text(record[fields.resource], 64) : null,
    prix: {
      montantHtCentimes: amountCents,
      periodicite: 'mensuel',
      tauxTva: '20',
      devise: 'EUR',
    },
    ...(Number.isInteger(term) && term >= 1 && term <= 120 ? { engagementMois: term } : {}),
    contratId: null,
  }
}

/** Un produit et son prix du catalogue standard. */
function productRecord(product: SfRecord, entry: SfRecord | undefined): CrmProductRecord | undefined {
  const crmId = idText(product.Id)
  const ref = text(product.ProductCode, 255)
  if (!crmId || !ref) return undefined
  return {
    crmId,
    ref,
    label: text(product.Name, 255) ?? ref,
    description: text(product.Description, 4000),
    priceCents: entry ? (decimalToCents(entry.UnitPrice) ?? null) : null,
    // Ni TVA ni durée de facturation sur un produit Salesforce standard : la
    // référence du tarif (ADR 049) dit l'unité.
    vatRateBp: null,
    isService: true,
    monthly: false,
    active: product.IsActive === true && (!entry || entry.IsActive !== false),
    removed: product.IsDeleted === true,
  }
}

/* ------------------------------------------------------------------------ */
/* Devis : l'opportunité                                                    */
/* ------------------------------------------------------------------------ */

/** Le nom de l'opportunité porte toujours la référence du site (120 caractères au plus). */
export function opportunityName(reference: string, title: string): string {
  const name = title.includes(reference) ? title : `${reference} — ${title}`
  if (name.length <= 120) return name
  const at = name.indexOf(reference)
  return at + reference.length <= 119 ? `${name.slice(0, 119)}…` : `${`${reference} — ${title}`.slice(0, 119)}…`
}

/** La référence figure-t-elle telle quelle dans ce nom (pas `DV-2026-00012` pour `DV-2026-0001`) ? */
function namesReference(name: string, reference: string): boolean {
  const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, 'u').test(name)
}

function lineDescription(line: CrmLineInput): string {
  const parts = [line.label.trim(), line.description?.trim()].filter(Boolean).join(' — ')
  return cut(`${parts} (TVA ${String(basisPointsToPercent(line.vatRateBp)).replace('.', ',')} %)`, 255)
}

function opportunityDescription(input: CrmDocumentInput): string {
  const parts = [
    `Devis ${input.reference} créé par le site du centre. Montants HT ; le taux de TVA de chaque ligne est dans sa description.`,
    input.publicNote?.trim() ? `Note au client : ${input.publicNote.trim()}` : null,
    input.privateNote?.trim() ? `Note interne : ${input.privateNote.trim()}` : null,
  ]
  return cut(parts.filter(Boolean).join('\n\n'), 32_000)
}

/** Première étape active non close : celle d'une opportunité qui s'ouvre. Gagnée ou perdue : celle d'une clôture. */
async function stageName(session: CrmApiSession, wanted: 'open' | 'won' | 'lost'): Promise<string> {
  const where =
    wanted === 'open' ? 'IsClosed = false' : wanted === 'won' ? 'IsClosed = true AND IsWon = true' : 'IsClosed = true AND IsWon = false'
  // À vérifier sur un compte de test : une organisation à plusieurs processus
  // de vente peut refuser une étape absente du processus du type
  // d'enregistrement par défaut de l'utilisateur d'exécution.
  const { records } = await soql(
    session,
    `SELECT ApiName, MasterLabel FROM OpportunityStage WHERE IsActive = true AND ${where} ORDER BY SortOrder LIMIT 1`,
    'Lecture des étapes d’opportunité',
  )
  // `StageName` prend le nom d'API de la valeur ; le libellé s'il n'y en a pas.
  const stage = records[0] ? (text(records[0].ApiName) ?? text(records[0].MasterLabel)) : null
  if (!stage) {
    const word = wanted === 'open' ? 'ouverte' : wanted === 'won' ? 'gagnée' : 'perdue'
    throw new CrmApiError(`Salesforce n’a aucune étape d’opportunité ${word} active : la créer dans Configuration > Étapes d’opportunité.`)
  }
  return stage
}

/** L'entrée du catalogue standard de chaque ligne : celle de son produit, sinon celle du produit générique. */
async function lineEntries(session: CrmApiSession, lines: readonly CrmLineInput[]): Promise<{ pricebookId: string; entries: string[] }> {
  const pricebookId = await standardPricebookId(session)
  const freeCode = freeLineProductCode(session)
  const productIds = [...new Set(lines.map((line) => line.productId).filter((id): id is string => Boolean(id) && SF_ID.test(id!)))]
  const conditions = [`Product2.ProductCode = ${soqlQuote(freeCode)}`]
  if (productIds.length > 0) conditions.push(`Product2Id IN (${productIds.map(soqlQuote).join(', ')})`)
  // À vérifier sur un compte de test : une organisation multidevise a une
  // entrée par devise et par produit ; on prend la première.
  const { records } = await soql(
    session,
    `SELECT Id, Product2Id, Product2.ProductCode FROM PricebookEntry WHERE Pricebook2Id = ${soqlQuote(pricebookId)} AND IsActive = true AND (${conditions.join(' OR ')}) ORDER BY CreatedDate`,
    'Recherche des prix du catalogue standard',
  )
  const byProduct = new Map<string, string>()
  let freeEntry: string | undefined
  for (const record of records) {
    const entryId = idText(record.Id)
    const productId = idText(record.Product2Id)
    if (!entryId || !productId) continue
    const product = record.Product2 && typeof record.Product2 === 'object' ? (record.Product2 as SfRecord) : {}
    if (!freeEntry && text(product.ProductCode)?.toLowerCase() === freeCode.toLowerCase()) freeEntry = entryId
    if (!byProduct.has(productId)) byProduct.set(productId, entryId)
  }
  const entries = lines.map((line) => (line.productId && byProduct.get(line.productId)) || freeEntry)
  if (entries.some((entry) => !entry)) {
    throw new CrmApiError(
      `Ligne sans produit Salesforce : créer le produit générique de code « ${freeCode} », actif, avec un prix standard de 0 (voir les étapes de mise en place).`,
    )
  }
  return { pricebookId, entries: entries as string[] }
}

/** Les messages d'échec d'une réponse `composite` (une sous-requête refusée, une ligne refusée). */
function compositeFailures(responses: SfRecord[]): string[] {
  const messages: string[] = []
  const collect = (value: unknown) => {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!item || typeof item !== 'object') continue
      const { errorCode, statusCode } = item as { errorCode?: unknown; statusCode?: unknown }
      // Les autres sous-requêtes, annulées à cause de la première : rien à dire de plus.
      if (errorCode === 'PROCESSING_HALTED' || statusCode === 'ALL_OR_NONE_OPERATION_ROLLED_BACK') continue
      const message = externalMessage(item)
      if (message) messages.push(message)
    }
  }
  for (const response of responses) {
    const status = Number(response.httpStatusCode)
    const body = response.body
    if (!(status >= 200 && status < 300)) collect(body)
    else if (Array.isArray(body)) {
      for (const result of body) {
        if (result && typeof result === 'object' && (result as { success?: unknown }).success === false) collect((result as { errors?: unknown }).errors)
      }
    }
  }
  return [...new Set(messages)]
}

/* ------------------------------------------------------------------------ */
/* Lectures paginées                                                        */
/* ------------------------------------------------------------------------ */

/** Première page (`since` : `queryAll`, pour voir les suppressions) ou page suivante. */
async function pullPage(session: CrmApiSession, query: CrmPullQuery, build: (where: string) => string, what: string): Promise<QueryPage> {
  if (query.page) return queryMore(session, query.page, what)
  const where = query.since ? ` WHERE SystemModstamp > ${soqlDateTime(query.since)}` : ''
  return soql(session, build(where), what, query.since !== null)
}

/** Préfixes du curseur des produits : les produits modifiés, puis les prix modifiés seuls. */
const PRODUCTS_PHASE = 'produits:'
const PRICES_PHASE = 'prix:'

async function pullProducts(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmProductRecord>> {
  const what = 'Lecture des produits'
  const pricebookId = await standardPricebookId(session)
  const freeCode = freeLineProductCode(session).toLowerCase()
  const keep = (record: CrmProductRecord | undefined): record is CrmProductRecord => Boolean(record) && record!.ref.toLowerCase() !== freeCode
  const skipped: string[] = []

  // Second temps (lecture depuis `since` seulement) : un prix changé ne
  // touche pas le `SystemModstamp` du produit ; on relit les entrées du
  // catalogue standard modifiées, avec leur produit.
  if (query.page?.startsWith(PRICES_PHASE)) {
    const rest = query.page.slice(PRICES_PHASE.length)
    const page = rest
      ? await queryMore(session, rest, what)
      : await soql(
          session,
          `SELECT Id, UnitPrice, IsActive, Product2.Id, Product2.ProductCode, Product2.Name, Product2.Description, Product2.IsActive FROM PricebookEntry WHERE Pricebook2Id = ${soqlQuote(pricebookId)} AND SystemModstamp > ${soqlDateTime(query.since ?? new Date(0))} ORDER BY SystemModstamp, Id`,
          what,
        )
    const items = page.records
      .map((entry) => (entry.Product2 && typeof entry.Product2 === 'object' ? productRecord(entry.Product2 as SfRecord, entry) : undefined))
      .filter(keep)
    return { items, next: page.next ? `${PRICES_PHASE}${page.next}` : null }
  }

  const page = await pullPage(
    session,
    { since: query.since, page: query.page ? query.page.replace(PRODUCTS_PHASE, '') : null },
    (where) =>
      `SELECT Id, ProductCode, Name, Description, IsActive, IsDeleted, (SELECT UnitPrice, IsActive FROM PricebookEntries WHERE Pricebook2Id = ${soqlQuote(pricebookId)} AND IsDeleted = false ORDER BY CreatedDate LIMIT 1) FROM Product2${where} ORDER BY SystemModstamp, Id`,
    what,
  )
  const items: CrmProductRecord[] = []
  for (const product of page.records) {
    const record = productRecord(product, childRecords(product.PricebookEntries)?.[0])
    if (!record) {
      if (product.IsDeleted !== true) skipped.push(`Produit ${idText(product.Id) ?? '?'} sans code produit : ignoré.`)
      continue
    }
    if (keep(record)) items.push(record)
  }
  const next = page.next ? `${PRODUCTS_PHASE}${page.next}` : query.since ? PRICES_PHASE : null
  return { items, next, ...(skipped.length ? { skipped } : {}) }
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

export const salesforceConnector: CrmApiConnector = {
  id: 'salesforce',
  label: LABEL,
  credentialFields: [
    {
      name: 'baseUrl',
      label: 'Adresse Salesforce (My Domain)',
      help: 'Configuration > My Domain : « URL My Domain actuelle ». Pas l’adresse de Lightning (…lightning.force.com).',
      secret: false,
      kind: 'url',
      example: 'https://societe.my.salesforce.com',
    },
    {
      name: 'clientId',
      label: 'Clé du consommateur',
      help: 'Dans l’application connectée : Gérer les détails du consommateur > Clé du consommateur (Consumer Key).',
      secret: false,
      kind: 'text',
    },
    {
      name: 'clientSecret',
      label: 'Secret du consommateur',
      help: 'Au même endroit : Secret du consommateur (Consumer Secret).',
      secret: true,
    },
    {
      name: 'siretField',
      label: 'Champ SIRET des comptes',
      help: 'Facultatif. Salesforce n’a pas de SIRET : le nom d’API du champ personnalisé qui le porte sur les comptes.',
      secret: false,
      kind: 'text',
      example: 'SIRET__c',
      optional: true,
    },
    {
      name: 'siteReferenceField',
      label: 'Champ « référence du site » des opportunités',
      help: 'Facultatif. Un champ texte des opportunités (idéalement « ID externe ») où ranger la référence du devis. Sans lui, elle est dans le nom de l’opportunité.',
      secret: false,
      kind: 'text',
      example: 'Reference_site__c',
      optional: true,
    },
    {
      name: 'freeLineProductCode',
      label: 'Code du produit des lignes libres',
      help: 'Le produit générique qui porte les lignes sans produit Salesforce (prix standard 0).',
      secret: false,
      kind: 'text',
      defaultValue: FREE_LINE_PRODUCT_CODE,
      optional: true,
    },
    {
      name: 'contractAmountField',
      label: 'Champ du loyer mensuel HT des contrats',
      help: 'Nécessaire pour relire les contrats : un champ devise des contrats, le prix HT par mois que l’espace client affiche.',
      secret: false,
      kind: 'text',
      example: 'Loyer_mensuel__c',
      optional: true,
    },
    {
      name: 'contractTypeField',
      label: 'Champ du type de contrat',
      help: 'Facultatif. Une liste de valeurs des contrats : domiciliation, bureau, coworking ou autre (« autre » sans ce champ).',
      secret: false,
      kind: 'text',
      example: 'Type_contrat__c',
      optional: true,
    },
    {
      name: 'contractResourceField',
      label: 'Champ de la ressource du contrat',
      help: 'Facultatif. Un champ texte des contrats : le code de la ressource du site (bureau, boîte aux lettres), comme BUR-12.',
      secret: false,
      kind: 'text',
      example: 'Ressource__c',
      optional: true,
    },
  ],
  keyPageUrl: 'https://developer.salesforce.com/blogs/2023/03/using-the-client-credentials-flow-for-easier-api-authentication',
  setupSteps: [
    'Dans Salesforce, Configuration > Gestionnaire d’applications > Nouvelle application connectée (ou « Nouvelle External Client App »), nommée par exemple « Site du centre ».',
    'Cocher « Activer les paramètres OAuth », mettre l’adresse du site comme URL de rappel (elle ne sert pas), et la portée « Gérer les données utilisateur via les API (api) ».',
    'Cocher « Activer le flux des informations d’identification du client » (client credentials), puis enregistrer.',
    'Gérer > Modifier les politiques : sous « Flux des informations d’identification du client », choisir l’utilisateur d’exécution (« Run As »), de préférence un utilisateur d’intégration réservé à l’API.',
    'Donner à cet utilisateur la lecture, la création et la modification des comptes, contacts, opportunités, produits d’opportunité et rôles de contact, la lecture des produits, des catalogues de prix et des contrats, et l’accès aux champs réglés ci-dessous.',
    `Créer le produit générique des lignes libres : code produit « ${FREE_LINE_PRODUCT_CODE} », actif, avec un prix standard de 0.`,
    'Gérer les détails du consommateur : copier la clé et le secret du consommateur dans Réglages > Connexion au CRM.',
    'Configuration > My Domain : copier l’« URL My Domain actuelle » (https://societe.my.salesforce.com) comme adresse Salesforce.',
    'Facultatif : désigner les champs personnalisés du SIRET des comptes, de la référence du site sur les opportunités, et du loyer, du type et de la ressource des contrats.',
  ],
  limits: [
    'Salesforce n’a pas de factures en standard (Salesforce Billing et Revenue Cloud sont des options payantes) : ni factures brouillon des consommations, ni relecture des factures émises.',
    'Les devis sont des opportunités, en montants HT : Salesforce n’a pas de TVA sur une opportunité, le taux est écrit dans la description de chaque ligne.',
    `Une ligne sans produit Salesforce passe par le produit générique « ${FREE_LINE_PRODUCT_CODE} », à créer une fois.`,
    'Pas de SIRET ni de numéro de TVA sur un compte en standard : le SIRET passe par un champ personnalisé à désigner ; le numéro de TVA n’est pas transmis.',
    'Un compte n’a pas d’adresse électronique : le site prend celle du plus ancien contact du compte.',
    'Un contact modifié seul ne remonte qu’à la prochaine modification de son compte.',
    'Les contrats ne se relisent que si le champ du loyer mensuel est désigné ; sans champ de type, ils sont de type « autre ». Pas de date de résiliation en standard : un contrat résilié finit à sa date de fin.',
    'Organisation multidevise : le devis est créé dans la devise par défaut de l’utilisateur d’exécution.',
    'L’API REST n’est ouverte que dans les éditions Enterprise, Unlimited, Performance, Developer, ou Professional avec l’option API.',
  ],

  async test(session) {
    try {
      await sf(session, { method: 'GET', path: `${DATA}/`, what: 'Test de connexion' })
      return { ok: true, statusCode: 200, message: `Salesforce accepte les identifiants (API ${SALESFORCE_API_VERSION}).` }
    } catch (error) {
      if (error instanceof CrmApiError) return { ok: false, statusCode: error.status, message: error.message }
      return { ok: false, statusCode: null, message: error instanceof Error ? error.message : 'Salesforce injoignable.' }
    }
  },

  companies: {
    async find(session, by) {
      const siretField = configuredField(session, 'siretField', 'Champ SIRET des comptes')
      if (siretField) {
        if (by.siret && /^\d{14}$/.test(by.siret)) {
          const id = await firstId(
            session,
            `SELECT Id FROM Account WHERE ${siretField} = ${soqlQuote(by.siret)} ORDER BY CreatedDate LIMIT 1`,
            'Recherche du compte par SIRET',
          )
          if (id) return id
        }
        const siren = by.siren ?? (by.siret ? by.siret.slice(0, 9) : null)
        if (siren && /^\d{9}$/.test(siren)) {
          const id = await firstId(
            session,
            `SELECT Id FROM Account WHERE ${siretField} LIKE ${soqlQuote(`${siren}%`)} ORDER BY CreatedDate LIMIT 1`,
            'Recherche du compte par SIREN',
          )
          if (id) return id
        }
      }
      const email = by.email?.trim().toLowerCase()
      if (searchable(email)) {
        const id = await firstId(
          session,
          `SELECT AccountId FROM Contact WHERE Email = ${soqlQuote(email)} AND AccountId != null ORDER BY CreatedDate LIMIT 1`,
          'Recherche du compte par l’adresse d’un contact',
          'AccountId',
        )
        if (id) return id
      }
      const name = by.name.trim()
      if (searchable(name)) {
        return firstId(session, `SELECT Id FROM Account WHERE Name = ${soqlQuote(name)} ORDER BY CreatedDate LIMIT 1`, 'Recherche du compte par son nom')
      }
      return undefined
    },

    async create(session, input) {
      const siretField = configuredField(session, 'siretField', 'Champ SIRET des comptes')
      const street = [input.addressLine1, input.addressLine2].filter((line) => line && line.trim()).join('\n')
      const json: SfRecord = {
        Name: cut(input.name.trim(), 255),
        // Valeurs de la liste « Type » livrée par Salesforce.
        // À vérifier sur un compte de test : une liste restreinte ou retouchée peut refuser ces valeurs.
        Type: input.customer ? 'Customer - Direct' : 'Prospect',
        Phone: put(input.phone, 40),
        BillingStreet: put(street, 255),
        BillingPostalCode: put(input.postalCode, 20),
        BillingCity: put(input.city, 40),
        // À vérifier sur un compte de test : avec les listes de pays et d'États
        // activées, `BillingCountry` attend le libellé du pays ; le code ISO est
        // alors dans `BillingCountryCode`, absent des autres organisations.
        BillingCountry: put(input.country, 80),
      }
      if (siretField && input.siret) json[siretField] = input.siret
      return createRecord(session, 'Account', json, 'Création du compte')
    },
  },

  contacts: {
    async find(session, companyId, email) {
      const wanted = email.trim().toLowerCase()
      if (!SF_ID.test(companyId) || !searchable(wanted)) return undefined
      return firstId(
        session,
        `SELECT Id FROM Contact WHERE AccountId = ${soqlQuote(companyId)} AND Email = ${soqlQuote(wanted)} ORDER BY CreatedDate LIMIT 1`,
        'Recherche du contact',
      )
    },

    async create(session, companyId, input) {
      if (!SF_ID.test(companyId)) throw new CrmApiError('Création du contact : identifiant de compte Salesforce illisible.')
      const fallback = splitFullName(input.email?.split('@')[0] ?? '')
      const lastName = input.lastName.trim() || input.firstName.trim() || fallback.lastName || 'Contact'
      return createRecord(
        session,
        'Contact',
        {
          AccountId: companyId,
          FirstName: input.lastName.trim() ? put(input.firstName, 40) : undefined,
          LastName: cut(lastName, 80),
          Email: put(input.email?.toLowerCase(), 80),
          Phone: put(input.phone, 40),
        },
        'Création du contact',
      )
    },
  },

  products: {
    async find(session, ref) {
      const code = ref.trim()
      if (!searchable(code)) return undefined
      const pricebookId = await standardPricebookId(session)
      // La comparaison SOQL d'un texte ignore la casse.
      const { records } = await soql(
        session,
        `SELECT Id, (SELECT UnitPrice FROM PricebookEntries WHERE Pricebook2Id = ${soqlQuote(pricebookId)} AND IsActive = true ORDER BY CreatedDate LIMIT 1) FROM Product2 WHERE ProductCode = ${soqlQuote(code)} ORDER BY CreatedDate LIMIT 1`,
        `Recherche du produit « ${shortExternalText(code, 80)} »`,
      )
      const product = records[0]
      const id = product ? idText(product.Id) : undefined
      if (!product || !id) return undefined
      const entry = childRecords(product.PricebookEntries)?.[0]
      return { id, priceCents: entry ? (decimalToCents(entry.UnitPrice) ?? null) : null, vatRateBp: null }
    },
  },

  quotes: {
    async find(session, reference) {
      const ref = reference.trim()
      if (!searchable(ref)) return undefined
      const referenceField = configuredField(session, 'siteReferenceField', 'Champ « référence du site » des opportunités')
      if (referenceField) {
        const id = await firstId(
          session,
          `SELECT Id FROM Opportunity WHERE ${referenceField} = ${soqlQuote(ref)} ORDER BY CreatedDate LIMIT 1`,
          'Recherche de l’opportunité',
        )
        return id ? { id, ref: null } : undefined
      }
      const { records } = await soql(
        session,
        `SELECT Id, Name FROM Opportunity WHERE Name LIKE ${soqlLikeContains(ref)} ORDER BY CreatedDate LIMIT 20`,
        'Recherche de l’opportunité',
      )
      const found = records.find((record) => namesReference(text(record.Name, 255) ?? '', ref))
      const id = found ? idText(found.Id) : undefined
      return id ? { id, ref: null } : undefined
    },

    async create(session, input) {
      if (!SF_ID.test(input.companyId)) throw new CrmApiError('Création de l’opportunité : identifiant de compte Salesforce illisible.')
      if (input.contactId && !SF_ID.test(input.contactId)) {
        throw new CrmApiError('Création de l’opportunité : identifiant de contact Salesforce illisible.')
      }
      if (input.lines.length > MAX_LINES) throw new CrmApiError(`Création de l’opportunité : ${MAX_LINES} lignes au plus.`)
      const referenceField = configuredField(session, 'siteReferenceField', 'Champ « référence du site » des opportunités')
      const stage = await stageName(session, 'open')
      const priced = input.lines.length > 0 ? await lineEntries(session, input.lines) : null

      const opportunity: SfRecord = {
        Name: opportunityName(input.reference, input.title),
        AccountId: input.companyId,
        StageName: stage,
        // Date de clôture prévue : la fin de validité du devis.
        CloseDate: input.validUntil ?? input.issuedOn,
        Description: opportunityDescription(input),
      }
      if (referenceField) opportunity[referenceField] = input.reference
      if (priced) opportunity.Pricebook2Id = priced.pricebookId

      const compositeRequest: SfRecord[] = [{ method: 'POST', url: `${DATA}/sobjects/Opportunity`, referenceId: 'devis', body: opportunity }]
      if (input.contactId) {
        compositeRequest.push({
          method: 'POST',
          url: `${DATA}/sobjects/OpportunityContactRole`,
          referenceId: 'interlocuteur',
          body: { OpportunityId: '@{devis.id}', ContactId: input.contactId, IsPrimary: true },
        })
      }
      if (priced) {
        const records = input.lines.map((line, index) => ({
          attributes: { type: 'OpportunityLineItem' },
          // À vérifier sur un compte de test : la référence `@{devis.id}` dans
          // les enregistrements d'une sous-requête `composite/sobjects`.
          OpportunityId: '@{devis.id}',
          PricebookEntryId: priced.entries[index],
          Quantity: line.quantity,
          // Prix unitaire HT : `UnitPrice`, jamais `TotalPrice` avec (refusé).
          // Négatif pour une remise en montant — à vérifier sur un compte de test.
          UnitPrice: centsToNumber(line.unitPriceCents),
          ...(line.discountBp ? { Discount: basisPointsToPercent(line.discountBp) } : {}),
          Description: lineDescription(line),
        }))
        for (let start = 0; start < records.length; start += LINES_PER_COLLECTION) {
          compositeRequest.push({
            method: 'POST',
            url: `${DATA}/composite/sobjects`,
            referenceId: `lignes${start / LINES_PER_COLLECTION + 1}`,
            body: { allOrNone: true, records: records.slice(start, start + LINES_PER_COLLECTION) },
          })
        }
      }
      // Tout ou rien, dans l'ordre : jamais une opportunité sans ses lignes.
      const json = { allOrNone: true, collateSubrequests: false, compositeRequest }
      const body = await sf(session, { method: 'POST', path: `${DATA}/composite`, what: 'Création de l’opportunité', json })
      const responses = body && typeof body === 'object' ? (body as { compositeResponse?: unknown }).compositeResponse : undefined
      if (!Array.isArray(responses)) throw new CrmApiError('Création de l’opportunité : réponse illisible de Salesforce.', null, json)
      const list = responses.filter((response): response is SfRecord => Boolean(response) && typeof response === 'object')
      const failures = compositeFailures(list)
      if (failures.length > 0) {
        throw new CrmApiError(
          `Création de l’opportunité : Salesforce refuse — ${shortExternalText(failures.join(' ; '), 300)}.`,
          400,
          json,
          `POST ${DATA}/composite`,
        )
      }
      const created = list.find((response) => response.referenceId === 'devis')?.body
      const id = created && typeof created === 'object' ? idText((created as { id?: unknown }).id) : undefined
      if (!id) throw new CrmApiError('Création de l’opportunité : Salesforce n’a pas rendu l’identifiant créé.', null, json)
      return { id, ref: null }
    },

    async outcome(session, id): Promise<CrmQuoteOutcome> {
      if (!SF_ID.test(id)) return 'missing'
      const body = await sf(session, {
        method: 'GET',
        path: `${DATA}/sobjects/Opportunity/${id}?fields=IsClosed,IsWon`,
        what: 'Lecture de l’opportunité',
        notFoundIsEmpty: true,
      })
      if (!body || typeof body !== 'object') return 'missing'
      const { IsClosed, IsWon } = body as { IsClosed?: unknown; IsWon?: unknown }
      if (IsClosed !== true) return 'open'
      return IsWon === true ? 'accepted' : 'refused'
    },

    async close(session, id, accepted, note) {
      if (!SF_ID.test(id)) throw new CrmApiError('Clôture de l’opportunité : identifiant Salesforce illisible.')
      const path = `${DATA}/sobjects/Opportunity/${id}`
      const current = await sf(session, { method: 'GET', path: `${path}?fields=IsClosed,Description`, what: 'Lecture de l’opportunité', notFoundIsEmpty: true })
      if (!current || typeof current !== 'object') {
        throw new CrmApiError('Opportunité introuvable dans Salesforce.', 404, undefined, `GET ${path}`)
      }
      const { IsClosed, Description } = current as { IsClosed?: unknown; Description?: unknown }
      // Déjà gagnée ou perdue dans Salesforce : l'équipe a tranché, on n'y touche pas.
      if (IsClosed === true) return
      const stage = await stageName(session, accepted ? 'won' : 'lost')
      const before = typeof Description === 'string' ? Description.trim() : ''
      await sf(session, {
        method: 'PATCH',
        path,
        what: 'Clôture de l’opportunité',
        json: { StageName: stage, Description: cut([before, note.trim()].filter(Boolean).join('\n\n'), 32_000) },
      })
    },
  },

  pull: {
    async third_parties(session, query) {
      const siretField = configuredField(session, 'siretField', 'Champ SIRET des comptes')
      const page = await pullPage(
        session,
        query,
        (where) =>
          `SELECT Id, Name, AccountNumber, Type, Phone, BillingStreet, BillingPostalCode, BillingCity, BillingCountry, IsDeleted${siretField ? `, ${siretField}` : ''}, (SELECT Id, FirstName, LastName, Title, Email, Phone FROM Contacts WHERE IsDeleted = false ORDER BY CreatedDate LIMIT 200) FROM Account${where} ORDER BY SystemModstamp, Id`,
        'Lecture des comptes',
      )
      const items: CrmSiteBody[] = []
      for (const record of page.records) {
        const body = accountToSiteBody(record, siretField)
        if (body) items.push(body)
      }
      return { items, next: page.next }
    },

    async contracts(session, query) {
      const amount = configuredField(session, 'contractAmountField', 'Champ du loyer mensuel HT des contrats')
      if (!amount) {
        return {
          items: [],
          next: null,
          skipped: ['Contrats Salesforce non lus : désigner le champ du loyer mensuel HT dans Réglages > Connexion au CRM.'],
        }
      }
      const fields: ContractFields = {
        amount,
        type: configuredField(session, 'contractTypeField', 'Champ du type de contrat'),
        resource: configuredField(session, 'contractResourceField', 'Champ de la ressource du contrat'),
      }
      const extra = [...new Set([fields.amount, fields.type, fields.resource].filter((field): field is string => Boolean(field)))]
      const page = await pullPage(
        session,
        query,
        (where) =>
          `SELECT Id, ContractNumber, AccountId, StatusCode, StartDate, EndDate, ContractTerm, IsDeleted, ${extra.join(', ')} FROM Contract${where} ORDER BY SystemModstamp, Id`,
        'Lecture des contrats',
      )
      const items: CrmSiteBody[] = []
      const skipped: string[] = []
      for (const record of page.records) {
        const body = contractToSiteBody(record, fields)
        if (typeof body === 'string') skipped.push(body)
        else items.push(body)
      }
      return { items, next: page.next, ...(skipped.length ? { skipped } : {}) }
    },

    products: pullProducts,
  },
}
