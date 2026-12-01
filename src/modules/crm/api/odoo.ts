import { shortExternalText } from '../connecteurs.ts'
import {
  basisPointsToPercent,
  cachedAccessToken,
  callCrm,
  centsToNumber,
  credentialsCacheKey,
  CrmApiError,
  crmFailureMessage,
  decimalToCents,
  externalMessage,
  forgetAccessToken,
  percentToBasisPoints,
  SAFE_SEARCH_VALUE,
  textOrNull,
  type CrmApiConnector,
  type CrmApiSession,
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
 * Odoo (ADR 102) : le site appelle l'instance du centre (Odoo Online
 * `https://xxx.odoo.com` ou hébergée) par JSON-RPC sur `/jsonrpc` — service
 * `common` (`version`, `authenticate`) puis service `object` (`execute_kw`).
 * Écrit pour Odoo 16, 17 et 18, Community comme Enterprise.
 *
 * Odoo 19 annonce une nouvelle API (`/json/2`) et déprécie XML-RPC et
 * JSON-RPC, « scheduled for removal in Odoo 22 (fall 2028) and Online 21.1
 * (winter 2027) » d'après sa documentation : ce connecteur n'en dépend pas
 * encore, il faudra l'y porter avant ces dates.
 *
 * Ce qu'il fait :
 * - devis : `sale.order` (référence du site dans `client_order_ref`), issue
 *   lue sur `state`, acceptation (`action_confirm`) ou refus (`action_cancel`)
 *   reportés depuis l'espace client ;
 * - factures brouillon des consommations : `account.move` `out_invoice`
 *   (référence du site dans `ref`), **jamais validées** (`action_post` n'est
 *   jamais appelé, ADR 101) ;
 * - lecture : entreprises (`res.partner` `is_company`) et leurs contacts,
 *   produits (`product.product`), factures et avoirs émis.
 *
 * Les erreurs JSON-RPC arrivent avec un statut HTTP 200 et un objet `error` :
 * elles sont traduites en `CrmApiError` lisible. La clé d'API voyage dans
 * chaque appel (c'est le protocole) mais n'entre jamais dans un message ni
 * dans le corps gardé au journal (`sent`).
 */

const LABEL = 'Odoo'
const PAGE_SIZE = 100
/** Durée de garde de l'uid en mémoire : il ne change pas, mais une clé révoquée doit finir par se voir. */
const UID_LIFETIME_SECONDS = 3600

/**
 * Odoo exige un produit sur toute ligne de devis (contrainte
 * `accountable_required_fields` de `sale.order.line`, 16 à 18). Les lignes
 * libres du site (remise en montant, prestation hors catalogue) prennent ce
 * service générique, créé au premier besoin et jamais relu comme produit.
 */
export const ODOO_FREE_LINE_REF = 'SITE-LIGNE-LIBRE'

type OdooCredentials = { baseUrl: string; database: string; login: string; apiKey: string }
type Row = Record<string, unknown>
type Domain = unknown[]

/** Échec renvoyé par Odoo lui-même : `name` est la classe Python (`odoo.exceptions.AccessError`). */
export class OdooRpcError extends CrmApiError {
  readonly odooName: string
  constructor(message: string, odooName: string, status: number | null, sent: unknown, endpoint: string) {
    super(message, status, sent, endpoint)
    this.odooName = odooName
  }
}

/* ------------------------------------------------------------------------ */
/* Appels JSON-RPC                                                          */
/* ------------------------------------------------------------------------ */

function credentialsOf(session: CrmApiSession): OdooCredentials {
  const { baseUrl, database, login, apiKey } = session.credentials
  const missing = [
    ['adresse', baseUrl],
    ['base', database],
    ['identifiant', login],
    ['clé d’API', apiKey],
  ]
    .filter(([, value]) => !value?.trim())
    .map(([label]) => label)
  if (missing.length) {
    throw new CrmApiError(`Identifiants Odoo incomplets (${missing.join(', ')}). Les saisir dans Réglages > Connexion au CRM.`)
  }
  let origin: string
  try {
    // L'origine seule : une adresse copiée depuis le navigateur (`…/odoo/action-…`, `…/web#…`) convient aussi.
    origin = new URL(baseUrl!.trim()).origin
  } catch {
    throw new CrmApiError('Adresse Odoo illisible : attendu https://votre-societe.odoo.com.')
  }
  return { baseUrl: origin, database: database!.trim(), login: login!.trim(), apiKey: apiKey!.trim() }
}

let rpcId = 0

/**
 * Un appel JSON-RPC. `sent` : ce que le journal garde (jamais les
 * identifiants) ; `model` : l'objet visé, pour dire quel droit manque.
 */
async function rpc(
  session: CrmApiSession,
  service: 'common' | 'object',
  method: string,
  args: unknown[],
  what: string,
  trace: { sent?: unknown; endpoint: string; model?: string },
): Promise<unknown> {
  const { baseUrl } = credentialsOf(session)
  rpcId += 1
  const { status, body } = await callCrm(session, {
    method: 'POST',
    url: `${baseUrl}/jsonrpc`,
    json: { jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: rpcId },
  })
  if (status < 200 || status >= 300) {
    const hint = status === 404 ? ' L’adresse doit être celle de l’instance Odoo (https://votre-societe.odoo.com).' : ''
    throw new CrmApiError(`${crmFailureMessage(what, LABEL, status, body)}${hint}`, status, trace.sent, trace.endpoint)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new CrmApiError(
      `${what} : réponse illisible d’Odoo. L’adresse doit être celle de l’instance Odoo (https://votre-societe.odoo.com).`,
      status,
      trace.sent,
      trace.endpoint,
    )
  }
  const reply = body as { result?: unknown; error?: unknown }
  if (reply.error !== undefined && reply.error !== null) throw odooError(what, reply.error, trace)
  if (!('result' in reply)) {
    throw new CrmApiError(`${what} : réponse illisible d’Odoo (ni résultat ni erreur).`, status, trace.sent, trace.endpoint)
  }
  return reply.result
}

/** L'erreur JSON-RPC d'Odoo, en une phrase pour la direction. */
export function odooError(what: string, error: unknown, trace: { sent?: unknown; endpoint: string; model?: string }): OdooRpcError {
  const data = (error && typeof error === 'object' ? (error as { data?: unknown }).data : undefined) as
    | { name?: unknown; message?: unknown }
    | undefined
  const name = typeof data?.name === 'string' ? data.name : ''
  const raw =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message
      : externalMessage(error) || 'erreur sans message'
  const detail = shortExternalText(raw, 300)
  const kind = name.split('.').at(-1) ?? ''
  const on = trace.model ? ` sur ${trace.model}` : ''

  if (kind === 'AccessDenied') {
    return new OdooRpcError(
      `${what} : Odoo refuse les identifiants. Vérifier l’identifiant, la clé d’API et le nom de la base dans Réglages > Connexion au CRM.`,
      name,
      401,
      trace.sent,
      trace.endpoint,
    )
  }
  if (kind === 'AccessError') {
    return new OdooRpcError(
      `${what} : droit manquant${on} dans Odoo. L’utilisateur de l’API doit avoir les droits Ventes et Facturation — ${detail}.`,
      name,
      403,
      trace.sent,
      trace.endpoint,
    )
  }
  if (/database/i.test(raw) && /does not exist|not found|n'existe pas/i.test(raw)) {
    return new OdooRpcError(
      `${what} : Odoo ne trouve pas cette base. Vérifier son nom dans Réglages > Connexion au CRM.`,
      name,
      null,
      trace.sent,
      trace.endpoint,
    )
  }
  if (kind === 'ValidationError' || kind === 'UserError') {
    return new OdooRpcError(`${what} : Odoo refuse — ${detail}.`, name, null, trace.sent, trace.endpoint)
  }
  if (kind === 'MissingError') {
    return new OdooRpcError(`${what} : la fiche n’existe plus dans Odoo — ${detail}.`, name, 404, trace.sent, trace.endpoint)
  }
  return new OdooRpcError(`${what} : erreur d’Odoo — ${detail}.`, name, null, trace.sent, trace.endpoint)
}

function cacheKey(session: CrmApiSession): string {
  return credentialsCacheKey('odoo', session.credentials)
}

/** L'uid de l'utilisateur de l'API, gardé en mémoire du processus. */
async function userId(session: CrmApiSession): Promise<number> {
  const { database, login, apiKey } = credentialsOf(session)
  const { token } = await cachedAccessToken(cacheKey(session), async () => {
    const uid = await rpc(session, 'common', 'authenticate', [database, login, apiKey, {}], 'Connexion à Odoo', {
      endpoint: 'POST /jsonrpc common.authenticate',
    })
    if (typeof uid !== 'number' || !Number.isInteger(uid) || uid <= 0) {
      throw new CrmApiError(
        'Connexion à Odoo : Odoo refuse les identifiants. Vérifier l’identifiant (adresse de connexion), la clé d’API et le nom de la base.',
        401,
        undefined,
        'POST /jsonrpc common.authenticate',
      )
    }
    return { token: String(uid), expiresInSeconds: UID_LIFETIME_SECONDS }
  })
  return Number(token)
}

/** `execute_kw` : une méthode d'un modèle, au nom de l'utilisateur de l'API. */
async function execute(
  session: CrmApiSession,
  model: string,
  method: string,
  args: unknown[],
  kwargs: Record<string, unknown>,
  what: string,
): Promise<unknown> {
  const { database, apiKey } = credentialsOf(session)
  const uid = await userId(session)
  try {
    return await rpc(session, 'object', 'execute_kw', [database, uid, apiKey, model, method, args, kwargs], what, {
      sent: { model, method, args, kwargs },
      endpoint: `POST /jsonrpc ${model}.${method}`,
      model,
    })
  } catch (error) {
    // Clé révoquée depuis : l'uid sera redemandé au prochain appel.
    if (error instanceof CrmApiError && error.status === 401) forgetAccessToken(cacheKey(session))
    throw error
  }
}

async function searchRead(
  session: CrmApiSession,
  model: string,
  domain: Domain,
  fields: string[],
  what: string,
  options: { limit?: number; offset?: number; order?: string; withArchived?: boolean } = {},
): Promise<Row[]> {
  const kwargs: Record<string, unknown> = { fields, order: options.order ?? 'id asc' }
  if (options.limit !== undefined) kwargs.limit = options.limit
  if (options.offset) kwargs.offset = options.offset
  if (options.withArchived) kwargs.context = { active_test: false }
  return rows(await execute(session, model, 'search_read', [domain], kwargs, what))
}

async function createRecord(session: CrmApiSession, model: string, values: Row, what: string): Promise<number> {
  const id = await execute(session, model, 'create', [values], {}, what)
  // Une création d'un seul enregistrement rend son id ; une liste d'un id selon la version.
  const value = Array.isArray(id) ? id[0] : id
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new CrmApiError(`${what} : Odoo n’a pas rendu l’identifiant créé.`)
  }
  return value
}

