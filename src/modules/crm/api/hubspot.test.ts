import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import { readCrmInvoice } from '../factures.ts'
import type { CrmRequest } from '../adresse.ts'
import { CrmApiError, type CrmApiSession, type CrmDocumentInput, type CrmLineInput } from './commun.ts'
import { dealName, foldNegativeLines, hubspotConnector as hubspot } from './hubspot.ts'

/**
 * Le connecteur HubSpot (ADR 102) : ce qu'il demande à l'API CRM v3, ce qu'il
 * comprend des réponses (formes tirées de la documentation de HubSpot), et ce
 * qu'il refuse d'envoyer.
 */

// Le corps envoyé, relu librement par les assertions.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Seen = { url: string; method: string; headers: Record<string, string>; json?: any }
type SentAssociation = { to: { id: string }; types: { associationTypeId: number }[] }
type Reply = { status: number; body?: unknown }

/**
 * Un double de `session.request` : chaque appel prend la première réponse dont
 * le motif est dans « MÉTHODE adresse » ; une liste de réponses se consomme
 * dans l'ordre (la dernière reste).
 */
function scripted(replies: Record<string, Reply | Reply[]>, credentials: Record<string, string> = {}) {
  const seen: Seen[] = []
  const queues = new Map(Object.entries(replies).map(([key, value]) => [key, Array.isArray(value) ? [...value] : [value]]))
  const request: CrmRequest = async ({ url, method, headers, json }) => {
    seen.push({ url, method, headers, json })
    const key = [...queues.keys()].find((pattern) => `${method} ${url}`.includes(pattern))
    const queue = key ? queues.get(key)! : undefined
    const reply = (queue && (queue.length > 1 ? queue.shift() : queue[0])) || { status: 500, body: 'rien de prévu' }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null)
    return { status: reply.status, text: async () => text }
  }
  const session: CrmApiSession = { credentials: { accessToken: 'pat-eu1-secret', ...credentials }, request }
  return { seen, session }
}

const PIPELINE = {
  id: 'default',
  label: 'Pipeline des ventes',
  displayOrder: 0,
  stages: [
    { id: 'closedwon', label: 'Gagnée', displayOrder: 5, metadata: { isClosed: 'true', probability: '1.0' } },
    { id: 'appointmentscheduled', label: 'Rendez-vous', displayOrder: 0, metadata: { isClosed: 'false', probability: '0.2' } },
    { id: 'contractsent', label: 'Devis envoyé', displayOrder: 1, metadata: { isClosed: 'false', probability: '0.9' } },
    { id: '1234567', label: 'Perdue', displayOrder: 6, metadata: { isClosed: 'true', probability: '0.0' } },
  ],
}

const line = (overrides: Partial<CrmLineInput> = {}): CrmLineInput => ({
  label: 'Salle Mont-Blanc — demi-journée',
  description: null,
  quantity: 2,
  unitPriceCents: 12_050,
  vatRateBp: 2000,
  discountBp: null,
  productId: null,
  ...overrides,
})

const doc = (overrides: Partial<CrmDocumentInput> = {}): CrmDocumentInput => ({
  reference: 'DV-2026-0001',
  companyId: '9001',
  contactId: '501',
  title: 'Devis DV-2026-0001 — Salle Mont-Blanc',
  issuedOn: '2026-12-01',
  validUntil: '2026-12-31',
  currency: 'EUR',
  publicNote: 'Café compris.',
  privateNote: 'Tarif négocié.',
  lines: [line(), line({ label: 'Vidéoprojecteur', quantity: 1, unitPriceCents: 3_333, discountBp: 1000, productId: '77' })],
  ...overrides,
})

