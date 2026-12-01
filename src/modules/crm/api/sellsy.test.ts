import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import type { CrmRequest } from '../adresse.ts'
import { readCrmInvoice } from '../factures.ts'
import { CrmApiError, type CrmApiSession, type CrmDocumentInput } from './commun.ts'
import { estimateOutcome, sellsyConnector as sellsy, subjectCarries, subjectOf } from './sellsy.ts'

/**
 * Le connecteur Sellsy (ADR 102) : ce qu'il demande à l'API v2, ce qu'il
 * comprend des réponses, et ce qu'il rend au moteur. Un double de
 * `session.request` répond selon la méthode et l'adresse.
 */

type Seen = { url: string; method: string; headers: Record<string, string>; json?: unknown; form?: Record<string, string> }
type Reply = { status: number; body?: unknown }

/** Des identifiants neufs à chaque session : le jeton gardé en mémoire ne passe pas d'un test à l'autre. */
let sessions = 0

/**
 * `routes` : motif cherché dans « MÉTHODE adresse » (le premier qui
 * correspond l'emporte), réponse ou suite de réponses (la dernière se
 * répète).
 */
function scripted(routes: [string, Reply | Reply[]][]) {
  const seen: Seen[] = []
  const used = new Map<string, number>()
  const request: CrmRequest = async ({ url, method, headers, json, form }) => {
    seen.push({ url, method, headers, json, form })
    const route = routes.find(([pattern]) => `${method} ${decodeURIComponent(url)}`.includes(pattern))
    let reply: Reply = { status: 500, body: 'rien de prévu' }
    if (route) {
      const [pattern, replies] = route
      if (Array.isArray(replies)) {
        const index = used.get(pattern) ?? 0
        used.set(pattern, index + 1)
        reply = replies[Math.min(index, replies.length - 1)]!
      } else reply = replies
    }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null)
    return { status: reply.status, text: async () => text }
  }
  sessions += 1
  const session: CrmApiSession = { credentials: { clientId: `client-${sessions}`, clientSecret: 'secret-tres-prive' }, request }
  const calls = (pattern: string) => seen.filter((call) => `${call.method} ${decodeURIComponent(call.url)}`.includes(pattern))
  return { seen, session, calls }
}

const TOKEN: [string, Reply] = ['POST https://login.sellsy.com/oauth2/access-tokens', { status: 200, body: { token_type: 'Bearer', expires_in: 86400, access_token: 'jeton-1' } }]
const page = (data: unknown[], offset: string | number = 'WyIxIl0') => ({ status: 200, body: { data, pagination: { limit: 100, count: data.length, total: data.length, offset } } })

const TAXES: [string, Reply] = [
  'GET https://api.sellsy.com/v2/taxes',
  page([
    { id: 8, rate: 20, label: 'TVA 20 % (ancienne)', is_active: true, is_ecotax: false, is_einvoicing_compliant: false, category: 'S' },
    { id: 7, rate: 20, label: 'TVA 20 %', is_active: true, is_ecotax: false, is_einvoicing_compliant: true, category: 'S' },
    { id: 9, rate: 5.5, label: 'TVA 5,5 %', is_active: true, is_ecotax: false, is_einvoicing_compliant: true, category: 'S' },
    { id: 10, rate: 20, label: 'Désactivée', is_active: false, is_ecotax: false, is_einvoicing_compliant: true, category: 'S' },
  ]),
]

function devis(overrides: Partial<CrmDocumentInput> = {}): CrmDocumentInput {
  return {
    reference: 'DV-2026-0001',
    companyId: '501',
    contactId: '77',
    title: 'Devis DV-2026-0001 — Salle Mont-Blanc',
    issuedOn: '2026-12-01',
    validUntil: '2026-12-31',
    currency: 'EUR',
    publicNote: 'Merci de votre confiance.',
    privateNote: 'Ligne sans prix : à relire.',
    lines: [
      { label: 'Salle Mont-Blanc', description: 'Le 4 décembre, 9 h – 11 h 30', quantity: 2.5, unitPriceCents: 4500, vatRateBp: 2000, discountBp: 1000, productId: '31' },
      { label: 'Remise fidélité', description: null, quantity: 1, unitPriceCents: -1000, vatRateBp: 2000, discountBp: null, productId: null },
    ],
    ...overrides,
  }
}

