import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import type { CrmRequest } from '../adresse.ts'
import { readCrmInvoice } from '../factures.ts'
import { CrmApiError, type CrmApiSession, type CrmDocumentInput } from './commun.ts'
import { ODOO_FREE_LINE_REF, odooConnector } from './odoo.ts'

/**
 * Le connecteur Odoo (ADR 102) : ce qu'il demande par JSON-RPC, ce qu'il
 * comprend des réponses, ce qu'il ne fait jamais (valider une facture).
 */

type Call = {
  service: string
  method: string
  /** Pour `execute_kw` : le modèle et sa méthode. */
  model?: string
  action?: string
  args: unknown[]
  kwargs: Record<string, unknown>
  raw: unknown
}

/** Une erreur JSON-RPC, telle qu'Odoo la rend (statut HTTP 200). */
class RpcFailure {
  readonly name: string
  readonly message: string
  constructor(name: string, message: string) {
    this.name = name
    this.message = message
  }
}
/** Une réponse HTTP brute (pas du JSON-RPC). */
class HttpReply {
  readonly status: number
  readonly body: string
  constructor(status: number, body: string) {
    this.status = status
    this.body = body
  }
}

let databases = 0

const PARTNER_FIELDS = { name: {}, siret: {}, company_registry: {}, email: {} }

/**
 * Un Odoo simulé : `handler` répond à chaque appel ; `undefined` laisse
 * répondre les valeurs par défaut (version, uid 7, champs, rien trouvé).
 * Chaque instance a sa propre base : les caches du connecteur ne se mêlent pas.
 */
function odoo(handler: (call: Call) => unknown = () => undefined) {
  const calls: Call[] = []
  const request: CrmRequest = async ({ url, method, json }) => {
    assert.equal(url, 'https://centre.odoo.com/jsonrpc')
    assert.equal(method, 'POST')
    const { params, id } = json as { params: { service: string; method: string; args: unknown[] }; id: number }
    const call: Call =
      params.method === 'execute_kw'
        ? {
            service: params.service,
            method: params.method,
            model: params.args[3] as string,
            action: params.args[4] as string,
            args: params.args[5] as unknown[],
            kwargs: (params.args[6] ?? {}) as Record<string, unknown>,
            raw: json,
          }
        : { service: params.service, method: params.method, args: params.args, kwargs: {}, raw: json }
    calls.push(call)
    let result = handler(call)
    if (result === undefined) result = defaults(call)
    if (result instanceof HttpReply) return { status: result.status, text: async () => result.body }
    const body =
      result instanceof RpcFailure
        ? { jsonrpc: '2.0', id, error: { code: 200, message: 'Odoo Server Error', data: { name: result.name, message: result.message, debug: 'Traceback…' } } }
        : { jsonrpc: '2.0', id, result }
    return { status: 200, text: async () => JSON.stringify(body) }
  }
  databases += 1
  const session: CrmApiSession = {
    credentials: { baseUrl: 'https://centre.odoo.com/', database: `base-${databases}`, login: 'site@centre.fr', apiKey: 'cle-secrete' },
    request,
  }
  return { calls, session, executed: (model: string, action: string) => calls.filter((c) => c.model === model && c.action === action) }
}

function defaults(call: Call): unknown {
  if (call.service === 'common' && call.method === 'version') return { server_version: '17.0', server_version_info: [17, 0, 0, 'final', 0, ''] }
  if (call.service === 'common' && call.method === 'authenticate') return 7
  if (call.action === 'fields_get') return call.model === 'res.partner' ? PARTNER_FIELDS : { name: {} }
  if (call.action === 'search_read') return []
  if (call.action === 'check_access_rights') return true
  if (call.action === 'message_post') return 501
  return new RpcFailure('builtins.NotImplementedError', `rien de prévu pour ${call.model}.${call.action}`)
}

const domainOf = (call: Call) => call.args[0] as unknown[]