describe('connecteur HubSpot — connexion', () => {
  it('éprouve la clé par la lecture du compte et du pipeline, et dit où le compte est hébergé', async () => {
    const { seen, session } = scripted({
      '/account-info/v3/details': { status: 200, body: { portalId: 1234567, dataHostingLocation: 'eu1', timeZone: 'Europe/Paris' } },
      '/crm/v3/pipelines/deals/default': { status: 200, body: PIPELINE },
    })
    const outcome = await hubspot.test(session)
    assert.equal(outcome.ok, true)
    assert.match(outcome.message, /compte 1234567, hébergé en Europe \(eu1\)/)
    assert.equal(seen[0]!.headers.authorization, 'Bearer pat-eu1-secret')
    assert.equal(seen[0]!.url, 'https://api.hubapi.com/account-info/v3/details')
    assert.ok(!outcome.message.includes('pat-eu1-secret'))
  })

  it('une clé refusée (401) le dit, sans la répéter', async () => {
    const { session } = scripted({
      '/account-info/v3/details': { status: 401, body: { status: 'error', message: 'Authentication credentials not found.', category: 'INVALID_AUTHENTICATION' } },
    })
    const outcome = await hubspot.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 401)
    assert.match(outcome.message, /refuse la clé \(401\)/)
    assert.ok(!outcome.message.includes('pat-eu1-secret'))
  })

  it('un pipeline inconnu ou une clé sans droit sur les transactions échoue lisiblement', async () => {
    const { session } = scripted(
      {
        '/account-info/v3/details': { status: 200, body: { portalId: 1, dataHostingLocation: 'na1' } },
        '/crm/v3/pipelines/deals/': { status: 404, body: { status: 'error', message: 'Not found' } },
      },
      { pipelineId: '999' },
    )
    const outcome = await hubspot.test(session)
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /pipeline de transactions « 999 » n’existe pas/)
  })

  it('sans clé, rien ne part', async () => {
    const { seen, session } = scripted({})
    const outcome = await hubspot.test({ ...session, credentials: {} })
    assert.equal(outcome.ok, false)
    assert.equal(seen.length, 0)
  })
})

describe('connecteur HubSpot — entreprises et contacts', () => {
  it('cherche par SIRET (propriété réglée), puis domaine, puis nom exact, et s’arrête au premier trouvé', async () => {
    const { seen, session } = scripted(
      {
        'companies/search': [
          { status: 200, body: { total: 0, results: [] } },
          { status: 200, body: { total: 0, results: [] } },
          { status: 200, body: { total: 0, results: [] } },
          { status: 200, body: { total: 1, results: [{ id: '9001', properties: { name: 'Atelier  Martin' }, archived: false }] } },
        ],
      },
      { siretProperty: 'siret' },
    )
    const id = await hubspot.companies.find(session, {
      siret: '12345678900012',
      siren: '123456789',
      email: 'contact@atelier-martin.fr',
      name: 'Atelier Martin',
    })
    assert.equal(id, '9001')
    assert.equal(seen.length, 4)
    assert.deepEqual(seen[0]!.json.filterGroups, [{ filters: [{ propertyName: 'siret', operator: 'EQ', value: '12345678900012' }] }])
    assert.deepEqual(seen[1]!.json.filterGroups[0].filters[0], { propertyName: 'siret', operator: 'CONTAINS_TOKEN', value: '123456789*' })
    assert.deepEqual(seen[2]!.json.filterGroups, [{ filters: [{ propertyName: 'domain', operator: 'EQ', value: 'atelier-martin.fr' }] }])
    assert.deepEqual(seen[3]!.json.filterGroups, [{ filters: [{ propertyName: 'name', operator: 'EQ', value: 'Atelier Martin' }] }])
  })

  it('sans propriété SIRET ni domaine professionnel, ne cherche que le nom ; jamais une valeur douteuse', async () => {
    const { seen, session } = scripted({ 'companies/search': { status: 200, body: { results: [] } } })
    assert.equal(await hubspot.companies.find(session, { siret: '12345678900012', siren: null, email: 'jeanne@gmail.com', name: 'Martin "SAS"' }), undefined)
    assert.equal(seen.length, 0)
    await hubspot.companies.find(session, { siret: null, siren: null, email: null, name: "L'Atelier" })
    assert.equal(seen.length, 1)
  })

  it('crée l’entreprise : pays en toutes lettres, SIRET dans sa propriété, phase de cycle de vie', async () => {
    const { seen, session } = scripted(
      { 'POST https://api.hubapi.com/crm/v3/objects/companies': { status: 201, body: { id: '9002', properties: {}, archived: false } } },
      { siretProperty: 'siret' },
    )
    const id = await hubspot.companies.create(session, {
      name: 'Atelier Martin',
      siret: '12345678900012',
      siren: '123456789',
      vatNumber: null,
      email: 'contact@atelier-martin.fr',
      phone: '04 00 00 00 00',
      addressLine1: '3 rue des Lilas',
      addressLine2: null,
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      customer: true,
    })
    assert.equal(id, '9002')
    assert.deepEqual(seen[0]!.json, {
      properties: {
        name: 'Atelier Martin',
        lifecyclestage: 'customer',
        country: 'France',
        domain: 'atelier-martin.fr',
        phone: '04 00 00 00 00',
        address: '3 rue des Lilas',
        zip: '69002',
        city: 'Lyon',
        siret: '12345678900012',
      },
    })
  })

  it('refuse une propriété SIRET qui n’est pas un nom interne', async () => {
    const { seen, session } = scripted({}, { siretProperty: 'SIRET de la société' })
    await assert.rejects(hubspot.companies.find(session, { siret: '12345678900012', siren: null, email: null, name: 'X' }), CrmApiError)
    assert.equal(seen.length, 0)
  })

  it('cherche le contact par adresse parmi ceux de l’entreprise, le crée rattaché, reprend un contact existant (409)', async () => {
    const { seen, session } = scripted({
      'contacts/search': { status: 200, body: { results: [{ id: '501', properties: { email: 'claire@exemple.fr' } }] } },
    })
    assert.equal(await hubspot.contacts.find(session, '9001', 'Claire@Exemple.fr'), '501')
    assert.deepEqual(seen[0]!.json.filterGroups[0].filters, [
      { propertyName: 'email', operator: 'EQ', value: 'claire@exemple.fr' },
      { propertyName: 'associations.company', operator: 'EQ', value: '9001' },
    ])

    const created = scripted({ 'POST https://api.hubapi.com/crm/v3/objects/contacts': { status: 201, body: { id: '502' } } })
    assert.equal(await hubspot.contacts.create(created.session, '9001', { firstName: 'Claire', lastName: 'Dupont', email: 'Claire@Exemple.fr', phone: null }), '502')
    assert.deepEqual(created.seen[0]!.json, {
      properties: { lastname: 'Dupont', firstname: 'Claire', email: 'claire@exemple.fr' },
      associations: [{ to: { id: '9001' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 1 }] }],
    })

    const conflict = scripted({
      'POST https://api.hubapi.com/crm/v3/objects/contacts': {
        status: 409,
        body: { status: 'error', message: 'Contact already exists. Existing ID: 777', category: 'CONFLICT' },
      },
      'PUT https://api.hubapi.com/crm/v4/objects/contacts/777/associations/default/companies/9001': { status: 200, body: { status: 'COMPLETE', results: [] } },
    })
    assert.equal(await hubspot.contacts.create(conflict.session, '9001', { firstName: '', lastName: 'Dupont', email: 'claire@exemple.fr', phone: null }), '777')
    assert.equal(conflict.seen.length, 2)
  })
})

