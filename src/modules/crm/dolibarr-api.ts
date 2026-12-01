import { dolibarrPriceToCents, dolibarrVatToBasisPoints } from '../facturation/produits-dolibarr.ts'
import type { CrmRequest } from './adresse.ts'
import { shortExternalText } from './connecteurs.ts'

/**
 * Le client de l'API REST de Dolibarr que le site appelle pour y créer ses
 * devis (ADR 073). Module sans réseau ni base : l'appel passe par `request`,
 * qui est `guardedRequest` (`adresse.ts`) en production et un double dans les
 * tests.
 *
 * Il ne fait que les appels dont l'envoi d'un devis a besoin : retrouver ou
 * créer un tiers et son contact, retrouver un produit par sa référence,
 * créer la proposition commerciale et lui rattacher son contact ; et ceux des
 * factures brouillon des consommations (ADR 101) : retrouver ou créer la
 * facture par sa référence client.
 */

/** Échec d'un appel à Dolibarr, avec la phrase que le journal et l'écran affichent. */
export class DolibarrApiError extends Error {
  readonly status: number | null
  /** Le corps JSON que le site avait envoyé, pour le débogage à la main. */
  readonly sent: unknown
  /** L'appel refusé, sans l'adresse du CRM : « POST /contacts ». */
  readonly endpoint: string | null
  constructor(message: string, status: number | null = null, sent?: unknown, endpoint: string | null = null) {
    super(message)
    this.sent = sent
    this.endpoint = endpoint
    this.status = status
  }
}

export type DolibarrClient = {
  /** Identifiant du tiers qui porte ce SIRET, ce SIREN ou cette adresse (dans cet ordre), sinon `undefined`. */
  findThirdparty(by: { siret?: string | null; siren?: string | null; email?: string | null }): Promise<string | undefined>
  createThirdparty(body: Record<string, unknown>): Promise<string>
  /** Contact du tiers qui porte cette adresse. */
  findContact(thirdpartyId: string, email: string): Promise<string | undefined>
  createContact(body: Record<string, unknown>): Promise<string>
  /** Contact sans tiers qui porte cette adresse (le plus ancien), `undefined` s'il n'y en a pas. */
  findOrphanContact(email: string): Promise<string | undefined>
  /** Rattache un contact sans tiers à ce tiers (`PUT /contacts/{id}`). */
  attachContact(contactId: string, thirdpartyId: string): Promise<void>
  /** Identifiant du produit ou service de cette référence, `undefined` s'il n'existe pas. */
  findProductId(ref: string): Promise<string | undefined>
  /** Rowid du seul produit qui porte exactement ce libellé ; `undefined` s'il y en a aucun ou plusieurs. */
  findProductByLabel(label: string): Promise<string | undefined>
  /** Prix de vente HT et TVA d'un produit par son identifiant ; `undefined` sans produit ou sans prix. */
  productPrice(productId: string): Promise<{ priceCents: number; vatRateBp: number } | undefined>
  /** Proposition déjà créée pour cette référence client : rend un envoi interrompu rejouable. */
  findProposalByClientRef(clientRef: string): Promise<{ id: string; ref: string | null } | undefined>
  createProposal(body: Record<string, unknown>): Promise<string>
  /** Rattache le contact à la proposition, comme interlocuteur « CUSTOMER ». */
  linkProposalContact(proposalId: string, contactId: string): Promise<void>
  /** Valide la proposition : numéro définitif. Déjà validée (304) : sans effet. */
  validateProposal(proposalId: string): Promise<void>
  /** Référence que Dolibarr a donnée à la proposition (`(PROV12)` tant qu'elle est brouillon). */
  proposalRef(proposalId: string): Promise<string | null>
  /**
   * État de la proposition dans Dolibarr : 0 brouillon, 1 validée, 2 signée,
   * 3 non signée, 4 facturée. `null` : proposition introuvable (ADR 089).
   */
  proposalStatus(proposalId: string): Promise<number | null>
  /**
   * Clôt la proposition signée (2) ou non signée (3), avec une note privée
   * (`POST /proposals/{id}/close`). Une proposition brouillon est d'abord
   * validée : Dolibarr ne clôt qu'une proposition validée. Déjà close (304) :
   * sans effet.
   */
  closeProposal(proposalId: string, signed: boolean, note: string): Promise<void>
  /** Facture déjà créée pour cette référence client (ADR 101) : rend un envoi interrompu rejouable. */
  findInvoiceByClientRef(clientRef: string): Promise<{ id: string; ref: string | null } | undefined>
  /** Crée une facture, brouillon : le site ne la valide jamais (ADR 101). */
  createInvoice(body: Record<string, unknown>): Promise<string>
  /** Référence que Dolibarr a donnée à la facture (`(PROV12)` tant qu'elle est brouillon). */
  invoiceRef(invoiceId: string): Promise<string | null>
}