function document(overrides: Partial<CrmDocumentInput> = {}): CrmDocumentInput {
  return {
    reference: 'DV-2026-0001',
    companyId: '42',
    contactId: '43',
    title: 'Devis DV-2026-0001 — Salle Mont-Blanc',
    issuedOn: '2026-12-01',
    validUntil: '2026-12-31',
    currency: 'EUR',
    publicNote: 'Le 4 décembre, de 9 h à 12 h.',
    privateNote: 'Devis DV-2026-0001 créé par le site du centre.',
    lines: [
      { label: 'Salle Mont-Blanc', description: 'Demi-journée', quantity: 3, unitPriceCents: 1250, vatRateBp: 2000, discountBp: 1000, productId: '501' },
      { label: 'Remise — Salle Mont-Blanc', description: null, quantity: 1, unitPriceCents: -500, vatRateBp: 550, discountBp: null, productId: null },
    ],
    ...overrides,
  }
}

describe('connecteur Odoo : connexion', () => {
  it('éprouve les identifiants : version, uid, droits, sans lire de donnée métier', async () => {
    const { calls, session } = odoo()
    const outcome = await odooConnector.test(session)
    assert.equal(outcome.ok, true)
    assert.match(outcome.message, /Odoo 17\.0 réussie \(utilisateur n° 7\)/)
    assert.deepEqual(calls[1]!.args, [session.credentials.database, 'site@centre.fr', 'cle-secrete', {}])
    const rights = calls.filter((call) => call.action === 'check_access_rights')
    assert.deepEqual(
      rights.map((call) => call.model),
      ['res.partner', 'sale.order', 'account.move'],
    )
    assert.ok(!calls.some((call) => call.action === 'search_read' || call.action === 'create'))
  })

  it('dit quel droit manque sans échouer la connexion', async () => {
    const { session } = odoo((call) => (call.action === 'check_access_rights' && call.model === 'account.move' ? false : undefined))
    const outcome = await odooConnector.test(session)
    assert.equal(outcome.ok, true)
    assert.match(outcome.message, /ne peut pas créer les factures \(droit Facturation\)/)
  })

  it('identifiants refusés : authenticate rend false', async () => {
    const { session } = odoo((call) => (call.method === 'authenticate' ? false : undefined))
    const outcome = await odooConnector.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 401)
    assert.match(outcome.message, /Odoo refuse les identifiants/)
    assert.ok(!outcome.message.includes('cle-secrete'))
  })

  it('base inconnue, adresse qui n’est pas Odoo : des phrases lisibles', async () => {
    const wrongBase = odoo((call) =>
      call.method === 'authenticate' ? new RpcFailure('psycopg2.OperationalError', 'FATAL:  database "base" does not exist') : undefined,
    )
    assert.match((await odooConnector.test(wrongBase.session)).message, /Odoo ne trouve pas cette base/)
    const notOdoo = odoo(() => new HttpReply(404, '<html>Not Found</html>'))
    const outcome = await odooConnector.test(notOdoo.session)
    assert.equal(outcome.statusCode, 404)
    assert.match(outcome.message, /L’adresse doit être celle de l’instance Odoo/)
  })

  it('garde l’uid : un second appel ne se réauthentifie pas', async () => {
    const { calls, session } = odoo()
    await odooConnector.contacts.find(session, '42', 'a@b.fr')
    await odooConnector.contacts.find(session, '42', 'c@d.fr')
    assert.equal(calls.filter((call) => call.method === 'authenticate').length, 1)
    // L'uid et la clé partent dans execute_kw : c'est le protocole.
    assert.deepEqual((calls[1]!.raw as { params: { args: unknown[] } }).params.args.slice(0, 3), [session.credentials.database, 7, 'cle-secrete'])
  })
})