describe('Sellsy : jeton', () => {
  it('demande le jeton une fois, en client_credentials, et le réemploie', async () => {
    const { session, calls } = scripted([TOKEN, ['GET https://api.sellsy.com/v2/scopes', { status: 200, body: [] }]])
    await sellsy.test(session)
    await sellsy.test(session)
    const tokens = calls('access-tokens')
    assert.equal(tokens.length, 1)
    assert.deepEqual(tokens[0]!.form, { grant_type: 'client_credentials', client_id: `client-${sessions}`, client_secret: 'secret-tres-prive' })
    const api = calls('/v2/scopes')
    assert.equal(api.length, 2)
    assert.equal(api[1]!.headers.authorization, 'Bearer jeton-1')
  })

  it('oublie le jeton refusé (401), en redemande un et rejoue l’appel une fois', async () => {
    const { session, calls } = scripted([
      [
        'POST https://login.sellsy.com',
        [
          { status: 200, body: { access_token: 'jeton-1', expires_in: 86400 } },
          { status: 200, body: { access_token: 'jeton-2', expires_in: 86400 } },
        ],
      ],
      ['GET https://api.sellsy.com/v2/scopes', [{ status: 401, body: { error: { code: 401, message: 'Access token has been revoked' } } }, { status: 200, body: [] }]],
    ])
    const outcome = await sellsy.test(session)
    assert.equal(outcome.ok, true)
    assert.equal(calls('access-tokens').length, 2)
    const api = calls('/v2/scopes')
    assert.deepEqual(
      api.map((call) => call.headers.authorization),
      ['Bearer jeton-1', 'Bearer jeton-2'],
    )
  })

  it('un second 401 n’est pas rejoué sans fin', async () => {
    const { session, calls } = scripted([TOKEN, ['GET https://api.sellsy.com/v2/scopes', { status: 401, body: { error: { message: 'revoked' } } }]])
    const outcome = await sellsy.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 401)
    assert.equal(calls('/v2/scopes').length, 2)
  })
})

describe('Sellsy : test de connexion', () => {
  it('réussit, et signale les droits qui manquent à l’accès', async () => {
    const { session } = scripted([TOKEN, ['GET https://api.sellsy.com/v2/scopes', { status: 200, body: ['companies.read', 'companies.write', 'estimates.read'] }]])
    const outcome = await sellsy.test(session)
    assert.equal(outcome.ok, true)
    assert.match(outcome.message, /n’a pas ces droits : .*contacts\.read.*invoices\.write/)
  })

  it('refuse un identifiant ou un secret faux, sans jamais répéter le secret', async () => {
    const { session, calls } = scripted([
      ['POST https://login.sellsy.com', { status: 401, body: { error: 'invalid_client', error_description: 'Client authentication failed' } }],
    ])
    const outcome = await sellsy.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 401)
    assert.match(outcome.message, /identifiant ou le secret/)
    assert.doesNotMatch(outcome.message, /secret-tres-prive/)
    assert.equal(calls('api.sellsy.com').length, 0)
  })

  it('sans identifiants, le dit sans appeler Sellsy', async () => {
    const { seen, session } = scripted([])
    const outcome = await sellsy.test({ ...session, credentials: { clientId: 'client-sans-secret' } })
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /absent/)
    assert.equal(seen.length, 0)
  })
})

