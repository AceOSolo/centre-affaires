import type { CrmRequest } from '../adresse.ts'
import { shortExternalText, type CrmTestOutcome } from '../connecteurs.ts'

/**
 * Le contrat commun des CRM « en ligne » (ADR 102) : Axonaut, HubSpot, Odoo,
 * Pipedrive, Salesforce, Sellsy, Zoho CRM.
 *
 * Dolibarr vient chercher et pousser lui-même ses données sur l'API du site
 * (ADR 043, 066) : un développeur Dolibarr a écrit son connecteur. Ces CRM-là,
 * personne n'écrit rien de leur côté : **c'est le site qui les appelle**, avec
 * la clé que la direction a réglée à l'écran. Pour envoyer (devis, factures
 * brouillon des consommations) comme pour recevoir (tiers, contrats, produits,
 * factures émises), par une tâche planifiée (`/api/maintenance/crm`).
 *
 * Un connecteur ne fait que traduire : chercher, créer, lister, dans la langue
 * de son CRM, à partir des formes neutres ci-dessous. Ce qui est commun —
 * quels devis partent, quand, ce qu'on fait d'un tiers reçu, le journal — vit
 * dans le moteur (`synchro.ts`) et dans les modules métier, déjà écrits pour
 * Dolibarr (`receiveThirdParty`, `receiveCrmContract`, `receiveCrmInvoice`…).
 *
 * Module pur : un connecteur n'appelle le réseau que par `session.request`
 * (`guardedRequest` en production, un double dans les tests), et ne touche
 * jamais la base.
 */

/** Les CRM en ligne. Leur ordre est celui de la vitrine, après Dolibarr. */
export const crmApiIds = ['axonaut', 'hubspot', 'odoo', 'pipedrive', 'salesforce', 'sellsy', 'zoho'] as const
export type CrmApiId = (typeof crmApiIds)[number]

export function isCrmApiId(value: string): value is CrmApiId {
  return (crmApiIds as readonly string[]).includes(value)
}

/* ------------------------------------------------------------------------ */
/* Identifiants                                                             */
/* ------------------------------------------------------------------------ */

/**
 * Un champ d'identifiant à saisir à l'écran. Tous les champs d'un CRM sont
 * enregistrés ensemble, chiffrés (`sealSecret`), jamais réaffichés s'ils sont
 * `secret`.
 */
export type CrmCredentialField = {
  /** Nom technique, en camelCase : `apiKey`, `baseUrl`, `clientId`… */
  name: string
  label: string
  /** Où trouver la valeur dans le CRM, en une ou deux phrases. */
  help: string
  /** Masqué à la saisie, jamais réaffiché. */
  secret: boolean
  /**
   * `url` : adresse de l'instance (Odoo, Salesforce), vérifiée comme celle de
   * Dolibarr (https, adresse publique, sans barre finale). `select` : une
   * valeur parmi `options`.
   */
  kind?: 'text' | 'url' | 'select'
  options?: readonly { value: string; label: string }[]
  /** Valeur prise quand le champ est laissé vide. */
  defaultValue?: string
  example?: string
  optional?: boolean
}

export type CrmCredentials = Readonly<Record<string, string>>

/** Ce qu'un connecteur reçoit à chaque appel. */
export type CrmApiSession = {
  credentials: CrmCredentials
  request: CrmRequest
}

/**
 * Échec d'un appel au CRM, avec la phrase que le journal et l'écran
 * affichent (en français, lisible par la direction). `sent` : le corps
 * envoyé, gardé au journal pour rejouer l'appel à la main (jamais une clé).
 */
export class CrmApiError extends Error {
  readonly status: number | null
  readonly sent: unknown
  /** L'appel refusé, sans l'hôte : « POST /crm/v3/objects/companies ». */
  readonly endpoint: string | null
  constructor(message: string, status: number | null = null, sent?: unknown, endpoint: string | null = null) {
    super(message)
    this.status = status
    this.sent = sent
    this.endpoint = endpoint
  }
}

/* ------------------------------------------------------------------------ */
/* Ce que le site envoie                                                    */
/* ------------------------------------------------------------------------ */