describe('connecteur Odoo : erreurs JSON-RPC', () => {
  it('traduit un droit manquant, sans la clé dans ce que le journal garde', async () => {
    const { session } = odoo((call) =>
      call.model === 'sale.order' && call.action === 'create'
        ? new RpcFailure('odoo.exceptions.AccessError', "You are not allowed to create 'Sales Order' (sale.order) records.")
        : call.model === 'account.tax'
          ? [{ id: 11 }]
          : undefined,
    )
    const error = await odooConnector.quotes!.create(session, document({ lines: [document().lines[0]!] })).catch((e: unknown) => e)
    assert.ok(error instanceof CrmApiError)
    assert.equal(error.status, 403)
    assert.match(error.message, /^Création du devis : droit manquant sur sale\.order dans Odoo/)
    assert.equal(error.endpoint, 'POST /jsonrpc sale.order.create')
    assert.ok(!JSON.stringify(error.sent).includes('cle-secrete'))
    assert.equal((error.sent as { model: string }).model, 'sale.order')
  })

  it('une clé révoquée fait redemander l’uid au prochain appel', async () => {
    let revoked = true
    const { calls, session } = odoo((call) => {
      if (call.action === 'search_read' && revoked) {
        revoked = false
        return new RpcFailure('odoo.exceptions.AccessDenied', 'Access Denied')
      }
      return undefined
    })
    await assert.rejects(odooConnector.contacts.find(session, '42', 'a@b.fr'), /Odoo refuse les identifiants/)
    await odooConnector.contacts.find(session, '42', 'a@b.fr')
    assert.equal(calls.filter((call) => call.method === 'authenticate').length, 2)
  })
})