describe('connecteur HubSpot — devis (transactions)', () => {
  it('crée les lignes puis la transaction qui les rattache, avec des montants exacts', async () => {
    let lineNumber = 0
    const { seen, session } = scripted({
      '/crm/v3/pipelines/deals/default': { status: 200, body: PIPELINE },
      '/tax-rates/v1/tax-rates': {
        status: 200,
        body: { results: [{ id: 'tva20', name: 'TVA 20 %', label: 'TVA', percentageRate: 20, active: true, createdAt: '', updatedAt: '' }] },
      },
      'POST https://api.hubapi.com/crm/v3/objects/line_items': [
        { status: 201, body: { id: `li-${++lineNumber}` } },
        { status: 201, body: { id: `li-${++lineNumber}` } },
      ],
      'POST https://api.hubapi.com/crm/v3/objects/deals': { status: 201, body: { id: '3001', properties: { dealname: 'x' } } },
    })
    const ref = await hubspot.quotes!.create(session, doc())
    assert.deepEqual(ref, { id: '3001', ref: null })

    const lines = seen.filter((s) => s.url.endsWith('/objects/line_items'))
    assert.equal(lines.length, 2)
    assert.deepEqual(lines[0]!.json, {
      properties: {
        name: 'Salle Mont-Blanc — demi-journée',
        quantity: '2',
        price: '120.50',
        hs_line_item_currency_code: 'EUR',
        hs_tax_rate_group_id: 'tva20',
      },
    })
    assert.deepEqual(lines[1]!.json.properties, {
      name: 'Vidéoprojecteur',
      quantity: '1',
      price: '33.33',
      hs_line_item_currency_code: 'EUR',
      hs_product_id: '77',
      hs_discount_percentage: '10',
      hs_tax_rate_group_id: 'tva20',
    })

    const deal = seen.find((s) => s.url.endsWith('/objects/deals'))!
    // 2 × 120,50 + 33,33 − 10 % (3,33) = 241,00 + 30,00 = 271,00 HT.
    assert.deepEqual(deal.json.properties, {
      dealname: 'Devis DV-2026-0001 — Salle Mont-Blanc',
      pipeline: 'default',
      dealstage: 'appointmentscheduled',
      amount: '271.00',
      deal_currency_code: 'EUR',
      closedate: '2026-12-31T12:00:00.000Z',
      description: 'Pour le client : Café compris.\n\nPour l’équipe : Tarif négocié.',
    })
    assert.deepEqual(
      deal.json.associations.map((a: SentAssociation) => [a.to.id, a.types[0].associationTypeId]),
      [
        ['9001', 5],
        ['501', 3],
        ['li-1', 19],
        ['li-2', 19],
      ],
    )
    // Les lignes naissent avant la transaction : elle naît complète ou pas du tout.
    assert.ok(seen.indexOf(deal) > seen.indexOf(lines[1]!))
  })

  it('sans droit sur les taux de taxe, les lignes partent sans taux', async () => {
    const { seen, session } = scripted({
      '/crm/v3/pipelines/deals/default': { status: 200, body: PIPELINE },
      '/tax-rates/v1/tax-rates': { status: 403, body: { status: 'error', category: 'MISSING_SCOPES' } },
      '/objects/line_items': { status: 201, body: { id: 'li' } },
      '/objects/deals': { status: 201, body: { id: '3002' } },
    })
    await hubspot.quotes!.create(session, doc({ lines: [line()] }))
    assert.equal(seen.find((s) => s.url.endsWith('/objects/line_items'))!.json.properties.hs_tax_rate_group_id, undefined)
  })

  it('ramène une remise en montant (ligne négative) à la remise unitaire de la ligne qu’elle suit', () => {
    const folded = foldNegativeLines([line(), line({ label: 'Remise — Salle', unitPriceCents: -1_000 })])
    assert.equal(folded.length, 1)
    assert.equal(folded[0]!.unitDiscountCents, 1_000)
    assert.throws(() => foldNegativeLines([line({ label: 'Remise seule', unitPriceCents: -500 })]), /prix négatif/)
    assert.throws(() => foldNegativeLines([line({ quantity: 1 }), line({ unitPriceCents: -500 })]), CrmApiError)
  })

  it('met la référence dans le nom de la transaction quand le titre ne la porte pas', () => {
    assert.equal(dealName({ reference: 'DV-2026-0002', title: 'Salle Mont-Blanc' }), 'DV-2026-0002 — Salle Mont-Blanc')
    assert.equal(dealName({ reference: 'DV-2026-0002', title: 'Devis DV-2026-0002' }), 'Devis DV-2026-0002')
  })

  it('retrouve la transaction par sa référence entière, pas par un préfixe', async () => {
    const { seen, session } = scripted({
      'deals/search': {
        status: 200,
        body: {
          results: [
            { id: '3000', properties: { dealname: 'Devis DV-2026-00012 — Autre' } },
            { id: '3001', properties: { dealname: 'Devis DV-2026-0001 — Salle Mont-Blanc' } },
          ],
        },
      },
    })
    assert.deepEqual(await hubspot.quotes!.find(session, 'DV-2026-0001'), { id: '3001', ref: null })
    assert.equal(seen[0]!.json.filterGroups[0].filters[0].operator, 'CONTAINS_TOKEN')
    assert.equal(await hubspot.quotes!.find(session, 'DV-1) or (1'), undefined)
    assert.equal(seen.length, 1)
  })

  it('lit l’issue à l’étape du pipeline : gagnée, perdue, en cours, introuvable', async () => {
    const outcomeAt = async (dealReply: Reply) => {
      const { session } = scripted({
        '/crm/v3/objects/deals/3001': dealReply,
        '/crm/v3/pipelines/deals/default': { status: 200, body: PIPELINE },
      })
      return hubspot.quotes!.outcome(session, '3001')
    }
    const deal = (stage: string): Reply => ({ status: 200, body: { id: '3001', properties: { dealstage: stage, pipeline: 'default' }, archived: false } })
    assert.equal(await outcomeAt(deal('closedwon')), 'accepted')
    assert.equal(await outcomeAt(deal('1234567')), 'refused')
    assert.equal(await outcomeAt(deal('contractsent')), 'open')
    assert.equal(await outcomeAt({ status: 404, body: { status: 'error', message: 'Object not found' } }), 'missing')
  })

  it('clôt la transaction à l’étape fermée lue dans le pipeline, avec la note', async () => {
    const { seen, session } = scripted({
      'GET https://api.hubapi.com/crm/v3/objects/deals/3001': { status: 200, body: { id: '3001', properties: { dealstage: 'contractsent', pipeline: 'default' } } },
      '/crm/v3/pipelines/deals/default': { status: 200, body: PIPELINE },
      'PATCH https://api.hubapi.com/crm/v3/objects/deals/3001': { status: 200, body: { id: '3001' } },
    })
    await hubspot.quotes!.close!(session, '3001', false, 'Refusé par Claire Dupont le 01/12/2026.')
    const patch = seen.find((s) => s.method === 'PATCH')!
    assert.deepEqual(patch.json, { properties: { dealstage: '1234567', closed_lost_reason: 'Refusé par Claire Dupont le 01/12/2026.' } })

    const done = scripted({
      '/crm/v3/objects/deals/3001': { status: 200, body: { id: '3001', properties: { dealstage: 'closedwon', pipeline: 'default' } } },
      '/crm/v3/pipelines/deals/default': { status: 200, body: PIPELINE },
    })
    await hubspot.quotes!.close!(done.session, '3001', true, 'Accepté.')
    assert.equal(done.seen.filter((s) => s.method === 'PATCH').length, 0)
  })

  it('une création refusée lève une erreur lisible, avec l’appel et sans la clé', async () => {
    const { session } = scripted({
      '/crm/v3/pipelines/deals/default': { status: 200, body: PIPELINE },
      '/tax-rates/': { status: 200, body: { results: [] } },
      '/objects/line_items': { status: 201, body: { id: 'li' } },
      '/objects/deals': { status: 400, body: { status: 'error', message: 'Property values were not valid', category: 'VALIDATION_ERROR' } },
    })
    await assert.rejects(hubspot.quotes!.create(session, doc({ lines: [line()] })), (error: unknown) => {
      assert.ok(error instanceof CrmApiError)
      assert.match(error.message, /^Création de la transaction : réponse 400 de HubSpot — Property values were not valid/)
      assert.equal(error.endpoint, 'POST /crm/v3/objects/deals')
      assert.ok(!error.message.includes('pat-eu1-secret'))
      return true
    })
  })
})