/** Une entreprise (tiers) à chercher ou créer dans le CRM. */
export type CrmCompanyInput = {
  name: string
  /** 14 chiffres, ou nul. */
  siret: string | null
  /** 9 chiffres, ou nul (tiré du SIRET s'il y en a un). */
  siren: string | null
  vatNumber: string | null
  email: string | null
  phone: string | null
  addressLine1: string | null
  addressLine2: string | null
  postalCode: string | null
  city: string | null
  /** Code pays ISO 3166-1 alpha-2 : `FR`. */
  country: string
  /** Client (une facture part vers lui), sinon prospect (demandeur d'un devis). */
  customer: boolean
}

export type CrmCompanySearch = {
  siret: string | null
  siren: string | null
  email: string | null
  name: string
}

export type CrmContactInput = {
  firstName: string
  lastName: string
  email: string | null
  phone: string | null
}

/** Ce que le CRM sait d'un produit retrouvé par sa référence. */
export type CrmFoundProduct = {
  id: string
  /** Prix de vente HT, en centimes ; nul si le CRM n'en donne pas. */
  priceCents: number | null
  /** TVA en points de base (2000 = 20 %) ; nul si le CRM n'en donne pas. */
  vatRateBp: number | null
}

/** Une ligne de devis ou de facture. Montants en centimes, HT. */
export type CrmLineInput = {
  label: string
  description: string | null
  /** Entier ou décimal (heures, jours). */
  quantity: number
  /** Prix unitaire HT en centimes. Négatif pour une remise en montant. */
  unitPriceCents: number
  /** 2000 = 20 %. */
  vatRateBp: number
  /** Remise en points de base (1000 = 10 %), ou nul. */
  discountBp: number | null
  /** Produit du CRM (`products.find`), ou nul pour une ligne libre. */
  productId: string | null
}

/** Un devis ou une facture brouillon à créer. */
export type CrmDocumentInput = {
  /**
   * Référence du site (`DV-2026-0001`, ou celle d'une facture des
   * consommations). Le connecteur la range dans un champ du document qu'il
   * sait rechercher (`find`) : c'est ce qui rend un envoi interrompu
   * rejouable sans doublon.
   */
  reference: string
  companyId: string
  contactId: string | null
  /** Titre court : « Devis DV-2026-0001 — Salle Mont-Blanc ». */
  title: string
  /** Jour du centre, `AAAA-MM-JJ`. */
  issuedOn: string
  /** Fin de validité d'un devis ; nul pour une facture. */
  validUntil: string | null
  /** `EUR`. */
  currency: string
  /** Texte destiné au client. */
  publicNote: string | null
  /** Texte destiné à l'équipe (à relire, lignes sans prix…). */
  privateNote: string | null
  lines: readonly CrmLineInput[]
}

/** Un document du CRM : son identifiant technique et sa référence lisible (numéro), si elle existe déjà. */
export type CrmDocumentRef = { id: string; ref: string | null }

/**
 * Issue d'un devis dans le CRM : accepté (signé, gagné), refusé (perdu), en
 * attente, ou introuvable (supprimé).
 */
export type CrmQuoteOutcome = 'accepted' | 'refused' | 'open' | 'missing'

/* ------------------------------------------------------------------------ */
/* Ce que le site reçoit                                                    */
/* ------------------------------------------------------------------------ */

/**
 * Un produit ou service du CRM. Le site le lit comme un produit Dolibarr
 * (ADR 049) : la référence fait tout. `tarif.<type>[.<code>].<unité>` est un
 * prix de la grille, toute autre référence le code d'un service.
 */
export type CrmProductRecord = {
  crmId: string
  /** Référence (SKU, code article) : sans elle le produit est ignoré. */
  ref: string
  label: string
  description: string | null
  /** Prix de vente HT en centimes ; nul si absent. */
  priceCents: number | null
  /** TVA en points de base ; nul si absente. */
  vatRateBp: number | null
  /** Service (vrai) ou bien physique (faux : ignoré, comme dans Dolibarr). */
  isService: boolean
  /** Abonnement mensuel (forfait) plutôt qu'acte à l'unité. */
  monthly: boolean
  /** En vente. */
  active: boolean
  /** Supprimé ou archivé dans le CRM. */
  removed: boolean
}