describe('connecteur Odoo : entreprises et contacts', () => {
  it('cherche par SIRET, puis SIREN, dans siret et company_registry, et s’arrête au premier trouvé', async () => {
    let searches = 0
    const { executed, session } = odoo((call) => {
      if (call.model === 'res.partner' && call.action === 'search_read') return ++searches === 2 ? [{ id: 1173 }] : []
      return undefined
    })
    const id = await odooConnector.companies.find(session, { siret: '12345678900012', siren: '123456789', email: 'a@b.fr', name: 'Martin SAS' })
    assert.equal(id, '1173')
    const [bySiret, bySiren, ...rest] = executed('res.partner', 'search_read')
    assert.equal(rest.length, 0)
    assert.deepEqual(domainOf(bySiret!), [['is_company', '=', true], '|', ['siret', '=', '12345678900012'], ['company_registry', '=', '12345678900012']])
    assert.deepEqual(domainOf(bySiren!), [['is_company', '=', true], '|', ['siret', '=like', '123456789%'], ['company_registry', '=like', '123456789%']])
    assert.equal(bySiret!.kwargs.limit, 1)
  })

  it('puis par adresse (sans casse, jokers neutralisés), puis par nom exact ; une valeur douteuse n’est pas cherchée', async () => {
    const { executed, session } = odoo()
    assert.equal(await odooConnector.companies.find(session, { siret: null, siren: null, email: 'jean_dupont@exemple.fr', name: 'Atelier Martin' }), undefined)
    const searches = executed('res.partner', 'search_read')
    assert.deepEqual(domainOf(searches[0]!), [['is_company', '=', true], ['email', '=ilike', 'jean\\_dupont@exemple.fr']])
    assert.deepEqual(domainOf(searches[1]!), [['is_company', '=', true], ['name', '=', 'Atelier Martin']])

    const other = odoo()
    await odooConnector.companies.find(other.session, { siret: null, siren: null, email: null, name: "Martin'); DROP (x)" })
    assert.equal(other.executed('res.partner', 'search_read').length, 0)
  })

  it('crée l’entreprise cliente avec SIRET, pays et rang client', async () => {
    const { executed, session } = odoo((call) => {
      if (call.model === 'res.country') return [{ id: 75 }]
      if (call.model === 'res.partner' && call.action === 'create') return 1201
      return undefined
    })
    const id = await odooConnector.companies.create(session, {
      name: 'Atelier Martin',
      siret: '12345678900012',
      siren: '123456789',
      vatNumber: 'FR12123456789',
      email: 'contact@atelier-martin.fr',
      phone: null,
      addressLine1: '3 rue des Lilas',
      addressLine2: null,
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      customer: true,
    })
    assert.equal(id, '1201')
    assert.deepEqual(domainOf(executed('res.country', 'search_read')[0]!), [['code', '=', 'FR']])
    assert.deepEqual(executed('res.partner', 'create')[0]!.args[0], {
      name: 'Atelier Martin',
      is_company: true,
      email: 'contact@atelier-martin.fr',
      phone: false,
      street: '3 rue des Lilas',
      street2: false,
      zip: '69002',
      city: 'Lyon',
      customer_rank: 1,
      country_id: 75,
      siret: '12345678900012',
      company_registry: '12345678900012',
      vat: 'FR12123456789',
    })
  })

  it('un numéro de TVA refusé par Odoo n’empêche pas de créer l’entreprise', async () => {
    let attempts = 0
    const { executed, session } = odoo((call) => {
      if (call.model === 'res.partner' && call.action === 'create') {
        attempts += 1
        return attempts === 1 ? new RpcFailure('odoo.exceptions.ValidationError', 'The VAT number [FR00] does not seem to be valid.') : 1202
      }
      return undefined
    })
    const input = { name: 'Studio Nord', siret: null, siren: null, vatNumber: 'FR00', email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null, country: 'FR', customer: false }
    assert.equal(await odooConnector.companies.create(session, input), '1202')
    const creations = executed('res.partner', 'create')
    assert.equal((creations[1]!.args[0] as Record<string, unknown>).vat, undefined)
    assert.equal((creations[1]!.args[0] as Record<string, unknown>).customer_rank, 0)
  })

  it('cherche et crée le contact sous l’entreprise', async () => {
    const { executed, session } = odoo((call) => (call.model === 'res.partner' && call.action === 'create' ? 1300 : undefined))
    assert.equal(await odooConnector.contacts.find(session, '42', 'Camille@Exemple.fr'), undefined)
    assert.deepEqual(domainOf(executed('res.partner', 'search_read')[0]!), [
      ['parent_id', '=', 42],
      ['email', '=ilike', 'Camille@Exemple.fr'],
    ])
    assert.equal(await odooConnector.contacts.create(session, '42', { firstName: 'Camille', lastName: 'Dupont', email: 'camille@exemple.fr', phone: null }), '1300')
    assert.deepEqual(executed('res.partner', 'create')[0]!.args[0], {
      name: 'Camille Dupont',
      parent_id: 42,
      type: 'contact',
      is_company: false,
      email: 'camille@exemple.fr',
      phone: false,
    })
  })

  it('retrouve un produit par sa référence, sans casse, avec prix et TVA', async () => {
    const { executed, session } = odoo((call) => {
      if (call.model === 'product.product') return [{ id: 501, list_price: 45.5, taxes_id: [11] }]
      if (call.model === 'account.tax' && call.action === 'read') return [{ id: 11, amount: 20, amount_type: 'percent' }]
      return undefined
    })
    assert.deepEqual(await odooConnector.products.find(session, 'tarif.salle.heure'), { id: '501', priceCents: 4550, vatRateBp: 2000 })
    assert.deepEqual(domainOf(executed('product.product', 'search_read')[0]!), [['default_code', '=ilike', 'tarif.salle.heure']])
  })
})