const API = '/api/index.php'

/**
 * Valeur admise dans un filtre `sqlfilters` : Dolibarr refuse les filtres
 * qui ressemblent à une injection, et la valeur vient d'un demandeur. Une
 * valeur qui sort de ce jeu de caractères n'est pas cherchée.
 */
const FILTER_VALUE = /^[\p{L}\p{N}.@+_\- ]{1,120}$/u

/**
 * Les en-têtes de tout appel à Dolibarr. `DOLIBARR_ENTITY` (`.env`) désigne
 * l'entité d'un Dolibarr multi-sociétés : lectures et créations s'y font. Sans
 * elle, l'entité de ce centre (`DEFAULT_DOLIBARR_ENTITY`). Une valeur illisible
 * est refusée plutôt qu'ignorée : le devis partirait dans la mauvaise société.
 */
export const DEFAULT_DOLIBARR_ENTITY = '3'

export function dolibarrHeaders(key: string, entity = process.env.DOLIBARR_ENTITY): Record<string, string> {
  const wanted = entity?.trim() || DEFAULT_DOLIBARR_ENTITY
  if (!/^[1-9]\d{0,8}$/.test(wanted)) {
    throw new DolibarrApiError(`DOLIBARR_ENTITY « ${wanted.slice(0, 20)} » : attendu un numéro d’entité, comme 2.`)
  }
  return { DOLAPIKEY: key, accept: 'application/json', DOLAPIENTITY: wanted }
}