/** Note interne dans le fil de discussion (chatter) d'un document : jamais envoyée au client. */
async function postInternalNote(session: CrmApiSession, model: string, id: number, text: string, what: string): Promise<void> {
  // Odoo 17 et 18 échappent un corps texte, Odoo 16 le lit comme du HTML :
  // un texte sans chevrons s'affiche pareil partout.
  const body = text.replace(/</g, '‹').replace(/>/g, '›')
  await execute(session, model, 'message_post', [[id]], { body, message_type: 'comment', subtype_xmlid: 'mail.mt_note' }, what)
}

/* ------------------------------------------------------------------------ */
/* Ce qu'Odoo sait de lui-même (gardé en mémoire)                           */
/* ------------------------------------------------------------------------ */

const fieldCache = new Map<string, Set<string>>()
const taxCache = new Map<string, number | null>()
const countryCache = new Map<string, number | null>()
const freeLineCache = new Map<string, number>()

/** Les champs d'un modèle sur cette instance : selon la version et les modules, `siret` ou `recurring_invoice` existent ou non. */
async function modelFields(session: CrmApiSession, model: string): Promise<Set<string>> {
  const key = `${cacheKey(session)}:${model}`
  const hit = fieldCache.get(key)
  if (hit) return hit
  const body = await execute(session, model, 'fields_get', [], { attributes: ['type'] }, `Lecture des champs de ${model}`)
  const fields = new Set(body && typeof body === 'object' ? Object.keys(body) : [])
  fieldCache.set(key, fields)
  return fields
}