describe('connecteur Odoo : devis', () => {
  it('crée le sale.order : lignes, montants exacts, taxe au bon taux, ligne libre sur le service générique', async () => {
    const { calls, executed, session } = odoo((call) => {
      if (call.model === 'account.tax') {
        const rate = (domainOf(call) as unknown[][]).find((condition) => condition[0] === 'amount')![2]
        return rate === 20 ? [{ id: 11 }] : []
      }
      if (call.model === 'product.product' && call.action === 'search_read') return []
      if (call.model === 'product.product' && call.action === 'create') return 900
      if (call.model === 'sale.order' && call.action === 'create') return 77
      if (call.model === 'sale.order' && call.action === 'search_read') return [{ id: 77, name: 'S00042' }]
      return undefined
    })
    const ref = await odooConnector.quotes!.create(session, document())
    assert.deepEqual(ref, { id: '77', ref: 'S00042' })

    const taxSearch = executed('account.tax', 'search_read')[0]!
    assert.deepEqual(domainOf(taxSearch), [
      ['type_tax_use', '=', 'sale'],
      ['amount_type', '=', 'percent'],
      ['amount', '=', 20],
      ['price_include', '=', false],
    ])
    assert.deepEqual(domainOf(executed('account.tax', 'search_read')[1]!)[2], ['amount', '=', 5.5])

    const generic = executed('product.product', 'create')[0]!.args[0] as Record<string, unknown>
    assert.equal(generic.default_code, ODOO_FREE_LINE_REF)
    assert.equal(generic.type, 'service')

    const order = executed('sale.order', 'create')[0]!.args[0] as Record<string, unknown>
    assert.equal(order.partner_id, 43)
    assert.equal(order.client_order_ref, 'DV-2026-0001')
    assert.equal(order.origin, 'Devis DV-2026-0001 — Salle Mont-Blanc')
    assert.equal(order.date_order, '2026-12-01 12:00:00')
    assert.equal(order.validity_date, '2026-12-31')
    assert.equal(order.note, '<p>Le 4 décembre, de 9 h à 12 h.</p>')
    assert.deepEqual(order.order_line, [
      [0, 0, { name: 'Salle Mont-Blanc\nDemi-journée', price_unit: 12.5, discount: 10, product_id: 501, product_uom_qty: 3, tax_id: [[6, 0, [11]]] }],
      [0, 0, { name: 'Remise — Salle Mont-Blanc', price_unit: -5, discount: 0, product_id: 900, product_uom_qty: 1, tax_id: [[6, 0, []]] }],
    ])

    const note = executed('sale.order', 'message_post')[0]!
    assert.deepEqual(note.args, [[77]])
    assert.equal(note.kwargs.subtype_xmlid, 'mail.mt_note')
    assert.match(String(note.kwargs.body), /^Devis DV-2026-0001 créé par le site du centre\.\nTVA à 5\.5 % introuvable dans Odoo/)
    assert.ok(!calls.some((call) => call.action === 'action_confirm'))
  })

  it('retrouve le devis par la référence du site : un envoi rejoué ne crée rien', async () => {
    const { executed, session } = odoo((call) => (call.model === 'sale.order' ? [{ id: 77, name: 'S00042' }] : undefined))
    assert.deepEqual(await odooConnector.quotes!.find(session, 'DV-2026-0001'), { id: '77', ref: 'S00042' })
    assert.deepEqual(domainOf(executed('sale.order', 'search_read')[0]!), [['client_order_ref', '=', 'DV-2026-0001']])
    assert.equal(await odooConnector.quotes!.find(odoo().session, 'DV-2026-0002'), undefined)
  })

  it('lit l’issue sur state : envoyé en attente, confirmé accepté, annulé refusé, absent introuvable', async () => {
    for (const [state, expected] of [
      ['draft', 'open'],
      ['sent', 'open'],
      ['sale', 'accepted'],
      ['done', 'accepted'],
      ['cancel', 'refused'],
    ] as const) {
      const { session } = odoo((call) => (call.model === 'sale.order' ? [{ id: 77, state }] : undefined))
      assert.equal(await odooConnector.quotes!.outcome(session, '77'), expected)
    }
    assert.equal(await odooConnector.quotes!.outcome(odoo().session, '77'), 'missing')
  })

  it('reporte un refus : annulation sans l’assistant de courriel, puis note interne', async () => {
    const { calls, executed, session } = odoo((call) => {
      if (call.model === 'sale.order' && call.action === 'search_read') return [{ id: 77, state: 'sent' }]
      if (call.action === 'action_cancel') return true
      return undefined
    })
    await odooConnector.quotes!.close!(session, '77', false, 'Refusé dans l’espace client par Camille Dupont le 01/12/2026.')
    const cancel = executed('sale.order', 'action_cancel')[0]!
    assert.deepEqual(cancel.args, [[77]])
    assert.deepEqual(cancel.kwargs, { context: { disable_cancel_warning: true } })
    assert.match(String(executed('sale.order', 'message_post')[0]!.kwargs.body), /Refusé dans l’espace client/)
    assert.ok(!calls.some((call) => call.action === 'action_confirm'))
  })

  it('reporte une acceptation par action_confirm ; un devis déjà clos ne bouge pas', async () => {
    const open = odoo((call) => {
      if (call.model === 'sale.order' && call.action === 'search_read') return [{ id: 77, state: 'draft' }]
      if (call.action === 'action_confirm') return true
      return undefined
    })
    await odooConnector.quotes!.close!(open.session, '77', true, 'Accepté.')
    assert.equal(open.executed('sale.order', 'action_confirm').length, 1)

    const closed = odoo((call) => (call.model === 'sale.order' && call.action === 'search_read' ? [{ id: 77, state: 'sale' }] : undefined))
    await odooConnector.quotes!.close!(closed.session, '77', false, 'Refusé.')
    assert.equal(closed.calls.filter((call) => call.action === 'action_cancel' || call.action === 'message_post').length, 0)
  })
})