export function dolibarrClient(options: { baseUrl: string; key: string; request: CrmRequest; entity?: string }): DolibarrClient {
  const { baseUrl, key, request } = options
  const headers = dolibarrHeaders(key, options.entity)

  async function call(method: 'GET' | 'POST' | 'PUT', path: string, json?: unknown): Promise<{ status: number; body: unknown }> {
    const response = await request({ url: `${baseUrl}${API}${path}`, method, headers, json })
    const raw = await response.text().catch(() => '')
    let body: unknown = raw
    try {
      body = raw ? JSON.parse(raw) : null
    } catch {
      // Corps non JSON (page d'erreur d'un frontal) : gardé tel quel.
    }
    return { status: response.status, body }
  }

  /** Réponse réussie, ou l'erreur que Dolibarr donne, lisible. `404` : rien trouvé, quand `emptyIs404`. */
  async function ok(method: 'GET' | 'POST' | 'PUT', path: string, what: string, json?: unknown, emptyIs404 = false) {
    const { status, body } = await call(method, path, json)
    if (status >= 200 && status < 300) return body
    if (status === 404 && emptyIs404) return null
    throw new DolibarrApiError(failureMessage(what, status, body), status, json, `${method} ${path}`)
  }

  const filtered = (conditions: string[]) => encodeURIComponent(conditions.map((condition) => `(${condition})`).join(' and '))

  async function firstId(path: string, what: string): Promise<string | undefined> {
    const body = await ok('GET', path, what, undefined, true)
    return Array.isArray(body) && body[0] ? idOf(body[0]) : undefined
  }

  return {
    async findThirdparty({ siret, siren, email }) {
      const searches: [string, string | null | undefined][] = [
        ['t.siret', siret],
        ['t.siren', siren],
        ['t.email', email?.toLowerCase()],
      ]
      for (const [column, value] of searches) {
        if (!value || !FILTER_VALUE.test(value)) continue
        const id = await firstId(
          `/thirdparties?sortfield=t.rowid&sortorder=ASC&limit=1&sqlfilters=${filtered([`${column}:=:'${value}'`])}`,
          'Recherche du tiers',
        )
        if (id) return id
      }
      return undefined
    },
    async createThirdparty(body) {
      return idFromCreation(await ok('POST', '/thirdparties', 'Création du tiers', body), 'du tiers')
    },
    async findContact(thirdpartyId, email) {
      if (!FILTER_VALUE.test(email)) return undefined
      return firstId(
        `/contacts?thirdparty_ids=${encodeURIComponent(thirdpartyId)}&limit=1&sqlfilters=${filtered([`t.email:=:'${email.toLowerCase()}'`])}`,
        'Recherche du contact',
      )
    },
    async createContact(body) {
      return idFromCreation(await ok('POST', '/contacts', 'Création du contact', body), 'du contact')
    },
    async findOrphanContact(email) {
      if (!FILTER_VALUE.test(email)) return undefined
      // Le filtre « sans tiers » est fait ici : tous les contacts de cette adresse, puis le premier sans `socid`.
      const body = await ok(
        'GET',
        `/contacts?sortfield=t.rowid&sortorder=ASC&limit=50&sqlfilters=${filtered([`t.email:=:'${email.toLowerCase()}'`])}`,
        'Recherche du contact sans tiers',
        undefined,
        true,
      )
      if (!Array.isArray(body)) return undefined
      const orphan = body.find((contact) => {
        const thirdparty = (contact as { socid?: unknown; fk_soc?: unknown } | null)?.socid ?? (contact as { fk_soc?: unknown } | null)?.fk_soc
        return thirdparty === null || thirdparty === undefined || thirdparty === '' || thirdparty === 0 || thirdparty === '0'
      })
      return orphan ? idOf(orphan) : undefined
    },
    async attachContact(contactId, thirdpartyId) {
      await ok('PUT', `/contacts/${encodeURIComponent(contactId)}`, 'Rattachement du contact au tiers', {
        socid: thirdpartyId,
        // Les déclencheurs de Dolibarr lisent `fk_soc` : voir `buildContactBody`.
        fk_soc: thirdpartyId,
      })
    },
    async findProductId(ref) {
      const body = await ok('GET', `/products/ref/${encodeURIComponent(ref)}`, `Recherche du produit « ${ref} »`, undefined, true)
      return body && typeof body === 'object' ? idOf(body) : undefined
    },
    async findProductByLabel(label) {
      const wanted = normalizeLabel(label)
      if (!wanted || wanted.length > 255) return undefined
      // Les caractères que le filtre de Dolibarr refuse deviennent des jokers ;
      // l'égalité exacte se vérifie ensuite ici.
      const pattern = label.trim().replace(/[^\p{L}\p{N} .\-\/+]/gu, '_')
      const body = await ok(
        'GET',
        `/products?limit=50&sqlfilters=${filtered([`t.label:like:'${pattern}'`])}`,
        `Recherche du produit « ${shortExternalText(label, 80)} »`,
        undefined,
        true,
      )
      if (!Array.isArray(body)) return undefined
      const matches = body.filter((product) => normalizeLabel((product as { label?: unknown } | null)?.label) === wanted)
      return matches.length === 1 ? idOf(matches[0]) : undefined
    },
    async productPrice(productId) {
      const body = await ok('GET', `/products/${encodeURIComponent(productId)}`, `Lecture du produit ${productId}`, undefined, true)
      if (!body || typeof body !== 'object') return undefined
      const { price, tva_tx } = body as { price?: unknown; tva_tx?: unknown }
      const priceCents = dolibarrPriceToCents(price)
      const vatRateBp = dolibarrVatToBasisPoints(tva_tx)
      return priceCents && vatRateBp !== undefined ? { priceCents, vatRateBp } : undefined
    },
    async findProposalByClientRef(clientRef) {
      if (!FILTER_VALUE.test(clientRef)) return undefined
      const body = await ok(
        'GET',
        `/proposals?limit=1&sqlfilters=${filtered([`t.ref_client:=:'${clientRef}'`])}`,
        'Recherche de la proposition',
        undefined,
        true,
      )
      const found = Array.isArray(body) ? body[0] : undefined
      const id = found ? idOf(found) : undefined
      if (!id) return undefined
      const ref = (found as { ref?: unknown }).ref
      return { id, ref: typeof ref === 'string' && ref ? shortExternalText(ref, 64) : null }
    },
    async createProposal(body) {
      return idFromCreation(await ok('POST', '/proposals', 'Création de la proposition', body), 'de la proposition')
    },
    async linkProposalContact(proposalId, contactId) {
      await ok(
        'POST',
        `/proposals/${encodeURIComponent(proposalId)}/contact/${encodeURIComponent(contactId)}/CUSTOMER`,
        'Rattachement du contact',
      )
    },
    async validateProposal(proposalId) {
      const path = `/proposals/${encodeURIComponent(proposalId)}/validate`
      const { status, body } = await call('POST', path, { notrigger: 0 })
      if (status === 304 || (status >= 200 && status < 300)) return
      throw new DolibarrApiError(failureMessage('Validation de la proposition', status, body), status, undefined, `POST ${path}`)
    },
    async proposalStatus(proposalId) {
      const body = await ok('GET', `/proposals/${encodeURIComponent(proposalId)}?contact_list=0`, 'Lecture de la proposition', undefined, true)
      if (!body || typeof body !== 'object') return null
      const { statut, status } = body as { statut?: unknown; status?: unknown }
      const value = Number(statut ?? status)
      return Number.isInteger(value) ? value : null
    },
    async closeProposal(proposalId, signed, note) {
      const current = await this.proposalStatus(proposalId)
      if (current === null) throw new DolibarrApiError('Proposition introuvable dans Dolibarr.', 404, undefined, `GET /proposals/${proposalId}`)
      if (current >= 2) return
      if (current === 0) await this.validateProposal(proposalId)
      const path = `/proposals/${encodeURIComponent(proposalId)}/close`
      const json = { status: signed ? 2 : 3, note_private: note, notrigger: 0 }
      const { status, body } = await call('POST', path, json)
      if (status === 304 || (status >= 200 && status < 300)) return
      throw new DolibarrApiError(failureMessage('Clôture de la proposition', status, body), status, json, `POST ${path}`)
    },
    async findInvoiceByClientRef(clientRef) {
      if (!FILTER_VALUE.test(clientRef)) return undefined
      const body = await ok(
        'GET',
        `/invoices?limit=1&sqlfilters=${filtered([`t.ref_client:=:'${clientRef}'`])}`,
        'Recherche de la facture',
        undefined,
        true,
      )
      const found = Array.isArray(body) ? body[0] : undefined
      const id = found ? idOf(found) : undefined
      if (!id) return undefined
      const ref = (found as { ref?: unknown }).ref
      return { id, ref: typeof ref === 'string' && ref ? shortExternalText(ref, 64) : null }
    },
    async createInvoice(body) {
      return idFromCreation(await ok('POST', '/invoices', 'Création de la facture', body), 'de la facture')
    },
    async invoiceRef(invoiceId) {
      const body = await ok('GET', `/invoices/${encodeURIComponent(invoiceId)}?contact_list=0`, 'Lecture de la facture')
      const ref = body && typeof body === 'object' ? (body as { ref?: unknown }).ref : undefined
      return typeof ref === 'string' && ref ? shortExternalText(ref, 64) : null
    },
    async proposalRef(proposalId) {
      const body = await ok('GET', `/proposals/${encodeURIComponent(proposalId)}?contact_list=0`, 'Lecture de la proposition')
      const ref = body && typeof body === 'object' ? (body as { ref?: unknown }).ref : undefined
      return typeof ref === 'string' && ref ? shortExternalText(ref, 64) : null
    },
  }
}