describe('connecteur HubSpot — factures brouillon', () => {
  it('crée la facture en brouillon, la référence en bon de commande, rattachée à ses lignes', async () => {
    const { seen, session } = scripted({
      '/tax-rates/': { status: 200, body: { results: [] } },
      '/objects/line_items': { status: 201, body: { id: 'li-9' } },
      'POST https://api.hubapi.com/crm/v3/objects/invoices': {
        status: 201,
        body: { id: '6001', properties: { hs_invoice_status: 'draft', hs_number: null } },
      },
    })
    const ref = await hubspot.invoices!.createDraft(
      session,
      doc({ reference: 'CO-2026-11-0042', title: 'Consommations de novembre', validUntil: null, privateNote: null, lines: [line()] }),
    )
    assert.deepEqual(ref, { id: '6001', ref: null })
    const invoice = seen.find((s) => s.url.endsWith('/objects/invoices'))!
    assert.deepEqual(invoice.json.properties, {
      hs_invoice_status: 'draft',
      hs_currency: 'EUR',
      hs_invoice_date: '2026-12-01',
      hs_purchase_order_number: 'CO-2026-11-0042',
      hs_comments: 'Café compris.',
    })
    assert.deepEqual(
      invoice.json.associations.map((a: SentAssociation) => [a.to.id, a.types[0].associationTypeId]),
      [
        ['9001', 179],
        ['501', 177],
        ['li-9', 409],
      ],
    )
    assert.ok(!seen.some((s) => JSON.stringify(s.json ?? '').includes('"open"')))
  })

  it('retrouve la facture par sa référence exacte', async () => {
    const { seen, session } = scripted({
      'invoices/search': { status: 200, body: { results: [{ id: '6001', properties: { hs_purchase_order_number: 'CO-2026-11-0042', hs_number: 'INV-1042' } }] } },
    })
    assert.deepEqual(await hubspot.invoices!.find(session, 'CO-2026-11-0042'), { id: '6001', ref: 'INV-1042' })
    assert.deepEqual(seen[0]!.json.filterGroups, [{ filters: [{ propertyName: 'hs_purchase_order_number', operator: 'EQ', value: 'CO-2026-11-0042' }] }])
  })
})