describe('Sellsy : sociétés et contacts', () => {
  it('cherche par SIRET d’abord, et vérifie le SIRET rendu', async () => {
    const { session, calls } = scripted([
      TOKEN,
      ['POST https://api.sellsy.com/v2/companies/search', page([{ id: 501, name: 'Atelier Martin', legal_france: { siret: '123 456 789 00012' } }])],
    ])
    const id = await sellsy.companies.find(session, { siret: '12345678900012', siren: '123456789', email: 'contact@martin.fr', name: 'Atelier Martin' })
    assert.equal(id, '501')
    const searches = calls('/companies/search')
    assert.equal(searches.length, 1)
    assert.deepEqual(searches[0]!.json, { filters: { type: ['client', 'prospect'], siret: '12345678900012' } })
  })

  it('puis par SIREN (recherche globale, SIREN vérifié), puis par adresse, puis par nom exact', async () => {
    const { session, calls } = scripted([
      TOKEN,
      ['GET https://api.sellsy.com/v2/search', page([{ id: 'x', object: { type: 'company', id: 640 }, name: 'Martin' }])],
      [
        'POST https://api.sellsy.com/v2/companies/search',
        [
          page([]), // SIRET
          page([{ id: 640, name: 'Martin', legal_france: { siren: '999999999' } }]), // candidats du SIREN : autre SIREN
          page([]), // adresse
          page([{ id: 641, name: 'atelier martin' }]), // nom
        ],
      ],
    ])
    const id = await sellsy.companies.find(session, { siret: '12345678900012', siren: '123456789', email: 'Contact@Martin.fr', name: 'Atelier Martin' })
    assert.equal(id, '641')
    const searches = calls('/companies/search').map((call) => (call.json as { filters: Record<string, unknown> }).filters)
    assert.deepEqual(searches[1], { type: ['client', 'prospect'], id: [640] })
    assert.deepEqual(searches[2], { type: ['client', 'prospect'], email: 'contact@martin.fr' })
    assert.deepEqual(searches[3], { type: ['client', 'prospect'], name: 'Atelier Martin' })
    assert.match(decodeURIComponent(calls('/v2/search')[0]!.url), /q=123456789&type\[\]=company/)
  })

  it('ne cherche pas une valeur qui ressemble à une injection', async () => {
    const { session, calls } = scripted([TOKEN, ['POST https://api.sellsy.com/v2/companies/search', page([])]])
    assert.equal(await sellsy.companies.find(session, { siret: null, siren: null, email: null, name: 'Martin"; DROP' }), undefined)
    assert.equal(calls('api.sellsy.com').length, 0)
  })

  it('crée la société cliente avec ses identifiants légaux, puis son adresse', async () => {
    const { session, calls } = scripted([
      TOKEN,
      ['POST https://api.sellsy.com/v2/companies/501/addresses', { status: 201, body: { id: 9 } }],
      ['POST https://api.sellsy.com/v2/companies', { status: 201, body: { id: 501 } }],
    ])
    const id = await sellsy.companies.create(session, {
      name: 'Atelier Martin',
      siret: '12345678900012',
      siren: null,
      vatNumber: 'FR12123456789',
      email: 'contact@martin.fr',
      phone: '04 00 00 00 00',
      addressLine1: '3 rue des Lilas',
      addressLine2: null,
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      customer: true,
    })
    assert.equal(id, '501')
    assert.deepEqual(calls('POST https://api.sellsy.com/v2/companies')[0]!.json, {
      type: 'client',
      name: 'Atelier Martin',
      email: 'contact@martin.fr',
      phone_number: '04 00 00 00 00',
      legal_france: { siret: '12345678900012', siren: '123456789', vat: 'FR12123456789' },
    })
    assert.deepEqual(calls('/addresses')[0]!.json, {
      name: 'Siège',
      address_line_1: '3 rue des Lilas',
      postal_code: '69002',
      city: 'Lyon',
      country_code: 'FR',
      is_invoicing_address: true,
      is_delivery_address: true,
    })
  })

  it('un prospect est créé comme tel', async () => {
    const { session, calls } = scripted([TOKEN, ['POST https://api.sellsy.com/v2/companies', { status: 201, body: { id: 502 } }]])
    await sellsy.companies.create(session, {
      name: 'Studio Nord',
      siret: null,
      siren: null,
      vatNumber: null,
      email: null,
      phone: null,
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      country: 'FR',
      customer: false,
    })
    assert.deepEqual(calls('/companies')[0]!.json, { type: 'prospect', name: 'Studio Nord' })
    assert.equal(calls('/addresses').length, 0)
  })

  it('retrouve le contact de la société par son adresse, ou le crée et le rattache', async () => {
    const { session, calls } = scripted([
      TOKEN,
      ['POST https://api.sellsy.com/v2/contacts/search', page([])],
      ['POST https://api.sellsy.com/v2/companies/501/contacts/88', { status: 201, body: null }],
      ['POST https://api.sellsy.com/v2/contacts', { status: 201, body: { id: 88 } }],
    ])
    assert.equal(await sellsy.contacts.find(session, '501', 'Camille@Exemple.fr'), undefined)
    assert.deepEqual(calls('/contacts/search')[0]!.json, { filters: { companies: [501], email: 'camille@exemple.fr' } })
    const id = await sellsy.contacts.create(session, '501', { firstName: 'Camille', lastName: 'Dupont', email: 'camille@exemple.fr', phone: null })
    assert.equal(id, '88')
    assert.deepEqual(calls('POST https://api.sellsy.com/v2/contacts')[1]!.json, { last_name: 'Dupont', first_name: 'Camille', email: 'camille@exemple.fr' })
    assert.equal(calls('/companies/501/contacts/88').length, 1)
  })

  it('retrouve un produit par sa référence exacte, avec son prix HT et sa TVA', async () => {
    const { session, calls } = scripted([
      TOKEN,
      [
        'POST https://api.sellsy.com/v2/items/search',
        page([
          { id: 30, type: 'service', reference: 'tarif.salle.mont-blanc.heure.bis', reference_price_taxes_exc: '99.00', tax_id: 7 },
          { id: 31, type: 'service', reference: 'TARIF.SALLE.MONT-BLANC.HEURE', reference_price_taxes_exc: '45.000', tax_id: 9 },
        ]),
      ],
      ['GET https://api.sellsy.com/v2/taxes/9', { status: 200, body: { id: 9, rate: 5.5 } }],
    ])
    assert.deepEqual(await sellsy.products.find(session, 'tarif.salle.mont-blanc.heure'), { id: '31', priceCents: 4500, vatRateBp: 550 })
    assert.deepEqual(calls('/items/search')[0]!.json, { filters: { reference: 'tarif.salle.mont-blanc.heure', type: ['product', 'service'] } })
  })
})