/**
 * Où ranger le SIRET : `siret` (module de localisation française `l10n_fr`,
 * 16 à 18) et `company_registry` (« Company ID », de base depuis 16).
 */
async function registryFields(session: CrmApiSession): Promise<string[]> {
  const fields = await modelFields(session, 'res.partner')
  return ['siret', 'company_registry'].filter((field) => fields.has(field))
}

/**
 * La taxe de vente en pourcentage, prix HT, à ce taux. `null` : aucune, la
 * ligne part sans taxe et la note interne le dit.
 * À vérifier sur un compte de test : une société multi-sociétés rend les
 * taxes de la société courante de l'utilisateur de l'API.
 */
async function saleTax(session: CrmApiSession, vatRateBp: number): Promise<number | null> {
  const key = `${cacheKey(session)}:${vatRateBp}`
  if (taxCache.has(key)) return taxCache.get(key)!
  const found = await searchRead(
    session,
    'account.tax',
    [
      ['type_tax_use', '=', 'sale'],
      ['amount_type', '=', 'percent'],
      ['amount', '=', basisPointsToPercent(vatRateBp)],
      ['price_include', '=', false],
    ],
    ['id'],
    'Recherche de la taxe de vente',
    { limit: 1, order: 'sequence asc, id asc' },
  )
  const id = numberId(found[0]?.id) ?? null
  taxCache.set(key, id)
  return id
}

async function countryId(session: CrmApiSession, code: string): Promise<number | null> {
  const wanted = code.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(wanted)) return null
  const key = `${cacheKey(session)}:${wanted}`
  if (countryCache.has(key)) return countryCache.get(key)!
  const found = await searchRead(session, 'res.country', [['code', '=', wanted]], ['id'], 'Recherche du pays', { limit: 1 })
  const id = numberId(found[0]?.id) ?? null
  countryCache.set(key, id)
  return id
}

/** Le service générique des lignes libres (`ODOO_FREE_LINE_REF`), créé s'il manque. */
async function freeLineProduct(session: CrmApiSession): Promise<number> {
  const key = cacheKey(session)
  const hit = freeLineCache.get(key)
  if (hit) return hit
  const found = await searchRead(session, 'product.product', [['default_code', '=', ODOO_FREE_LINE_REF]], ['id'], 'Recherche du service des lignes libres', {
    limit: 1,
  })
  const id =
    numberId(found[0]?.id) ??
    (await createRecord(
      session,
      'product.product',
      {
        name: 'Ligne libre du site du centre',
        default_code: ODOO_FREE_LINE_REF,
        type: 'service',
        sale_ok: true,
        purchase_ok: false,
        list_price: 0,
        taxes_id: [[6, 0, []]],
      },
      'Création du service des lignes libres',
    ))
  freeLineCache.set(key, id)
  return id
}

/* ------------------------------------------------------------------------ */
/* Lectures de réponses                                                     */
/* ------------------------------------------------------------------------ */

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((row): row is Row => Boolean(row) && typeof row === 'object' && !Array.isArray(row)) : []
}

function numberId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** Un many2one se lit `[id, "nom"]`, ou `false`. */
function many2oneId(value: unknown): number | undefined {
  return Array.isArray(value) ? numberId(value[0]) : undefined
}

/** Un identifiant du site vers l'id Odoo (entier). */
function odooId(id: string, what: string): number {
  if (!/^[1-9]\d{0,17}$/.test(id.trim())) throw new CrmApiError(`${what} : identifiant Odoo illisible (« ${shortExternalText(id, 40)} »).`)
  return Number(id.trim())
}

/** Odoo écrit `false` pour un champ vide. */
function text(value: unknown, max = 255): string | null {
  return value === false ? null : textOrNull(value, max)
}

/** Odoo compare ses dates en UTC, `AAAA-MM-JJ HH:MM:SS`. */
function odooDateTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ')
}

/** Valeur cherchée par `=ilike` (égalité sans casse) : `%` et `_` y seraient des jokers. */
function ilikeExact(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

/** Texte du site vers un champ HTML d'Odoo (`note`, `narration`). */
function textToHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .split(/\r?\n/)
    .map((line) => `<p>${line || '<br>'}</p>`)
    .join('')
}

function pageOffset(query: CrmPullQuery): number {
  if (!query.page) return 0
  if (!/^\d{1,9}$/.test(query.page)) throw new CrmApiError(`Lecture d’Odoo : page « ${shortExternalText(query.page, 20)} » illisible.`)
  return Number(query.page)
}

function nextPage(offset: number, read: number): string | null {
  return read >= PAGE_SIZE ? String(offset + PAGE_SIZE) : null
}