const normalizeLabel = (value: unknown): string =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr-FR') : ''

/** Un produit réglé à l'écran : des chiffres sont son rowid, sinon son libellé. */
export async function resolveProductId(client: DolibarrClient, product: string): Promise<string | undefined> {
  return /^[1-9]\d{0,9}$/.test(product.trim()) ? product.trim() : client.findProductByLabel(product)
}

/** Identifiant d'un objet lu : `id`, ou `rowid` pour les anciennes versions. */
function idOf(object: unknown): string | undefined {
  if (!object || typeof object !== 'object') return undefined
  const { id, rowid } = object as { id?: unknown; rowid?: unknown }
  const value = id ?? rowid
  return (typeof value === 'string' || typeof value === 'number') && String(value).trim() ? String(value).trim() : undefined
}

/** Un `POST` de Dolibarr rend l'identifiant créé, nu (`123`) ou entre guillemets. */
function idFromCreation(body: unknown, what: string): string {
  const id = typeof body === 'number' || typeof body === 'string' ? String(body).trim() : ''
  if (!/^[1-9]\d{0,17}$/.test(id)) {
    throw new DolibarrApiError(`Dolibarr n’a pas rendu l’identifiant ${what} créé.`)
  }
  return id
}

/** Phrase pour le journal : l'étape, le code, et le message de Dolibarr s'il en donne un. */
function failureMessage(what: string, status: number, body: unknown): string {
  if (status === 401 || status === 403) {
    return `${what} : Dolibarr refuse la clé (${status}). L’utilisateur de l’API doit être actif et avoir le droit d’écrire devis et tiers.`
  }
  const message =
    body && typeof body === 'object'
      ? ((body as { error?: { message?: unknown } }).error?.message ?? (body as { message?: unknown }).message)
      : typeof body === 'string'
        ? body
        : undefined
  // Dolibarr ne laisse dans `message` qu'un « Error creating … » : la vraie raison
  // (« Field … is mandatory ») est dans `error.details`, ou ailleurs selon la version.
  const reasons = extraReasons(body).join(' ; ')
  const text = [typeof message === 'string' ? message.trim() : '', reasons].filter(Boolean).join(' : ')
  const hint =
    status >= 500 && !reasons ? ' Dolibarr ne dit pas pourquoi : voir son documents/dolibarr.log.' : ''
  const detail = text ? ` — ${shortExternalText(text, 300)}` : ''
  return `${what} : réponse ${status} de Dolibarr${detail}.${hint}`
}

/** Les textes que Dolibarr joint à une erreur en plus de son message : `error.details` et `debug.details`. */
function extraReasons(body: unknown): string[] {
  if (!body || typeof body !== 'object') return []
  const { error, debug } = body as { error?: Record<string, unknown>; debug?: { details?: unknown } }
  const texts: string[] = []
  const collect = (value: unknown, depth = 0): void => {
    if (typeof value === 'string') {
      if (value.trim()) texts.push(value.trim())
    } else if (depth < 3 && value && typeof value === 'object') {
      for (const item of Object.values(value)) collect(item, depth + 1)
    }
  }
  // Dolibarr 16 met la raison dans `error["0"]`, `error["1"]`… (liste à plat), d'autres versions dans `error.details`.
  for (const [key, value] of Object.entries(error ?? {})) {
    if (key !== 'code' && key !== 'message') collect(value)
  }
  collect(debug?.details)
  return [...new Set(texts)]
}