/**
 * Une page de lecture. `next` : de quoi lire la page suivante (curseur,
 * décalage, numéro de page — au choix du connecteur, opaque pour le moteur),
 * `null` quand tout est lu. `skipped` : une phrase par fiche écartée parce
 * qu'illisible, pour le journal.
 */
export type CrmPullPage<T> = { items: T[]; next: string | null; skipped?: string[] }

/**
 * `since` : ne rendre que ce qui a changé depuis cet instant (le moteur prend
 * une marge), `null` pour tout lire. `page` : le `next` de la page
 * précédente, `null` pour la première.
 */
export type CrmPullQuery = { since: Date | null; page: string | null }

export type CrmPullFlow = 'third_parties' | 'contracts' | 'products' | 'invoices'

/**
 * Le corps qu'un connecteur Dolibarr enverrait à l'API du site, au format
 * documenté dans `docs/integrations/dolibarr.md` (§ `POST /api/dolibarr/tiers`,
 * `…/contrats`, `…/factures`) : `dolibarrId` y porte l'identifiant **dans ce
 * CRM-ci**. Le moteur le relit avec les mêmes contrôles (`readThirdParty`,
 * `readCrmContract`, `readCrmInvoice`) : une fiche illisible est écartée et
 * dite au journal, jamais enregistrée à moitié.
 */
export type CrmSiteBody = Record<string, unknown>