/** SIRET (14 chiffres) ou SIREN (9) lus dans les champs d'immatriculation. */
function registryNumbers(row: Row, fields: string[]): { siret: string | null; siren: string | null } {
  let siren: string | null = null
  for (const field of fields) {
    const digits = typeof row[field] === 'string' ? (row[field] as string).replace(/[\s.\-]/g, '') : ''
    if (/^\d{14}$/.test(digits)) return { siret: digits, siren: null }
    if (/^\d{9}$/.test(digits)) siren ??= digits
  }
  return { siret: null, siren }
}

/* ------------------------------------------------------------------------ */
/* Devis et factures brouillon                                              */
/* ------------------------------------------------------------------------ */

type PreparedLines = { lines: Row[]; warnings: string[] }

/**
 * Les lignes d'un document. Montants en euros pour Odoo (`price_unit`, à deux
 * décimales exactes), remise en pourcentage, taxe de vente au taux de la
 * ligne ; sans taxe à ce taux, la ligne part sans taxe et c'est dit.
 */
async function prepareLines(
  session: CrmApiSession,
  input: CrmDocumentInput,
  target: 'sale.order' | 'account.move',
): Promise<PreparedLines> {
  const lines: Row[] = []
  const warnings: string[] = []
  for (const line of input.lines) {
    const taxId = await saleTax(session, line.vatRateBp)
    if (taxId === null && line.vatRateBp > 0) {
      warnings.push(
        `TVA à ${basisPointsToPercent(line.vatRateBp)} % introuvable dans Odoo (taxe de vente, prix HT) : ligne « ${shortExternalText(line.label, 80)} » laissée sans taxe, à compléter.`,
      )
    }
    const productId = line.productId ? odooId(line.productId, 'Produit de la ligne') : target === 'sale.order' ? await freeLineProduct(session) : undefined
    const values: Row = {
      name: lineName(line),
      price_unit: centsToNumber(line.unitPriceCents),
      discount: line.discountBp ? basisPointsToPercent(line.discountBp) : 0,
    }
    if (productId !== undefined) values.product_id = productId
    // Taxes toujours données : sinon Odoo prendrait celles du produit.
    // À vérifier sur un compte de test : prix et taxes donnés à la création ne sont pas recalculés depuis le produit.
    if (target === 'sale.order') {
      values.product_uom_qty = line.quantity
      values.tax_id = [[6, 0, taxId === null ? [] : [taxId]]]
    } else {
      values.quantity = line.quantity
      values.tax_ids = [[6, 0, taxId === null ? [] : [taxId]]]
    }
    lines.push(values)
  }
  return { lines, warnings }
}

function lineName(line: CrmLineInput): string {
  return line.description ? `${line.label}\n${line.description}` : line.label
}

function internalNote(input: CrmDocumentInput, warnings: string[]): string {
  return [input.privateNote, ...warnings].filter(Boolean).join('\n')
}

/** Le numéro lisible : `S00042`, `FA/2026/00012` ; `/` tant qu'une facture est brouillon. */
function documentRef(value: unknown): string | null {
  const ref = text(value, 64)
  return ref && ref !== '/' ? ref : null
}

async function findByReference(
  session: CrmApiSession,
  model: 'sale.order' | 'account.move',
  reference: string,
  what: string,
): Promise<CrmDocumentRef | undefined> {
  const domain: Domain =
    model === 'sale.order' ? [['client_order_ref', '=', reference]] : [['move_type', '=', 'out_invoice'], ['ref', '=', reference]]
  const found = await searchRead(session, model, domain, ['id', 'name'], what, { limit: 1 })
  const id = numberId(found[0]?.id)
  return id ? { id: String(id), ref: documentRef(found[0]!.name) } : undefined
}

async function readRef(session: CrmApiSession, model: string, id: number, what: string): Promise<string | null> {
  const found = await searchRead(session, model, [['id', '=', id]], ['name'], what, { limit: 1 })
  return documentRef(found[0]?.name)
}

async function noteAfterCreation(session: CrmApiSession, model: string, id: number, note: string): Promise<void> {
  if (!note) return
  try {
    await postInternalNote(session, model, id, note, 'Note interne du document')
  } catch {
    // Le document est créé : un échec de la note ne doit pas le faire recréer
    // au prochain passage (il serait retrouvé par sa référence, sans note).
  }
}

/* ------------------------------------------------------------------------ */
/* Lecture : tiers, produits, factures                                      */
/* ------------------------------------------------------------------------ */

const PARTNER_FIELDS = ['id', 'name', 'ref', 'vat', 'email', 'phone', 'street', 'street2', 'zip', 'city', 'country_code', 'active', 'customer_rank']