describe('Sellsy : devis', () => {
  it('crée le devis brouillon : sujet, lignes, montants exacts, taxe conforme au bon taux, note interne en commentaire', async () => {
    const { session, calls } = scripted([
      TOKEN,
      TAXES,
      ['GET https://api.sellsy.com/v2/items/31', { status: 200, body: { id: 31, type: 'service' } }],
      ['POST https://api.sellsy.com/v2/estimates', { status: 201, body: { id: 900, number: 'DEV-00042', status: 'draft' } }],
      ['POST https://api.sellsy.com/v2/comments', { status: 201, body: { id: 3 } }],
    ])
    const created = await sellsy.quotes!.create(session, devis())
    assert.deepEqual(created, { id: '900', ref: 'DEV-00042' })
    assert.deepEqual(calls('POST https://api.sellsy.com/v2/estimates')[0]!.json, {
      date: '2026-12-01',
      subject: 'Devis DV-2026-0001 — Salle Mont-Blanc',
      currency: 'EUR',
      related: [{ type: 'company', id: 501 }],
      rows: [
        {
          type: 'catalog',
          related: { id: 31, type: 'service' },
          unit_amount: '45.00',
          quantity: '2.5',
          tax_id: 7,
          description: 'Salle Mont-Blanc\nLe 4 décembre, 9 h – 11 h 30',
          discount: { type: 'percent', value: '10.00' },
        },
        { type: 'single', unit_amount: '-10.00', quantity: '1', tax_id: 7, description: 'Remise fidélité' },
      ],
      note: 'Merci de votre confiance.',
      expiry_date: '2026-12-31',
      contact_id: 77,
    })
    assert.deepEqual(calls('/comments')[0]!.json, { description: 'Ligne sans prix : à relire.', related: [{ type: 'estimate', id: 900 }] })
  })

  it('refuse d’envoyer un taux que Sellsy n’a pas, avant de créer quoi que ce soit', async () => {
    const { session, calls } = scripted([TOKEN, TAXES])
    const input = devis({ lines: [{ label: 'Casier', description: null, quantity: 1, unitPriceCents: 1500, vatRateBp: 1000, discountBp: null, productId: null }] })
    await assert.rejects(sellsy.quotes!.create(session, input), (error: unknown) => error instanceof CrmApiError && /taxe active à 10 %/.test(error.message))
    assert.equal(calls('/estimates').length, 0)
  })

  it('met la référence en tête du sujet quand le titre ne la porte pas', () => {
    assert.equal(subjectOf(devis({ title: 'Salle Mont-Blanc' })), 'DV-2026-0001 — Salle Mont-Blanc')
    assert.equal(subjectCarries('Devis DV-2026-00012 — Salle', 'DV-2026-0001'), false)
    assert.equal(subjectCarries('Devis dv-2026-0001 — Salle', 'DV-2026-0001'), true)
  })

  it('retrouve le devis par la recherche globale, sujet vérifié', async () => {
    const { session, calls } = scripted([
      TOKEN,
      [
        'GET https://api.sellsy.com/v2/search',
        page([
          { id: 'a', object: { type: 'document', sub_type: 'estimate', id: 899 }, name: 'Devis DV-2026-00012' },
          { id: 'b', object: { type: 'document', sub_type: 'estimate', id: 900 }, name: 'Devis DV-2026-0001 — Salle Mont-Blanc' },
        ]),
      ],
      ['GET https://api.sellsy.com/v2/estimates/900', { status: 200, body: { id: 900, number: 'DEV-00042', subject: 'Devis DV-2026-0001 — Salle Mont-Blanc', status: 'sent' } }],
    ])
    assert.deepEqual(await sellsy.quotes!.find(session, 'DV-2026-0001'), { id: '900', ref: 'DEV-00042' })
    assert.match(decodeURIComponent(calls('/v2/search')[0]!.url), /q=DV-2026-0001&type\[\]=document\.estimate/)
    assert.equal(calls('/estimates/899').length, 0)
  })

  it('relit les derniers devis quand la recherche globale ne trouve rien (index pas encore à jour)', async () => {
    const { session, calls } = scripted([
      TOKEN,
      ['GET https://api.sellsy.com/v2/search', page([])],
      ['POST https://api.sellsy.com/v2/estimates/search', page([{ id: 901, subject: 'Autre' }, { id: 900, subject: 'Devis DV-2026-0001', number: 'DEV-00042' }])],
    ])
    assert.deepEqual(await sellsy.quotes!.find(session, 'DV-2026-0001'), { id: '900', ref: 'DEV-00042' })
    const scan = decodeURIComponent(calls('/estimates/search')[0]!.url)
    assert.match(scan, /order=id&direction=desc/)
    assert.match(scan, /field\[\]=subject/)
  })

  it('rien trouvé : le devis n’existe pas encore', async () => {
    const { session } = scripted([TOKEN, ['GET https://api.sellsy.com/v2/search', page([])], ['POST https://api.sellsy.com/v2/estimates/search', page([])]])
    assert.equal(await sellsy.quotes!.find(session, 'DV-2026-0001'), undefined)
  })

  it('lit l’issue du devis ; un devis supprimé est introuvable', async () => {
    assert.equal(estimateOutcome('accepted'), 'accepted')
    assert.equal(estimateOutcome('invoiced'), 'accepted')
    assert.equal(estimateOutcome('refused'), 'refused')
    assert.equal(estimateOutcome('cancelled'), 'refused')
    assert.equal(estimateOutcome('sent'), 'open')
    assert.equal(estimateOutcome('expired'), 'open')
    const { session } = scripted([
      TOKEN,
      ['GET https://api.sellsy.com/v2/estimates/900', { status: 200, body: { id: 900, status: 'accepted' } }],
      ['GET https://api.sellsy.com/v2/estimates/901', { status: 404, body: { error: { code: 404, message: 'Not found' } } }],
    ])
    assert.equal(await sellsy.quotes!.outcome(session, '900'), 'accepted')
    assert.equal(await sellsy.quotes!.outcome(session, '901'), 'missing')
  })

  it('reporte l’issue décidée dans l’espace client, une seule fois', async () => {
    const { session, calls } = scripted([
      TOKEN,
      ['PUT https://api.sellsy.com/v2/estimates/900/status', { status: 200, body: { id: 900, status: 'accepted' } }],
      ['GET https://api.sellsy.com/v2/estimates/900', [{ status: 200, body: { id: 900, status: 'sent' } }, { status: 200, body: { id: 900, status: 'accepted' } }]],
      ['POST https://api.sellsy.com/v2/comments', { status: 201, body: { id: 4 } }],
    ])
    await sellsy.quotes!.close!(session, '900', true, 'Accepté par Camille Dupont le 01/12/2026 à 10:12.')
    assert.deepEqual(calls('/status')[0]!.json, { status: 'accepted' })
    assert.deepEqual(calls('/comments')[0]!.json, { description: 'Accepté par Camille Dupont le 01/12/2026 à 10:12.', related: [{ type: 'estimate', id: 900 }] })
    await sellsy.quotes!.close!(session, '900', true, 'Accepté par Camille Dupont le 01/12/2026 à 10:12.')
    assert.equal(calls('/status').length, 1)
    assert.equal(calls('/comments').length, 1)
  })
})