export type CrmPullers = {
  /** Entreprises : le corps de `POST /api/dolibarr/tiers`. */
  third_parties?(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>>
  /** Contrats : le corps de `POST /api/dolibarr/contrats` ; `tiersDolibarrId` désigne une entreprise de ce CRM. */
  contracts?(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>>
  products?(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmProductRecord>>
  /** Factures émises : le corps de `POST /api/dolibarr/factures`. Un brouillon ne se rend pas (ou se rend supprimé). */
  invoices?(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>>
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

export type CrmApiConnector = {
  id: CrmApiId
  label: string
  credentialFields: readonly CrmCredentialField[]
  /** Page officielle où l'on crée sa clé (vitrine, écran). */
  keyPageUrl: string
  /** Comment créer la clé dans le CRM et quels droits lui donner, une étape par ligne. */
  setupSteps: readonly string[]
  /** Ce que ce CRM ne permet pas, dit à la direction (« Pipedrive n'a pas de factures »). */
  limits: readonly string[]

  /** Éprouve les identifiants par un appel qui ne lit ni n'écrit de donnée métier. */
  test(session: CrmApiSession): Promise<CrmTestOutcome>

  companies: {
    /** L'entreprise qui porte ce SIRET, ce SIREN, cette adresse ou ce nom exact (dans cet ordre). */
    find(session: CrmApiSession, by: CrmCompanySearch): Promise<string | undefined>
    create(session: CrmApiSession, input: CrmCompanyInput): Promise<string>
  }
  contacts: {
    /** Le contact de cette entreprise qui porte cette adresse. */
    find(session: CrmApiSession, companyId: string, email: string): Promise<string | undefined>
    /** Crée le contact, rattaché à l'entreprise. */
    create(session: CrmApiSession, companyId: string, input: CrmContactInput): Promise<string>
  }
  products: {
    /** Le produit de cette référence exacte (SKU, code), insensible à la casse. */
    find(session: CrmApiSession, ref: string): Promise<CrmFoundProduct | undefined>
  }
  /** Absent : ce CRM n'a pas de devis, le flux « Devis » ne s'y ouvre pas. */
  quotes?: {
    /** Le devis créé pour cette référence du site, s'il existe. */
    find(session: CrmApiSession, reference: string): Promise<CrmDocumentRef | undefined>
    create(session: CrmApiSession, input: CrmDocumentInput): Promise<CrmDocumentRef>
    outcome(session: CrmApiSession, id: string): Promise<CrmQuoteOutcome>
    /**
     * Reporte dans le CRM l'issue décidée dans l'espace client (accepté ou
     * refusé), avec qui et quand. Absent : le CRM ne permet pas de le dire par
     * son API, l'issue reste à reporter à la main.
     */
    close?(session: CrmApiSession, id: string, accepted: boolean, note: string): Promise<void>
  }
  /** Absent : ce CRM n'a pas de factures, les factures brouillon ne s'y créent pas. */
  invoices?: {
    find(session: CrmApiSession, reference: string): Promise<CrmDocumentRef | undefined>
    /** Crée la facture **brouillon** : jamais validée, jamais envoyée par le site (ADR 101). */
    createDraft(session: CrmApiSession, input: CrmDocumentInput): Promise<CrmDocumentRef>
  }
  pull: CrmPullers
}

/* ------------------------------------------------------------------------ */
/* Outils partagés par les connecteurs                                      */
/* ------------------------------------------------------------------------ */

export type CrmCall = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  url: string
  headers?: Record<string, string>
  json?: unknown
  form?: Record<string, string>
}

export type CrmCallResult = { status: number; body: unknown }

/** Appelle le CRM et lit la réponse en JSON (le texte brut si elle n'en est pas). Ne lève que sur échec réseau. */
export async function callCrm(session: CrmApiSession, call: CrmCall): Promise<CrmCallResult> {
  const response = await session.request({
    url: call.url,
    method: call.method,
    headers: { accept: 'application/json', ...call.headers },
    json: call.json,
    form: call.form,
  })
  const raw = await response.text().catch(() => '')
  let body: unknown = raw
  try {
    body = raw ? JSON.parse(raw) : null
  } catch {
    // Corps non JSON (page d'erreur d'un frontal) : gardé tel quel.
  }
  return { status: response.status, body }
}

/**
 * Appel qui doit réussir : rend le corps d'une réponse 2xx, sinon lève une
 * `CrmApiError` lisible (`what` : « Création de l'entreprise »). Avec
 * `notFoundIsEmpty`, un 404 rend `null`.
 */
export async function expectCrm(
  session: CrmApiSession,
  call: CrmCall,
  what: string,
  crmLabel: string,
  options: { notFoundIsEmpty?: boolean } = {},
): Promise<unknown> {
  const { status, body } = await callCrm(session, call)
  if (status >= 200 && status < 300) return body
  if (status === 404 && options.notFoundIsEmpty) return null
  throw new CrmApiError(crmFailureMessage(what, crmLabel, status, body), status, call.json ?? undefined, `${call.method} ${pathOf(call.url)}`)
}

/** Le chemin d'une adresse, sans hôte ni paramètres : ce que le journal garde. */
export function pathOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url.split('?')[0] ?? url
  }
}

/** Phrase d'échec : l'étape, le CRM, le code, et le message qu'il donne s'il en donne un. */
export function crmFailureMessage(what: string, crmLabel: string, status: number, body: unknown): string {
  if (status === 401) return `${what} : ${crmLabel} refuse les identifiants (401). Vérifier la clé dans Réglages > Connexion au CRM.`
  if (status === 403) return `${what} : ${crmLabel} refuse l’accès (403). La clé doit avoir le droit de lire et d’écrire cet objet.`
  if (status === 429) return `${what} : ${crmLabel} demande de ralentir (429). Le prochain passage reprendra.`
  const detail = externalMessage(body)
  return `${what} : réponse ${status} de ${crmLabel}${detail ? ` — ${detail}` : ''}.`
}

/** Le message d'erreur que donne un CRM, cherché aux endroits habituels, coupé. */
export function externalMessage(body: unknown): string {
  if (typeof body === 'string') return shortExternalText(body, 300)
  if (!body || typeof body !== 'object') return ''
  const texts: string[] = []
  const collect = (value: unknown, depth: number): void => {
    if (texts.length >= 4) return
    if (typeof value === 'string' && value.trim()) texts.push(value.trim())
    else if (Array.isArray(value) && depth < 3) value.forEach((item) => collect(item, depth + 1))
    else if (value && typeof value === 'object' && depth < 3) {
      const record = value as Record<string, unknown>
      for (const key of ['message', 'error_description', 'error', 'errors', 'detail', 'details', 'description', 'data']) {
        if (key in record) collect(record[key], depth + 1)
      }
    }
  }
  collect(body, 0)
  return shortExternalText([...new Set(texts)].join(' ; '), 300)
}

/**
 * Jetons d'accès OAuth gardés en mémoire du processus, par CRM et par
 * identifiants, jusqu'à une minute avant leur fin. Jamais en base.
 */
const tokenCache = new Map<string, { token: string; expiresAt: number; extra?: Record<string, string> }>()

export async function cachedAccessToken(
  key: string,
  fetchToken: () => Promise<{ token: string; expiresInSeconds: number; extra?: Record<string, string> }>,
  now: () => number = Date.now,
): Promise<{ token: string; extra?: Record<string, string> }> {
  const hit = tokenCache.get(key)
  if (hit && hit.expiresAt > now()) return { token: hit.token, extra: hit.extra }
  const fresh = await fetchToken()
  const lifetime = Math.max(0, fresh.expiresInSeconds - 60) * 1000
  tokenCache.set(key, { token: fresh.token, expiresAt: now() + lifetime, extra: fresh.extra })
  return { token: fresh.token, extra: fresh.extra }
}

/** Oublie le jeton (refusé par le CRM : il sera redemandé). */
export function forgetAccessToken(key: string): void {
  tokenCache.delete(key)
}

/** Clé de cache d'identifiants : le CRM et les valeurs, jamais affichée. */
export function credentialsCacheKey(id: CrmApiId, credentials: CrmCredentials): string {
  return `${id}:${JSON.stringify(Object.entries(credentials).sort(([a], [b]) => a.localeCompare(b)))}`
}

/** Un identifiant lu dans une réponse : chaîne ou nombre non vide. */
export function idText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'string' && value.trim()) return value.trim()
  return undefined
}