async function pullThirdParties(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const offset = pageOffset(query)
  const registry = await registryFields(session)
  const domain: Domain = [['is_company', '=', true]]
  if (query.since) {
    // Un contact modifié ne touche pas la date de son entreprise : on regarde aussi les enfants.
    const since = odooDateTime(query.since)
    domain.push('|', ['write_date', '>', since], ['child_ids.write_date', '>', since])
  }
  const companies = await searchRead(session, 'res.partner', domain, [...PARTNER_FIELDS, ...registry], 'Lecture des entreprises', {
    limit: PAGE_SIZE,
    offset,
    withArchived: true,
  })
  const ids = companies.map((row) => numberId(row.id)).filter((id): id is number => id !== undefined)
  const children = ids.length
    ? await searchRead(
        session,
        'res.partner',
        [
          ['parent_id', 'in', ids],
          ['is_company', '=', false],
          ['type', 'in', ['contact', 'invoice']],
        ],
        ['id', 'name', 'function', 'email', 'phone', 'type', 'parent_id'],
        'Lecture des contacts',
      )
    : []
  const contactsOf = new Map<number, Row[]>()
  for (const child of children) {
    const parent = many2oneId(child.parent_id)
    if (parent === undefined || !text(child.name)) continue
    contactsOf.set(parent, [...(contactsOf.get(parent) ?? []), child])
  }

  const items: CrmSiteBody[] = []
  const skipped: string[] = []
  for (const row of companies) {
    const id = numberId(row.id)
    const name = text(row.name)
    if (id === undefined || !name) {
      skipped.push(`Entreprise Odoo n° ${String(row.id)} sans nom : écartée.`)
      continue
    }
    const { siret, siren } = registryNumbers(row, registry)
    const phone = text(row.phone, 255)
    items.push({
      dolibarrId: String(id),
      reference: text(row.ref, 64),
      statut: row.active === false ? 'ferme' : Number(row.customer_rank) > 0 ? 'client' : 'prospect',
      nom: name,
      formeJuridique: null,
      siret,
      siren,
      numeroTva: text(row.vat, 32),
      email: text(row.email, 254),
      // Le site refuse un numéro de plus de 40 caractères : il en vient parfois deux d'Odoo.
      telephone: phone && phone.length <= 40 ? phone : null,
      adresse: {
        ligne1: text(row.street),
        ligne2: text(row.street2),
        codePostal: text(row.zip, 20),
        ville: text(row.city, 120),
        pays: (text(row.country_code, 2) ?? 'FR').toUpperCase(),
      },
      contacts: (contactsOf.get(id) ?? []).slice(0, 200).map((contact) => {
        const contactPhone = text(contact.phone)
        return {
          dolibarrId: String(contact.id),
          nom: text(contact.name)!,
          fonction: text(contact.function),
          email: text(contact.email, 254),
          telephone: contactPhone && contactPhone.length <= 40 ? contactPhone : null,
          facturation: contact.type === 'invoice',
        }
      }),
    })
  }
  return { items, next: nextPage(offset, companies.length), skipped }
}