describe('Sellsy : factures brouillon', () => {
  it('passe le prospect en client, crée la facture brouillon sans numéro et ne la valide jamais', async () => {
    const { session, calls } = scripted([
      TOKEN,
      TAXES,
      ['GET https://api.sellsy.com/v2/companies/501', { status: 200, body: { id: 501, type: 'prospect' } }],
      ['POST https://api.sellsy.com/v2/companies/501/convert', { status: 200, body: { id: 501, type: 'client' } }],
      ['POST https://api.sellsy.com/v2/invoices', { status: 201, body: { id: 1834, number: 'BROUILLON-12', status: 'draft' } }],
    ])
    const input = devis({
      reference: 'CONSO-2026-11-0007',
      title: 'Consommations de novembre 2026',
      validUntil: null,
      privateNote: null,
      lines: [{ label: 'Scan de courrier', description: null, quantity: 12, unitPriceCents: 150, vatRateBp: 2000, discountBp: null, productId: null }],
    })
    assert.deepEqual(await sellsy.invoices!.createDraft(session, input), { id: '1834', ref: null })
    assert.deepEqual(calls('/convert')[0]!.json, { target: 'client', also_enable_custom_fields_on_target: { mode: 'none' } })
    const body = calls('POST https://api.sellsy.com/v2/invoices')[0]!.json as Record<string, unknown>
    assert.equal(body.subject, 'CONSO-2026-11-0007 — Consommations de novembre 2026')
    assert.deepEqual(body.related, [
      { type: 'company', id: 501 },
      { type: 'contact', id: 77 },
    ])
    assert.deepEqual(body.rows, [{ type: 'single', unit_amount: '1.50', quantity: '12', tax_id: 7, description: 'Scan de courrier' }])
    assert.equal('number' in body, false)
    assert.equal('status' in body, false)
    assert.equal(calls('/validate').length, 0)
    assert.equal(calls('/comments').length, 0)
  })

  it('signale une facture que Sellsy n’aurait pas laissée en brouillon', async () => {
    const { session } = scripted([
      TOKEN,
      TAXES,
      ['GET https://api.sellsy.com/v2/companies/501', { status: 200, body: { id: 501, type: 'client' } }],
      ['POST https://api.sellsy.com/v2/invoices', { status: 201, body: { id: 1835, number: 'FA-0042', status: 'due' } }],
    ])
    const input = devis({ lines: [{ label: 'Scan', description: null, quantity: 1, unitPriceCents: 150, vatRateBp: 2000, discountBp: null, productId: null }] })
    await assert.rejects(sellsy.invoices!.createDraft(session, input), /au lieu de brouillon/)
  })

  it('retrouve la facture par la référence du site ; un brouillon n’a pas encore de numéro', async () => {
    const { session } = scripted([
      TOKEN,
      ['GET https://api.sellsy.com/v2/search', page([{ id: 'c', object: { type: 'document', sub_type: 'invoice', id: 1834 }, name: 'CONSO-2026-11-0007 — Consommations' }])],
      ['GET https://api.sellsy.com/v2/invoices/1834', { status: 200, body: { id: 1834, number: 'BROUILLON-12', status: 'draft', subject: 'CONSO-2026-11-0007 — Consommations' } }],
    ])
    assert.deepEqual(await sellsy.invoices!.find(session, 'CONSO-2026-11-0007'), { id: '1834', ref: null })
  })
})