describe('connecteur Odoo : factures brouillon', () => {
  it('crée l’account.move brouillon, ligne libre sans produit, et ne la valide jamais', async () => {
    const { calls, executed, session } = odoo((call) => {
      if (call.model === 'account.tax') return [{ id: 11 }]
      if (call.model === 'account.move' && call.action === 'create') return 3100
      if (call.model === 'account.move' && call.action === 'search_read') return [{ id: 3100, name: '/' }]
      return undefined
    })
    const input = document({ reference: 'CO-2026-11-0007', contactId: null, title: 'Consommations de novembre 2026', validUntil: null, publicNote: null })
    assert.deepEqual(await odooConnector.invoices!.createDraft(session, input), { id: '3100', ref: null })
    const move = executed('account.move', 'create')[0]!.args[0] as Record<string, unknown>
    assert.equal(move.move_type, 'out_invoice')
    assert.equal(move.partner_id, 42)
    assert.equal(move.ref, 'CO-2026-11-0007')
    assert.equal(move.invoice_date, '2026-12-01')
    assert.equal(move.state, undefined)
    assert.deepEqual(move.invoice_line_ids, [
      [0, 0, { name: 'Salle Mont-Blanc\nDemi-journée', price_unit: 12.5, discount: 10, product_id: 501, quantity: 3, tax_ids: [[6, 0, [11]]] }],
      [0, 0, { name: 'Remise — Salle Mont-Blanc', price_unit: -5, discount: 0, quantity: 1, tax_ids: [[6, 0, [11]]] }],
    ])
    assert.ok(!calls.some((call) => call.action === 'action_post'))
    // Pas de service générique pour une facture : Odoo accepte une ligne sans produit.
    assert.equal(executed('product.product', 'create').length, 0)
  })

  it('retrouve la facture par sa référence, parmi les factures clients seulement', async () => {
    const { executed, session } = odoo((call) => (call.model === 'account.move' ? [{ id: 3100, name: 'FAC/2026/00012' }] : undefined))
    assert.deepEqual(await odooConnector.invoices!.find(session, 'CO-2026-11-0007'), { id: '3100', ref: 'FAC/2026/00012' })
    assert.deepEqual(domainOf(executed('account.move', 'search_read')[0]!), [
      ['move_type', '=', 'out_invoice'],
      ['ref', '=', 'CO-2026-11-0007'],
    ])
  })
})