async function pullProducts(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmProductRecord>> {
  const offset = pageOffset(query)
  const known = await modelFields(session, 'product.product')
  // `recurring_invoice` : abonnements (`sale_subscription`, Odoo Enterprise) ; absent en Community.
  const recurring = known.has('recurring_invoice')
  const domain: Domain = [
    ['default_code', '!=', false],
    ['default_code', '!=', ODOO_FREE_LINE_REF],
  ]
  if (query.since) {
    // Prix et taxes sont tenus par le modèle de produit (`product.template`).
    const since = odooDateTime(query.since)
    domain.push('|', ['write_date', '>', since], ['product_tmpl_id.write_date', '>', since])
  }
  const fields = ['id', 'default_code', 'name', 'description_sale', 'list_price', 'taxes_id', 'type', 'sale_ok', 'active']
  const products = await searchRead(session, 'product.product', domain, recurring ? [...fields, 'recurring_invoice'] : fields, 'Lecture des produits', {
    limit: PAGE_SIZE,
    offset,
    withArchived: true,
  })
  const taxIds = [...new Set(products.flatMap((row) => (Array.isArray(row.taxes_id) ? row.taxes_id : [])).filter((id): id is number => numberId(id) !== undefined))]
  const rates = new Map<number, number | null>()
  if (taxIds.length) {
    const taxes = rows(await execute(session, 'account.tax', 'read', [taxIds], { fields: ['amount', 'amount_type'] }, 'Lecture des taxes'))
    for (const tax of taxes) {
      const id = numberId(tax.id)
      if (id !== undefined) rates.set(id, tax.amount_type === 'percent' ? (percentToBasisPoints(tax.amount) ?? null) : null)
    }
  }

  const items: CrmProductRecord[] = []
  for (const row of products) {
    const id = numberId(row.id)
    const ref = text(row.default_code, 128)
    if (id === undefined || !ref) continue
    const taxes = Array.isArray(row.taxes_id) ? row.taxes_id : []
    const rate = taxes.map((tax) => (typeof tax === 'number' ? rates.get(tax) : undefined)).find((value) => typeof value === 'number')
    items.push({
      crmId: String(id),
      ref,
      label: text(row.name) ?? ref,
      description: text(row.description_sale, 2000),
      priceCents: decimalToCents(row.list_price) ?? null,
      vatRateBp: rate ?? null,
      isService: row.type === 'service',
      monthly: recurring && row.recurring_invoice === true,
      active: row.active !== false && row.sale_ok !== false,
      removed: row.active === false,
    })
  }
  return { items, next: nextPage(offset, products.length) }
}

/** Statut d'une facture Odoo vers les mots de l'API du site. */
function invoiceStatus(row: Row): 'a_payer' | 'payee' | 'abandonnee' | 'brouillon' {
  if (row.state === 'draft') return 'brouillon'
  if (row.state === 'cancel' || row.payment_state === 'reversed') return 'abandonnee'
  // `in_payment` : réglée, rapprochement bancaire en attente.
  if (row.payment_state === 'paid' || row.payment_state === 'in_payment') return 'payee'
  return 'a_payer'
}

async function pullInvoices(session: CrmApiSession, query: CrmPullQuery): Promise<CrmPullPage<CrmSiteBody>> {
  const offset = pageOffset(query)
  const { baseUrl } = credentialsOf(session)
  const domain: Domain = [['move_type', 'in', ['out_invoice', 'out_refund']]]
  if (query.since) {
    // Les changements : y compris une facture repassée en brouillon, qui quitte l'espace client.
    domain.push(['write_date', '>', odooDateTime(query.since)])
  } else {
    domain.push(['state', 'in', ['posted', 'cancel']])
  }
  const invoices = await searchRead(
    session,
    'account.move',
    domain,
    [
      'id',
      'name',
      'move_type',
      'state',
      'payment_state',
      'invoice_date',
      'invoice_date_due',
      'amount_untaxed',
      'amount_total',
      'amount_residual',
      'currency_id',
      'commercial_partner_id',
      'access_url',
      'access_token',
    ],
    'Lecture des factures',
    { limit: PAGE_SIZE, offset },
  )

  const items: CrmSiteBody[] = []
  const skipped: string[] = []
  for (const row of invoices) {
    const id = numberId(row.id)
    if (id === undefined) continue
    const statut = invoiceStatus(row)
    if (statut === 'brouillon') {
      items.push({ dolibarrId: String(id), statut })
      continue
    }
    const number = documentRef(row.name)
    const date = text(row.invoice_date, 10)
    const totalExcl = decimalToCents(row.amount_untaxed)
    const totalIncl = decimalToCents(row.amount_total)
    const partner = many2oneId(row.commercial_partner_id)
    if (!number || !date || totalExcl === undefined || totalIncl === undefined || partner === undefined) {
      skipped.push(`Facture Odoo n° ${id} incomplète (numéro, date, montants ou client) : écartée.`)
      continue
    }
    const residual = decimalToCents(row.amount_residual)
    const accessUrl = text(row.access_url, 200)
    const accessToken = text(row.access_token, 200)
    // Lien du portail client d'Odoo, en PDF ; sans jeton de partage, pas de lien.
    // À vérifier sur un compte de test : le jeton n'existe qu'après un premier partage ou envoi de la facture.
    const pdf =
      accessUrl?.startsWith('/') && accessToken
        ? `${baseUrl}${accessUrl}?access_token=${encodeURIComponent(accessToken)}&report_type=pdf&download=true`
        : null
    items.push({
      dolibarrId: String(id),
      tiersDolibarrId: String(partner),
      numero: number,
      type: row.move_type === 'out_refund' ? 'avoir' : 'facture',
      statut,
      date,
      echeance: text(row.invoice_date_due, 10),
      montantHtCentimes: totalExcl,
      montantTtcCentimes: totalIncl,
      resteAPayerCentimes: statut === 'a_payer' && residual !== undefined && residual >= 0 && residual <= totalIncl ? residual : null,
      devise: Array.isArray(row.currency_id) ? (text(row.currency_id[1], 3) ?? 'EUR') : 'EUR',
      pdf,
    })
  }
  return { items, next: nextPage(offset, invoices.length), skipped }
}

/* ------------------------------------------------------------------------ */
/* Le connecteur                                                            */
/* ------------------------------------------------------------------------ */

const QUOTE_OUTCOMES: Record<string, CrmQuoteOutcome> = {
  draft: 'open',
  sent: 'open',
  sale: 'accepted',
  // Odoo 16 : commande verrouillée ; 17 et 18 la gardent `sale` avec `locked`.
  done: 'accepted',
  cancel: 'refused',
}

export const odooConnector: CrmApiConnector = {
  id: 'odoo',
  label: LABEL,
  credentialFields: [
    {
      name: 'baseUrl',
      label: 'Adresse de l’instance Odoo',
      help: 'L’adresse où l’équipe ouvre Odoo, sans rien après le nom de domaine.',
      secret: false,
      kind: 'url',
      example: 'https://votre-societe.odoo.com',
    },
    {
      name: 'database',
      label: 'Nom de la base',
      help: 'Sur Odoo Online, c’est en général le début de l’adresse (« votre-societe »). Sinon : Paramètres > Activer le mode développeur, le nom s’affiche en haut à droite, ou sur la page /web/database/selector.',
      secret: false,
      kind: 'text',
      example: 'votre-societe',
    },
    {
      name: 'login',
      label: 'Identifiant de l’utilisateur',
      help: 'L’adresse de connexion de l’utilisateur Odoo dédié au site.',
      secret: false,
      kind: 'text',
      example: 'site-centre@votre-societe.fr',
    },
    {
      name: 'apiKey',
      label: 'Clé d’API',
      help: 'Connecté en tant que cet utilisateur : Mon profil > Préférences > Sécurité du compte > Nouvelle clé d’API. Elle remplace le mot de passe ; Odoo ne la montre qu’une fois.',
      secret: true,
    },
  ],
  keyPageUrl: 'https://www.odoo.com/documentation/18.0/developer/reference/external_api.html',
  setupSteps: [
    'Dans Odoo, Paramètres > Utilisateurs et sociétés > Utilisateurs : créer un utilisateur dédié au site (par exemple « Site du centre »), avec une adresse de connexion.',
    'Lui donner les droits Ventes : « Utilisateur : tous les documents » et Facturation : « Facturation » (ou « Comptable »), pour créer devis et factures brouillon et relire clients, produits et factures.',
    'Se connecter en tant que cet utilisateur, ouvrir Mon profil > Préférences > Sécurité du compte, puis « Nouvelle clé d’API » : la copier aussitôt, Odoo ne la remontre pas.',
    'Relever le nom de la base : sur Odoo Online, le début de l’adresse (votre-societe pour votre-societe.odoo.com) ; sinon il s’affiche en mode développeur ou sur /web/database/selector.',
    'Saisir l’adresse, la base, l’identifiant et la clé ici, puis « Éprouver la connexion ».',
  ],
  limits: [
    'Contrats : Odoo n’en a pas de modèle standard (les abonnements sont réservés à Odoo Enterprise) ; le flux « Contrats » ne s’ouvre pas.',
    'Odoo exige un produit sur chaque ligne de devis : les lignes libres (remises en montant, prestations hors catalogue) utilisent un service « Ligne libre du site du centre », référence SITE-LIGNE-LIBRE, créé au premier envoi.',
    'Sans taxe de vente Odoo au taux de la ligne (prix HT), la ligne part sans taxe et la note interne du document le dit.',
    'La devise d’un devis est celle de la liste de prix du client dans Odoo, celle d’une facture celle de la société : le site envoie en euros.',
    'Accepté dans l’espace client, le devis est confirmé en bon de commande dans Odoo ; refusé, il est annulé.',
    'Un tiers est « client » dès sa première vente ou facture dans Odoo, « prospect » avant : seul un client crée une fiche sur le site.',
    'Le lien du PDF d’une facture n’existe qu’une fois la facture partagée ou envoyée depuis Odoo (portail client).',
    'Compatible Odoo 16, 17 et 18. Odoo 19 déprécie l’API JSON-RPC utilisée ici (retrait annoncé pour Odoo 22 et Online 21.1) : le connecteur devra passer à sa nouvelle API d’ici là.',
  ],

  async test(session) {
    try {
      const version = await rpc(session, 'common', 'version', [], 'Lecture de la version d’Odoo', { endpoint: 'POST /jsonrpc common.version' })
      const serverVersion = version && typeof version === 'object' ? text((version as { server_version?: unknown }).server_version, 40) : null
      const info = version && typeof version === 'object' ? (version as { server_version_info?: unknown }).server_version_info : undefined
      const major = Array.isArray(info) ? Number(String(info[0]).replace(/^saas~/, '')) : NaN
      forgetAccessToken(cacheKey(session))
      const uid = await userId(session)
      const missing: string[] = []
      for (const [model, right] of [
        ['res.partner', 'les clients'],
        ['sale.order', 'les devis (droit Ventes)'],
        ['account.move', 'les factures (droit Facturation)'],
      ] as const) {
        const allowed = await execute(session, model, 'check_access_rights', ['create'], { raise_exception: false }, 'Vérification des droits')
        if (allowed !== true) missing.push(right)
      }
      const notes = [
        missing.length ? `L’utilisateur ne peut pas créer ${missing.join(', ')} : compléter ses droits dans Odoo.` : '',
        Number.isFinite(major) && major >= 19 ? 'Odoo 19 déprécie l’API JSON-RPC utilisée par le site : elle fonctionne encore, à suivre.' : '',
        Number.isFinite(major) && major < 16 ? 'Version antérieure à Odoo 16 : non éprouvée.' : '',
      ].filter(Boolean)
      return {
        ok: true,
        statusCode: 200,
        message: [`Connexion à Odoo${serverVersion ? ` ${serverVersion}` : ''} réussie (utilisateur n° ${uid}).`, ...notes].join(' '),
      }
    } catch (error) {
      if (error instanceof CrmApiError) return { ok: false, statusCode: error.status, message: error.message }
      return { ok: false, statusCode: null, message: `Connexion à Odoo impossible : ${error instanceof Error ? shortExternalText(error.message, 200) : 'erreur inconnue'}.` }
    }
  },

  companies: {
    async find(session, by) {
      const searches: Domain[] = []
      const registry = by.siret || by.siren ? await registryFields(session) : []
      const anyOf = (conditions: Domain[]): Domain => [...conditions.slice(1).map(() => '|'), ...conditions]
      if (by.siret && /^\d{14}$/.test(by.siret) && registry.length) {
        searches.push(anyOf(registry.map((field) => [field, '=', by.siret])))
      }
      if (by.siren && /^\d{9}$/.test(by.siren) && registry.length) {
        // Le SIREN est le début du SIRET ; certaines fiches ne portent que lui.
        searches.push(anyOf(registry.map((field) => [field, '=like', `${by.siren}%`])))
      }
      if (by.email && SAFE_SEARCH_VALUE.test(by.email)) searches.push([['email', '=ilike', ilikeExact(by.email.trim())]])
      if (by.name && SAFE_SEARCH_VALUE.test(by.name)) searches.push([['name', '=', by.name.trim()]])
      for (const condition of searches) {
        const found = await searchRead(session, 'res.partner', [['is_company', '=', true], ...condition], ['id'], 'Recherche de l’entreprise', { limit: 1 })
        const id = numberId(found[0]?.id)
        if (id) return String(id)
      }
      return undefined
    },
    async create(session, input) {
      const registry = await registryFields(session)
      const values: Row = {
        name: input.name,
        is_company: true,
        email: input.email || false,
        phone: input.phone || false,
        street: input.addressLine1 || false,
        street2: input.addressLine2 || false,
        zip: input.postalCode || false,
        city: input.city || false,
        // `customer_rank` > 0 : Odoo le range parmi les clients.
        customer_rank: input.customer ? 1 : 0,
      }
      const country = await countryId(session, input.country || 'FR')
      if (country) values.country_id = country
      const registryNumber = input.siret ?? input.siren
      for (const field of registry) {
        // `siret` (l10n_fr) ne prend que 14 caractères ; `company_registry` prend SIRET ou SIREN.
        if (field === 'siret' && input.siret) values.siret = input.siret
        if (field === 'company_registry' && registryNumber) values.company_registry = registryNumber
      }
      if (input.vatNumber) values.vat = input.vatNumber
      try {
        return String(await createRecord(session, 'res.partner', values, 'Création de l’entreprise'))
      } catch (error) {
        // Le module de contrôle des numéros de TVA (`base_vat`) refuse un numéro
        // mal formé : l'entreprise est créée sans, plutôt que pas du tout.
        if (input.vatNumber && error instanceof OdooRpcError && error.odooName.endsWith('ValidationError') && /\b(vat|tva)\b/i.test(error.message)) {
          delete values.vat
          return String(await createRecord(session, 'res.partner', values, 'Création de l’entreprise (sans numéro de TVA)'))
        }
        throw error
      }
    },
  },

  contacts: {
    async find(session, companyId, email) {
      if (!SAFE_SEARCH_VALUE.test(email)) return undefined
      const found = await searchRead(
        session,
        'res.partner',
        [
          ['parent_id', '=', odooId(companyId, 'Recherche du contact')],
          ['email', '=ilike', ilikeExact(email.trim())],
        ],
        ['id'],
        'Recherche du contact',
        { limit: 1 },
      )
      const id = numberId(found[0]?.id)
      return id ? String(id) : undefined
    },
    async create(session, companyId, input) {
      const name = `${input.firstName} ${input.lastName}`.trim() || input.email || 'Contact'
      const id = await createRecord(
        session,
        'res.partner',
        {
          name,
          parent_id: odooId(companyId, 'Création du contact'),
          type: 'contact',
          is_company: false,
          email: input.email || false,
          phone: input.phone || false,
        },
        'Création du contact',
      )
      return String(id)
    },
  },

  products: {
    async find(session, ref) {
      if (!SAFE_SEARCH_VALUE.test(ref)) return undefined
      const found = await searchRead(
        session,
        'product.product',
        [['default_code', '=ilike', ilikeExact(ref.trim())]],
        ['id', 'list_price', 'taxes_id'],
        `Recherche du produit « ${shortExternalText(ref, 80)} »`,
        { limit: 1 },
      )
      const product = found[0]
      const id = numberId(product?.id)
      if (!product || !id) return undefined
      const taxes = (Array.isArray(product.taxes_id) ? product.taxes_id : []).filter((tax): tax is number => numberId(tax) !== undefined)
      let vatRateBp: number | null = null
      if (taxes.length) {
        const read = rows(await execute(session, 'account.tax', 'read', [taxes], { fields: ['amount', 'amount_type'] }, 'Lecture de la taxe du produit'))
        const percent = read.find((tax) => tax.amount_type === 'percent')
        vatRateBp = percent ? (percentToBasisPoints(percent.amount) ?? null) : null
      }
      return { id: String(id), priceCents: decimalToCents(product.list_price) ?? null, vatRateBp }
    },
  },

  quotes: {
    async find(session, reference) {
      return findByReference(session, 'sale.order', reference, 'Recherche du devis')
    },
    async create(session, input) {
      const { lines, warnings } = await prepareLines(session, input, 'sale.order')
      const values: Row = {
        // Le contact s'il y en a un : Odoo facture de toute façon l'entreprise (`commercial_partner_id`).
        partner_id: odooId(input.contactId ?? input.companyId, 'Création du devis'),
        client_order_ref: input.reference,
        origin: input.title,
        // Midi UTC : le jour du centre, quel que soit le fuseau de l'utilisateur Odoo.
        date_order: `${input.issuedOn} 12:00:00`,
        order_line: lines.map((line) => [0, 0, line]),
      }
      if (input.validUntil) values.validity_date = input.validUntil
      if (input.publicNote) values.note = textToHtml(input.publicNote)
      const id = await createRecord(session, 'sale.order', values, 'Création du devis')
      await noteAfterCreation(session, 'sale.order', id, internalNote(input, warnings))
      return { id: String(id), ref: await readRef(session, 'sale.order', id, 'Lecture du devis') }
    },
    async outcome(session, id) {
      const found = await searchRead(session, 'sale.order', [['id', '=', odooId(id, 'Lecture du devis')]], ['state'], 'Lecture du devis', { limit: 1 })
      if (!found[0]) return 'missing'
      return QUOTE_OUTCOMES[String(found[0].state)] ?? 'open'
    },
    async close(session, id, accepted, note) {
      const orderId = odooId(id, 'Clôture du devis')
      const found = await searchRead(session, 'sale.order', [['id', '=', orderId]], ['state'], 'Lecture du devis', { limit: 1 })
      if (!found[0]) throw new CrmApiError('Devis introuvable dans Odoo.', 404, undefined, 'POST /jsonrpc sale.order.search_read')
      if (found[0].state !== 'draft' && found[0].state !== 'sent') return
      if (accepted) {
        await execute(session, 'sale.order', 'action_confirm', [[orderId]], {}, 'Confirmation du devis')
      } else {
        // Sans ce contexte, Odoo ouvre l'assistant d'annulation (courriel au client) au lieu d'annuler un devis envoyé.
        await execute(session, 'sale.order', 'action_cancel', [[orderId]], { context: { disable_cancel_warning: true } }, 'Annulation du devis')
      }
      if (note) await postInternalNote(session, 'sale.order', orderId, note, 'Note de clôture du devis')
    },
  },

  invoices: {
    async find(session, reference) {
      return findByReference(session, 'account.move', reference, 'Recherche de la facture')
    },
    async createDraft(session, input) {
      const { lines, warnings } = await prepareLines(session, input, 'account.move')
      // Facture brouillon : `state` reste `draft`, jamais `action_post` (ADR 101).
      const values: Row = {
        move_type: 'out_invoice',
        partner_id: odooId(input.companyId, 'Création de la facture'),
        ref: input.reference,
        invoice_origin: input.title,
        invoice_date: input.issuedOn,
        invoice_line_ids: lines.map((line) => [0, 0, line]),
      }
      if (input.publicNote) values.narration = textToHtml(input.publicNote)
      const id = await createRecord(session, 'account.move', values, 'Création de la facture brouillon')
      await noteAfterCreation(session, 'account.move', id, internalNote(input, warnings))
      return { id: String(id), ref: await readRef(session, 'account.move', id, 'Lecture de la facture') }
    },
  },

  pull: {
    third_parties: pullThirdParties,
    products: pullProducts,
    invoices: pullInvoices,
  },
}