describe('Sellsy : lectures', () => {
  it('rend une page de sociétés que le lecteur des tiers accepte, avec leurs contacts', async () => {
    const since = new Date('2026-11-30T10:00:00.000Z')
    const { session, calls } = scripted([
      TOKEN,
      [
        'POST https://api.sellsy.com/v2/companies/search',
        page([
          {
            id: 412,
            type: 'client',
            name: 'Atelier Martin',
            reference: 'CLI-0042',
            email: 'contact@atelier-martin.exemple.fr',
            phone_number: '04 00 00 00 00',
            legal_france: { siret: '123 456 789 00012', siren: '123456789', vat: 'FR 12 123456789', company_type: 'SARL' },
            invoicing_contact_id: 88,
            is_archived: false,
            _embed: { invoicing_address: { address_line_1: '3 rue des Lilas', postal_code: '69002', city: 'Lyon', country_code: 'fr' } },
          },
          { id: 413, type: 'prospect', name: 'Studio Nord', legal_france: { siret: '12' }, is_archived: true },
        ]),
      ],
      [
        'POST https://api.sellsy.com/v2/contacts/search',
        page([
          { id: 88, first_name: 'Camille', last_name: 'Dupont', position: 'Gérante', email: 'camille@exemple.fr', _embed: { company: [{ id: 412 }] } },
          { id: 89, first_name: '', last_name: 'Bernard', email: 'pas-une-adresse', _embed: { company: [{ id: 412 }, { id: 999 }] } },
        ]),
      ],
    ])
    const result = await sellsy.pull.third_parties!(session, { since, page: null })
    assert.equal(result.next, null)
    assert.deepEqual(calls('/companies/search')[0]!.json, { filters: { type: ['client', 'prospect'], updated_at: { start: '2026-11-30T10:00:00.000Z' } } })
    assert.match(decodeURIComponent(calls('/companies/search')[0]!.url), /limit=100&order=id&direction=asc&embed\[\]=invoicing_address/)
    assert.deepEqual(calls('/contacts/search')[0]!.json, { filters: { companies: [412, 413] } })

    const [martin, nord] = result.items
    const read = readThirdParty(martin)
    assert.equal(read.ok, true, read.ok ? '' : read.message)
    assert.deepEqual(martin, {
      dolibarrId: '412',
      reference: 'CLI-0042',
      statut: 'client',
      nom: 'Atelier Martin',
      formeJuridique: 'SARL',
      siret: '12345678900012',
      siren: null,
      numeroTva: 'FR 12 123456789',
      email: 'contact@atelier-martin.exemple.fr',
      telephone: '04 00 00 00 00',
      adresse: { ligne1: '3 rue des Lilas', ligne2: null, codePostal: '69002', ville: 'Lyon', pays: 'FR' },
      contacts: [
        { dolibarrId: '88', nom: 'Camille Dupont', fonction: 'Gérante', email: 'camille@exemple.fr', telephone: null, facturation: true },
        { dolibarrId: '89', nom: 'Bernard', fonction: null, email: 'pas-une-adresse', telephone: null, facturation: false },
      ],
    })
    // Un SIRET illisible est laissé vide plutôt que de faire refuser toute la fiche.
    assert.equal(nord!.statut, 'ferme')
    assert.equal(nord!.siret, null)
    assert.equal(readThirdParty(nord).ok, true)
  })

  it('pagine par le curseur de Sellsy tant que la page est pleine', async () => {
    const companies = Array.from({ length: 100 }, (_, index) => ({ id: index + 1, type: 'client', name: `Société ${index + 1}` }))
    const { session, calls } = scripted([
      TOKEN,
      ['POST https://api.sellsy.com/v2/companies/search', [page(companies, 'WyIxMDAiXQ'), page([{ id: 101, type: 'client', name: 'Dernière' }], 'WyIxMDEiXQ')]],
      ['POST https://api.sellsy.com/v2/contacts/search', page([])],
    ])
    const first = await sellsy.pull.third_parties!(session, { since: null, page: null })
    assert.equal(first.items.length, 100)
    assert.equal(first.next, 'WyIxMDAiXQ')
    const second = await sellsy.pull.third_parties!(session, { since: null, page: first.next })
    assert.equal(second.items.length, 1)
    assert.equal(second.next, null)
    assert.match(calls('/companies/search')[1]!.url, /offset=WyIxMDAiXQ/)
    assert.deepEqual(calls('/companies/search')[1]!.json, { filters: { type: ['client', 'prospect'] } })
  })

  it('rend les factures émises au format que le site relit, et écarte celles d’un particulier', async () => {
    const { session, calls } = scripted([
      TOKEN,
      [
        'POST https://api.sellsy.com/v2/invoices/search',
        page([
          {
            id: 1834,
            number: 'FA2611-0042',
            status: 'late',
            date: '2026-11-30',
            due_date: '2026-12-30',
            currency: 'EUR',
            amounts: { total_excl_tax: '120.00', total_incl_tax: '144.00', total_remaining_due_incl_tax: '44.00' },
            related: [{ type: 'company', id: 412 }, { type: 'contact', id: 88 }],
            public_link: { enabled: true, url: 'https://app.sellsy.com/public/facture-1834' },
            pdf_link: 'https://file.sellsy.com/facture-1834.pdf',
          },
          { id: 1835, number: 'FA2611-0043', status: 'paid', date: '2026-11-30', amounts: { total_excl_tax: '10', total_incl_tax: '12' }, related: [{ type: 'individual', id: 5 }] },
          { id: 1836, number: 'FA2611-0044', status: 'paid', date: '2026-11-30', due_date: '2026-11-30', amounts: { total_excl_tax: '10.005', total_incl_tax: '12.01', total_remaining_due_incl_tax: '0.00' }, related: [{ type: 'company', id: 412 }], pdf_link: 'http://non-securise.exemple.fr/a.pdf' },
        ]),
      ],
    ])
    const result = await sellsy.pull.invoices!(session, { since: new Date('2026-11-01T00:00:00Z'), page: null })
    assert.deepEqual((calls('/invoices/search')[0]!.json as { filters: unknown }).filters, {
      status: ['due', 'payinprogress', 'paid', 'late', 'cancelled'],
      updated: { start: '2026-11-01T00:00:00.000Z' },
    })
    assert.equal(result.items.length, 2)
    assert.equal(result.skipped!.length, 1)
    assert.match(result.skipped![0]!, /particulier/)
    const [late, paid] = result.items
    assert.deepEqual(late, {
      dolibarrId: '1834',
      tiersDolibarrId: '412',
      numero: 'FA2611-0042',
      type: 'facture',
      statut: 'a_payer',
      date: '2026-11-30',
      echeance: '2026-12-30',
      montantHtCentimes: 12000,
      montantTtcCentimes: 14400,
      resteAPayerCentimes: 4400,
      devise: 'EUR',
      pdf: 'https://app.sellsy.com/public/facture-1834',
    })
    const read = readCrmInvoice(late)
    assert.equal(read.ok, true, read.ok ? '' : read.message)
    assert.equal(paid!.statut, 'payee')
    assert.equal(paid!.montantHtCentimes, 1001)
    assert.equal(paid!.resteAPayerCentimes, null)
    assert.equal(paid!.pdf, null)
    assert.equal(readCrmInvoice(paid).ok, true)
  })

  it('rend le catalogue : prix HT en centimes, TVA, forfait mensuel par l’unité, archivés retirés', async () => {
    const { session } = scripted([
      TOKEN,
      TAXES,
      [
        'POST https://api.sellsy.com/v2/items/search',
        page([
          { id: 31, type: 'service', reference: 'tarif.bureau.b12.mois', name: 'Bureau B12', reference_price_taxes_exc: '450.00', tax_id: 7, unit_id: 4, is_archived: false },
          { id: 32, type: 'product', reference: 'cafe', name: 'Café', reference_price_taxes_exc: '1.2', tax_id: 9, unit_id: 1, is_archived: true },
          { id: 33, type: 'service', reference: '', name: 'Sans référence' },
        ]),
      ],
      ['GET https://api.sellsy.com/v2/units', page([{ id: 4, label: 'Mois', parameters: { code: 'MON' } }, { id: 1, label: 'Unité', parameters: { code: 'C62' } }])],
    ])
    const result = await sellsy.pull.products!(session, { since: null, page: null })
    assert.deepEqual(result.items, [
      { crmId: '31', ref: 'tarif.bureau.b12.mois', label: 'Bureau B12', description: null, priceCents: 45000, vatRateBp: 2000, isService: true, monthly: true, active: true, removed: false },
      { crmId: '32', ref: 'cafe', label: 'Café', description: null, priceCents: 120, vatRateBp: 550, isService: false, monthly: false, active: false, removed: true },
    ])
    assert.equal(result.skipped!.length, 1)
  })

  it('ne lit pas de contrats : Sellsy n’en a pas, et le dit', () => {
    assert.equal(sellsy.pull.contracts, undefined)
    assert.ok(sellsy.limits.some((limit) => /contrat/.test(limit)))
  })
})