describe('connecteur Odoo : lecture', () => {
  const company = (id: number, extra: Record<string, unknown> = {}) => ({
    id,
    name: `Entreprise ${id}`,
    ref: false,
    vat: 'FR12123456789',
    email: 'contact@exemple.fr',
    phone: '04 00 00 00 00',
    street: '3 rue des Lilas',
    street2: false,
    zip: '69002',
    city: 'Lyon',
    country_code: 'FR',
    active: true,
    customer_rank: 2,
    siret: false,
    company_registry: '123 456 789 00012',
    ...extra,
  })

  it('rend une page de tiers que readThirdParty accepte, contacts compris', async () => {
    const { executed, session } = odoo((call) => {
      if (call.model !== 'res.partner' || call.action !== 'search_read') return undefined
      if ((domainOf(call)[0] as unknown[])[0] === 'is_company') {
        return [company(412), company(413, { customer_rank: 0, company_registry: false, siret: '987654321', active: false, email: 'pas une adresse' })]
      }
      return [
        { id: 88, name: 'Camille Dupont', function: 'Gérante', email: 'camille@exemple.fr', phone: false, type: 'invoice', parent_id: [412, 'Entreprise 412'] },
        { id: 89, name: false, function: false, email: false, phone: false, type: 'contact', parent_id: [412, 'Entreprise 412'] },
      ]
    })
    const page = await odooConnector.pull.third_parties!(session, { since: null, page: null })
    assert.equal(page.next, null)
    assert.equal(page.items.length, 2)

    const first = readThirdParty(page.items[0])
    assert.ok(first.ok && !first.value.removed)
    assert.equal(first.value.crmId, '412')
    assert.equal(first.value.fields.status, 'active')
    assert.equal(first.value.fields.siret, '12345678900012')
    assert.equal(first.value.fields.country, 'FR')
    assert.deepEqual(
      first.value.contacts?.map((contact) => [contact.crmId, contact.fullName, contact.isBilling]),
      [['88', 'Camille Dupont', true]],
    )

    const second = readThirdParty(page.items[1])
    assert.ok(second.ok && !second.value.removed)
    assert.equal(second.value.fields.status, 'inactive')
    assert.equal(second.value.siren, '987654321')
    assert.equal(second.value.warnings.length, 1)

    const [companies, children] = executed('res.partner', 'search_read')
    assert.deepEqual(companies!.kwargs.context, { active_test: false })
    assert.equal(companies!.kwargs.limit, 100)
    assert.equal(companies!.kwargs.order, 'id asc')
    assert.ok((companies!.kwargs.fields as string[]).includes('siret'))
    assert.deepEqual(domainOf(children!)[0], ['parent_id', 'in', [412, 413]])
  })

  it('pagine par décalage de 100, et ne lit que ce qui a changé depuis', async () => {
    const full = Array.from({ length: 100 }, (_, index) => company(1000 + index))
    const { executed, session } = odoo((call) =>
      call.model === 'res.partner' && call.action === 'search_read' && (domainOf(call)[0] as unknown[])[0] === 'is_company' ? full : undefined,
    )
    const since = new Date('2026-11-30T23:45:00.000Z')
    const page = await odooConnector.pull.third_parties!(session, { since, page: '100' })
    assert.equal(page.items.length, 100)
    assert.equal(page.next, '200')
    const read = executed('res.partner', 'search_read')[0]!
    assert.equal(read.kwargs.offset, 100)
    assert.deepEqual(domainOf(read), [
      ['is_company', '=', true],
      '|',
      ['write_date', '>', '2026-11-30 23:45:00'],
      ['child_ids.write_date', '>', '2026-11-30 23:45:00'],
    ])
    await assert.rejects(odooConnector.pull.third_parties!(session, { since: null, page: 'abc' }), CrmApiError)
  })

  it('lit les produits avec référence, prix en centimes et TVA, services et archivés', async () => {
    const { executed, session } = odoo((call) => {
      if (call.model === 'product.product' && call.action === 'search_read') {
        return [
          { id: 501, default_code: 'tarif.salle.heure', name: 'Salle — heure', description_sale: false, list_price: 45.5, taxes_id: [11], type: 'service', sale_ok: true, active: true },
          { id: 502, default_code: 'cafe', name: 'Café', description_sale: 'Dosette', list_price: 1.2, taxes_id: [12], type: 'consu', sale_ok: true, active: false },
        ]
      }
      if (call.model === 'account.tax') return [{ id: 11, amount: 20, amount_type: 'percent' }, { id: 12, amount: 5.5, amount_type: 'percent' }]
      return undefined
    })
    const page = await odooConnector.pull.products!(session, { since: null, page: null })
    assert.deepEqual(page.items[0], {
      crmId: '501',
      ref: 'tarif.salle.heure',
      label: 'Salle — heure',
      description: null,
      priceCents: 4550,
      vatRateBp: 2000,
      isService: true,
      monthly: false,
      active: true,
      removed: false,
    })
    assert.equal(page.items[1]!.vatRateBp, 550)
    assert.equal(page.items[1]!.priceCents, 120)
    assert.equal(page.items[1]!.removed, true)
    assert.deepEqual(domainOf(executed('product.product', 'search_read')[0]!), [
      ['default_code', '!=', false],
      ['default_code', '!=', ODOO_FREE_LINE_REF],
    ])
  })

  it('lit les factures émises en corps que readCrmInvoice accepte', async () => {
    const { executed, session } = odoo((call) =>
      call.model === 'account.move'
        ? [
            {
              id: 1834,
              name: 'FAC/2026/00042',
              move_type: 'out_invoice',
              state: 'posted',
              payment_state: 'partial',
              invoice_date: '2026-11-30',
              invoice_date_due: '2026-12-30',
              amount_untaxed: 120,
              amount_total: 144,
              amount_residual: 44,
              currency_id: [1, 'EUR'],
              commercial_partner_id: [412, 'Entreprise 412'],
              access_url: '/my/invoices/1834',
              access_token: 'abc-123',
            },
            { id: 1835, name: 'RFAC/2026/00003', move_type: 'out_refund', state: 'posted', payment_state: 'paid', invoice_date: '2026-11-30', invoice_date_due: false, amount_untaxed: 10, amount_total: 12, amount_residual: 0, currency_id: [1, 'EUR'], commercial_partner_id: [412, 'x'], access_url: '/my/invoices/1835', access_token: false },
            { id: 1836, name: '/', move_type: 'out_invoice', state: 'draft', payment_state: 'not_paid' },
          ]
        : undefined,
    )
    const page = await odooConnector.pull.invoices!(session, { since: new Date('2026-11-30T00:00:00Z'), page: null })
    const [invoice, refund, draft] = page.items.map((item) => readCrmInvoice(item))
    assert.ok(invoice!.ok && !invoice!.value.removed)
    assert.equal(invoice!.value.thirdPartyCrmId, '412')
    assert.equal(invoice!.value.fields.totalExclTaxCents, 12000)
    assert.equal(invoice!.value.fields.totalInclTaxCents, 14400)
    assert.equal(invoice!.value.fields.amountDueCents, 4400)
    assert.equal(invoice!.value.fields.status, 'unpaid')
    assert.equal(invoice!.value.fields.pdfUrl, 'https://centre.odoo.com/my/invoices/1834?access_token=abc-123&report_type=pdf&download=true')
    assert.ok(refund!.ok && !refund!.value.removed)
    assert.equal(refund!.value.fields.kind, 'credit_note')
    assert.equal(refund!.value.fields.status, 'paid')
    assert.equal(refund!.value.fields.pdfUrl, null)
    assert.ok(draft!.ok && draft!.value.removed)
    assert.deepEqual(domainOf(executed('account.move', 'search_read')[0]!), [
      ['move_type', 'in', ['out_invoice', 'out_refund']],
      ['write_date', '>', '2026-11-30 00:00:00'],
    ])
  })

  it('n’a pas de flux Contrats : Odoo n’en a pas de modèle standard', () => {
    assert.equal(odooConnector.pull.contracts, undefined)
    assert.ok(odooConnector.limits.some((limit) => limit.startsWith('Contrats')))
  })
})