describe('connecteur HubSpot — lecture', () => {
  it('rend une page d’entreprises que le site sait relire, contacts compris', async () => {
    const { seen, session } = scripted(
      {
        'companies/search': {
          status: 200,
          body: {
            total: 2,
            results: [
              {
                id: '9001',
                properties: {
                  name: 'Atelier Martin',
                  phone: '04 00 00 00 00',
                  address: '3 rue des Lilas',
                  zip: '69002',
                  city: 'Lyon',
                  country: 'France',
                  lifecyclestage: 'customer',
                  siret: '123 456 789 00012',
                  hs_object_id: '9001',
                },
                archived: false,
              },
              { id: '9005', properties: { name: 'Studio Nord', country: 'Belgique', lifecyclestage: 'lead' }, archived: false },
            ],
            paging: { next: { after: '2' } },
          },
        },
        'associations/companies/contacts/batch/read': {
          status: 200,
          body: { status: 'COMPLETE', results: [{ from: { id: '9001' }, to: [{ toObjectId: 88, associationTypes: [{ category: 'HUBSPOT_DEFINED', typeId: 280 }] }] }] },
        },
        'contacts/batch/read': {
          status: 200,
          body: {
            status: 'COMPLETE',
            results: [{ id: '88', properties: { firstname: 'Camille', lastname: 'Dupont', email: 'camille@exemple.fr', jobtitle: 'Gérante', phone: null } }],
          },
        },
      },
      { siretProperty: 'siret' },
    )
    const page = await hubspot.pull.third_parties!(session, { since: new Date('2026-11-30T10:00:00Z'), page: null })
    assert.equal(page.items.length, 2)
    assert.equal(page.next, '9005')

    const search = seen[0]!.json
    assert.deepEqual(search.filterGroups, [{ filters: [{ propertyName: 'hs_lastmodifieddate', operator: 'GTE', value: String(Date.parse('2026-11-30T10:00:00Z')) }] }])
    assert.deepEqual(search.sorts, [{ propertyName: 'hs_object_id', direction: 'ASCENDING' }])
    assert.ok(search.limit <= 100)
    assert.ok(search.properties.includes('siret'))

    const first = readThirdParty(page.items[0])
    assert.ok(first.ok, first.ok ? '' : first.message)
    assert.deepEqual(page.items[0], {
      dolibarrId: '9001',
      reference: null,
      statut: 'client',
      nom: 'Atelier Martin',
      formeJuridique: null,
      siret: '12345678900012',
      siren: null,
      numeroTva: null,
      email: null,
      telephone: '04 00 00 00 00',
      adresse: { ligne1: '3 rue des Lilas', ligne2: null, codePostal: '69002', ville: 'Lyon', pays: 'FR' },
      clientId: null,
      contacts: [{ dolibarrId: '88', nom: 'Camille Dupont', fonction: 'Gérante', email: 'camille@exemple.fr', telephone: null, facturation: false }],
    })
    const second = readThirdParty(page.items[1])
    assert.ok(second.ok)
    assert.equal(page.items[1]!.statut, 'prospect')
    assert.equal((page.items[1]!.adresse as { pays?: unknown }).pays, 'BE')
  })

  it('reprend après le dernier identifiant lu, et s’arrête quand HubSpot n’a plus de page', async () => {
    const { seen, session } = scripted({
      'companies/search': { status: 200, body: { total: 1, results: [{ id: '9100', properties: { name: 'Dernière' } }] } },
      'batch/read': { status: 200, body: { results: [] } },
    })
    const page = await hubspot.pull.third_parties!(session, { since: null, page: '9005' })
    assert.equal(page.next, null)
    assert.deepEqual(seen[0]!.json.filterGroups, [{ filters: [{ propertyName: 'hs_object_id', operator: 'GT', value: '9005' }] }])
    await assert.rejects(hubspot.pull.third_parties!(session, { since: null, page: 'abc' }), CrmApiError)
  })

  it('lit les produits par leur SKU : prix, prestation, abonnement mensuel', async () => {
    const { session } = scripted({
      'products/search': {
        status: 200,
        body: {
          results: [
            { id: '77', properties: { name: 'Salle à l’heure', hs_sku: 'tarif.salle.heure', price: '45.5', hs_product_type: 'service' } },
            { id: '78', properties: { name: 'Domiciliation', hs_sku: 'DOMI', price: '60', recurringbillingfrequency: 'monthly' } },
            { id: '79', properties: { name: 'Clé USB', hs_sku: 'USB', price: '9.99', hs_product_type: 'inventory' } },
            { id: '80', properties: { name: 'Sans référence', price: '1' } },
          ],
        },
      },
    })
    const page = await hubspot.pull.products!(session, { since: null, page: null })
    assert.deepEqual(
      page.items.map((p) => [p.ref, p.priceCents, p.isService, p.monthly]),
      [
        ['tarif.salle.heure', 4550, true, false],
        ['DOMI', 6000, true, true],
        ['USB', 999, false, false],
      ],
    )
    assert.equal(page.skipped?.length, 1)
  })

  it('retrouve un produit par sa référence, insensible à la casse', async () => {
    const { seen, session } = scripted({ 'products/search': { status: 200, body: { results: [{ id: '77', properties: { hs_sku: 'TARIF.SALLE.HEURE', price: '45.50' } }] } } })
    assert.deepEqual(await hubspot.products.find(session, 'tarif.salle.heure'), { id: '77', priceCents: 4550, vatRateBp: null })
    assert.deepEqual(seen[0]!.json.filterGroups, [{ filters: [{ propertyName: 'hs_sku', operator: 'EQ', value: 'tarif.salle.heure' }] }])
  })

  it('rend les factures émises que le site sait relire, et écarte celles sans entreprise', async () => {
    const { session } = scripted({
      'invoices/search': {
        status: 200,
        body: {
          results: [
            {
              id: '6001',
              properties: {
                hs_number: 'INV-1042',
                hs_invoice_status: 'open',
                hs_invoice_date: '2026-11-29T23:00:00Z',
                hs_due_date: '2026-12-30T00:00:00Z',
                hs_currency: 'EUR',
                hs_amount_billed: '144.00',
                hs_tax: '24.00',
                hs_balance_due: '44.00',
                hs_invoice_link: 'https://app-eu1.hubspot.com/payments/purchase/abc',
              },
            },
            { id: '6002', properties: { hs_invoice_status: 'draft' } },
            { id: '6003', properties: { hs_number: 'INV-1043', hs_invoice_status: 'paid', hs_invoice_date: '2026-11-02', hs_amount_billed: '10' } },
          ],
        },
      },
      'associations/invoices/companies/batch/read': {
        status: 207,
        body: { status: 'COMPLETE', results: [{ from: { id: '6001' }, to: [{ toObjectId: 9001, associationTypes: [] }] }], errors: [] },
      },
    })
    const page = await hubspot.pull.invoices!(session, { since: null, page: null })
    assert.equal(page.items.length, 2)
    assert.deepEqual(page.items[0], {
      dolibarrId: '6001',
      tiersDolibarrId: '9001',
      numero: 'INV-1042',
      type: 'facture',
      statut: 'a_payer',
      date: '2026-11-30',
      echeance: '2026-12-30',
      montantHtCentimes: 12_000,
      montantTtcCentimes: 14_400,
      resteAPayerCentimes: 4_400,
      devise: 'EUR',
      pdf: 'https://app-eu1.hubspot.com/payments/purchase/abc',
    })
    for (const item of page.items) {
      const read = readCrmInvoice(item)
      assert.ok(read.ok, read.ok ? '' : read.message)
    }
    assert.deepEqual(page.items[1], { dolibarrId: '6002', statut: 'brouillon' })
    assert.match(page.skipped![0]!, /6003 : aucune entreprise associée/)
  })

  it('n’a pas de flux « Contrats »', () => {
    assert.equal(hubspot.pull.contracts, undefined)
  })
})