/** Texte lu dans une réponse, ou nul. */
export function textOrNull(value: unknown, max = 255): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim()
  return text ? text.slice(0, max) : null
}

/** 1250 → « 12.50 ». Entier en centimes vers décimal, sans flottant. */
export function centsToDecimal(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(Math.trunc(cents))
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** 1250 → 12.5. Pour les API qui veulent un nombre ; exact au centime. */
export function centsToNumber(cents: number): number {
  return Number(centsToDecimal(cents))
}

/**
 * « 12.5 », 12.5, « 12,50 » → 1250. Arrondi au centime le plus proche, la
 * moitié vers le haut, sans calcul flottant sur la chaîne. `undefined` si
 * illisible.
 */
export function decimalToCents(value: unknown): number | undefined {
  const text = typeof value === 'number' ? (Number.isFinite(value) ? value.toFixed(6) : '') : typeof value === 'string' ? value.trim().replace(',', '.') : ''
  const match = /^(-)?(\d{1,12})(?:\.(\d+))?$/.exec(text)
  if (!match) return undefined
  const [, minus, units, decimals = ''] = match
  const padded = `${decimals}000`
  let cents = Number(units) * 100 + Number(padded.slice(0, 2))
  if (Number(padded[2]) >= 5) cents += 1
  return minus && cents !== 0 ? -cents : cents
}

/** 2000 → 20 ; 550 → 5.5. Taux en pourcentage, pour les API. */
export function basisPointsToPercent(bp: number): number {
  return Number((bp / 100).toFixed(2))
}

/** 20, « 20 », « 5,5 », « 20.000 » → points de base (2000). `undefined` si illisible ou hors 0–100 %. */
export function percentToBasisPoints(value: unknown): number | undefined {
  const cents = decimalToCents(value)
  if (cents === undefined || cents < 0 || cents > 10_000) return undefined
  return cents
}

/** « Jeanne Martin » → { Jeanne, Martin } ; un seul mot devient le nom. */
export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const words = fullName.trim().split(/\s+/).filter(Boolean)
  if (words.length <= 1) return { firstName: '', lastName: words[0] ?? '' }
  return { firstName: words.slice(0, -1).join(' '), lastName: words.at(-1)! }
}

/** Valeur admise dans un filtre de recherche envoyé au CRM : rien qui ressemble à une injection. */
export const SAFE_SEARCH_VALUE = /^[\p{L}\p{N}.@+_\-' &]{1,120}$/u

/** Montant HT d'une ligne, en centimes, remise comprise (arrondi au centime). */
export function lineTotalCents(line: CrmLineInput): number {
  const gross = Math.round(line.unitPriceCents * line.quantity)
  return line.discountBp ? Math.round((gross * (10_000 - line.discountBp)) / 10_000) : gross
}
