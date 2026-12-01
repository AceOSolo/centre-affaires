import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import type { CrmRequest } from '../adresse.ts'
import type { CrmApiSession, CrmDocumentInput } from './commun.ts'
import { countryCode, pipedriveConnector as pipedrive, titleHasReference } from './pipedrive.ts'

/**
 * Le connecteur Pipedrive (ADR 102) : ce qu'il demande, ce qu'il comprend des
 * réponses (tirées des exemples de la spécification OpenAPI officielle), et
 * ce qu'il refuse d'envoyer.
 */

type Seen = { url: string; method: string; headers: Record<string, string>; json?: unknown }
type Reply = { status: number; body?: unknown }

const SIRET_FIELD = '9dc80c50d78a15643bfc4ca79d76156a73a1ca0e'

/**
 * Un double de `session.request` : chaque réponse prévue est rendue au premier
 * appel dont « MÉTHODE adresse » contient son motif, une seule fois (les
 * motifs répétés se consomment dans l'ordre).
 */
function scripted(replies: [string, Reply][], credentials: Record<string, string> = { apiToken: 'jeton-secret' }) {
  const seen: Seen[] = []
  const pending = [...replies]
  const request: CrmRequest = async ({ url, method, headers, json }) => {
    seen.push({ url, method, headers, json })
    const index = pending.findIndex(([pattern]) => `${method} ${url}`.includes(pattern))
    const reply = index >= 0 ? pending.splice(index, 1)[0]![1] : { status: 500, body: 'rien de prévu' }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null)
    return { status: reply.status, text: async () => text }
  }
  const session: CrmApiSession = { credentials, request }
  return { seen, session }
}

const params = (url: string) => new URL(url).searchParams

const searchReply = (items: unknown[]) => ({ status: 200, body: { success: true, data: { items: items.map((item) => ({ result_score: 0.9, item })) }, additional_data: { next_cursor: null } } })

describe('connecteur Pipedrive : test de connexion', () => {
  it('accepte le jeton par /v1/users/me, en en-tête et jamais dans l’adresse', async () => {
    const { seen, session } = scripted([
      ['GET https://api.pipedrive.com/v1/users/me', { status: 200, body: { success: true, data: { id: 1, name: 'Site du centre', company_name: 'Centre Lyon' } } }],
    ])
    const outcome = await pipedrive.test(session)
    assert.equal(outcome.ok, true)
    assert.equal(outcome.statusCode, 200)
    assert.match(outcome.message, /Centre Lyon/)
    assert.equal(seen[0]!.headers['x-api-token'], 'jeton-secret')
    assert.doesNotMatch(seen[0]!.url, /jeton-secret|api_token/)
  })

  it('dit un jeton refusé (401) sans le répéter', async () => {
    const { session } = scripted([['/users/me', { status: 401, body: { success: false, error: 'unauthorized access', errorCode: 401 } }]])
    const outcome = await pipedrive.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 401)
    assert.match(outcome.message, /refuse les identifiants \(401\)/)
    assert.doesNotMatch(outcome.message, /jeton-secret/)
  })

  it('vérifie la clé du champ SIRET quand elle est donnée', async () => {
    const { seen, session } = scripted(
      [
        ['/users/me', { status: 200, body: { success: true, data: { company_name: 'Centre' } } }],
        ['/organizationFields/', { status: 404, body: { success: false, error: 'Field not found' } }],
      ],
      { apiToken: 'jeton', siretField: SIRET_FIELD },
    )
    const outcome = await pipedrive.test(session)
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /Clé du champ SIRET/)
    assert.equal(seen[1]!.url, `https://api.pipedrive.com/api/v2/organizationFields/${SIRET_FIELD}`)
  })

  it('refuse une clé de champ illisible sans rien appeler d’autre', async () => {
    const { seen, session } = scripted([['/users/me', { status: 200, body: { data: {} } }]], { apiToken: 'jeton', siretField: 'SIRET' })
    const outcome = await pipedrive.test(session)
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /40 caractères/)
    assert.equal(seen.length, 1)
  })
})

describe('connecteur Pipedrive : entreprises et contacts', () => {
  it('cherche par SIRET dans les champs personnalisés, puis relit le bon champ', async () => {
    const { seen, session } = scripted(
      [
        ['/organizations/search', searchReply([{ id: 7, type: 'organization', name: 'Autre' }, { id: 9, type: 'organization', name: 'Atelier Martin' }])],
        [
          'GET https://api.pipedrive.com/api/v2/organizations?',
          {
            status: 200,
            body: {
              success: true,
              data: [
                // 7 porte ce numéro dans un autre champ : la recherche l'a trouvé, le contrôle l'écarte.
                { id: 7, name: 'Autre', custom_fields: { [SIRET_FIELD]: '99999999900011' } },
                { id: 9, name: 'Atelier Martin', custom_fields: { [SIRET_FIELD]: '123 456 789 00012' } },
              ],
              additional_data: { next_cursor: null },
            },
          },
        ],
      ],
      { apiToken: 'jeton', siretField: SIRET_FIELD },
    )
    const id = await pipedrive.companies.find(session, { siret: '12345678900012', siren: '123456789', email: 'a@b.fr', name: 'Atelier Martin' })
    assert.equal(id, '9')
    assert.equal(seen.length, 2)
    const search = params(seen[0]!.url)
    assert.equal(search.get('term'), '12345678900012')
    assert.equal(search.get('fields'), 'custom_fields')
    assert.equal(search.get('exact_match'), 'true')
    const read = params(seen[1]!.url)
    assert.equal(read.get('ids'), '7,9')
    assert.equal(read.get('custom_fields'), SIRET_FIELD)
  })

  it('sans champ SIRET, cherche par l’adresse d’une personne, puis par le nom exact', async () => {
    const { seen, session } = scripted([
      ['/persons/search', searchReply([{ id: 1, type: 'person', name: 'Jane Doe', emails: ['autre@exemple.fr'], organization: { id: 3 } }])],
      ['/organizations/search', searchReply([{ id: 4, type: 'organization', name: 'Atelier Martin SAS' }, { id: 5, type: 'organization', name: 'atelier  martin' }])],
    ])
    const id = await pipedrive.companies.find(session, { siret: '12345678900012', siren: null, email: 'Contact@Exemple.fr', name: 'Atelier Martin' })
    assert.equal(id, '5')
    assert.equal(params(seen[0]!.url).get('term'), 'contact@exemple.fr')
    assert.equal(params(seen[0]!.url).get('fields'), 'email')
    assert.equal(params(seen[1]!.url).get('fields'), 'name')
    assert.equal(params(seen[1]!.url).get('exact_match'), 'true')
  })

  it('rend l’organisation de la personne qui porte l’adresse', async () => {
    const { session } = scripted([['/persons/search', searchReply([{ id: 1, emails: ['contact@exemple.fr'], organization: { id: 12, name: 'Atelier' } }])]])
    assert.equal(await pipedrive.companies.find(session, { siret: null, siren: null, email: 'contact@exemple.fr', name: 'X' }), '12')
  })

  it('ne cherche jamais une valeur qui pourrait sortir du filtre', async () => {
    const { seen, session } = scripted([])
    assert.equal(await pipedrive.companies.find(session, { siret: null, siren: null, email: "a'b@c.fr<", name: 'Atelier; DROP' }), undefined)
    assert.equal(await pipedrive.contacts.find(session, '12', 'x"@y.fr'), undefined)
    assert.equal(await pipedrive.products.find(session, 'tarif/../x'), undefined)
    assert.equal(await pipedrive.quotes!.find(session, 'DV<script>'), undefined)
    assert.equal(seen.length, 0)
  })

  it('crée l’organisation avec son adresse et son SIRET dans le champ réglé', async () => {
    const { seen, session } = scripted(
      [['POST https://api.pipedrive.com/api/v2/organizations', { status: 200, body: { success: true, data: { id: 41, name: 'Atelier Martin' } } }]],
      { apiToken: 'jeton', siretField: SIRET_FIELD },
    )
    const id = await pipedrive.companies.create(session, {
      name: 'Atelier Martin',
      siret: '12345678900012',
      siren: '123456789',
      vatNumber: null,
      email: 'contact@exemple.fr',
      phone: null,
      addressLine1: '3 rue des Lilas',
      addressLine2: null,
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      customer: true,
    })
    assert.equal(id, '41')
    assert.deepEqual(seen[0]!.json, {
      name: 'Atelier Martin',
      address: {
        value: '3 rue des Lilas, 69002 Lyon, France',
        route: '3 rue des Lilas',
        subpremise: null,
        postal_code: '69002',
        locality: 'Lyon',
        country: 'France',
      },
      custom_fields: { [SIRET_FIELD]: '12345678900012' },
    })
  })

  it('dit une création refusée avec le message de Pipedrive', async () => {
    const { session } = scripted([['POST', { status: 400, body: { success: false, error: 'Name must be given', code: 'ERR_SCHEMA_VALIDATION_FAILED' } }]])
    await assert.rejects(
      pipedrive.companies.create(session, {
        name: ' ',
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
      }),
      (error: Error & { status?: number; endpoint?: string }) =>
        error.status === 400 && /Name must be given/.test(error.message) && error.endpoint === 'POST /api/v2/organizations',
    )
  })

  it('cherche le contact parmi les personnes de l’organisation et le crée rattaché', async () => {
    const { seen, session } = scripted([
      ['/persons/search', searchReply([{ id: 3, emails: ['claire@exemple.fr'], organization: { id: 99 } }, { id: 4, emails: ['Claire@Exemple.fr'], organization: { id: 12 } }])],
      ['POST https://api.pipedrive.com/api/v2/persons', { status: 200, body: { success: true, data: { id: 77 } } }],
    ])
    assert.equal(await pipedrive.contacts.find(session, '12', 'claire@exemple.fr'), '4')
    assert.equal(params(seen[0]!.url).get('organization_id'), '12')
    assert.equal(await pipedrive.contacts.create(session, '12', { firstName: 'Claire', lastName: 'Dupont', email: 'Claire@Exemple.fr', phone: '04 00 00 00 00' }), '77')
    assert.deepEqual(seen[1]!.json, {
      name: 'Claire Dupont',
      org_id: 12,
      emails: [{ value: 'claire@exemple.fr', primary: true, label: 'work' }],
      phones: [{ value: '04 00 00 00 00', primary: true, label: 'work' }],
    })
  })
})

describe('connecteur Pipedrive : produits', () => {
  it('retrouve un produit par son code exact, avec son prix en euros et sa TVA', async () => {
    const { seen, session } = scripted([
      ['/products/search', searchReply([{ id: 2, type: 'product', name: 'Salle', code: 'tarif.salle.heure.old' }, { id: 1, type: 'product', name: 'Salle', code: 'TARIF.SALLE.HEURE' }])],
      [
        'GET https://api.pipedrive.com/api/v2/products/1',
        {
          status: 200,
          body: {
            success: true,
            data: { id: 1, name: 'Salle', code: 'TARIF.SALLE.HEURE', tax: 20, is_deleted: false, prices: [{ price: 50, currency: 'USD' }, { price: 45.5, currency: 'EUR' }] },
          },
        },
      ],
    ])
    assert.deepEqual(await pipedrive.products.find(session, 'tarif.salle.heure'), { id: '1', priceCents: 4550, vatRateBp: 2000 })
    assert.equal(params(seen[0]!.url).get('fields'), 'code')
  })

  it('rend « rien » pour un produit absent', async () => {
    const { session } = scripted([['/products/search', searchReply([])]])
    assert.equal(await pipedrive.products.find(session, 'tarif.salle.heure'), undefined)
  })

  it('lit une page de produits : référence, prix, abonnement, retrait', async () => {
    const { seen, session } = scripted([
      [
        '/products?',
        {
          status: 200,
          body: {
            success: true,
            data: [
              { id: 1, name: 'Domiciliation', code: 'DOMI', tax: 20, is_linkable: true, is_deleted: false, billing_frequency: 'monthly', prices: [{ price: '39.90', currency: 'EUR' }] },
              { id: 2, name: 'Ancien', code: 'OLD', tax: 5.5, is_deleted: true, prices: [] },
            ],
            additional_data: { next_cursor: 'eyJpZCI6Mn0' },
          },
        },
      ],
    ])
    const page = await pipedrive.pull.products!(session, { since: new Date('2026-11-30T10:20:30.456Z'), page: null })
    assert.equal(page.next, 'eyJpZCI6Mn0')
    assert.deepEqual(page.items[0], {
      crmId: '1',
      ref: 'DOMI',
      label: 'Domiciliation',
      description: null,
      priceCents: 3990,
      vatRateBp: 2000,
      isService: true,
      monthly: true,
      active: true,
      removed: false,
    })
    assert.equal(page.items[1]!.removed, true)
    assert.equal(page.items[1]!.active, false)
    assert.equal(page.items[1]!.vatRateBp, 550)
    assert.equal(page.items[1]!.priceCents, null)
    const query = params(seen[0]!.url)
    assert.equal(query.get('updated_since'), '2026-11-30T10:20:30Z')
    assert.equal(query.get('sort_by'), 'update_time')
    assert.ok(Number(query.get('limit')) <= 100)
  })
})

describe('connecteur Pipedrive : devis (affaires)', () => {
  const document: CrmDocumentInput = {
    reference: 'DV-2026-0001',
    companyId: '41',
    contactId: '77',
    title: 'Devis DV-2026-0001 — Salle Mont-Blanc',
    issuedOn: '2026-12-01',
    validUntil: '2026-12-31',
    currency: 'EUR',
    publicNote: 'Merci de votre demande.',
    privateNote: 'Prix à relire <urgent>',
    lines: [
      { label: 'Salle Mont-Blanc', description: 'Le 3 décembre', quantity: 3, unitPriceCents: 1250, vatRateBp: 2000, discountBp: 1000, productId: '1' },
      { label: 'Café d’accueil', description: null, quantity: 1, unitPriceCents: 2000, vatRateBp: 1000, discountBp: null, productId: null },
    ],
  }

  it('crée l’affaire, lui attache ses produits et met le reste en note, aux montants exacts', async () => {
    const { seen, session } = scripted([
      ['POST https://api.pipedrive.com/api/v2/deals/', { status: 201, body: { success: true, data: [{ id: 501 }] } }],
      ['POST https://api.pipedrive.com/api/v2/deals', { status: 200, body: { success: true, data: { id: 88, title: document.title, status: 'open' } } }],
      ['POST https://api.pipedrive.com/v1/notes', { status: 200, body: { success: true, data: { id: 5 } } }],
    ])
    assert.deepEqual(await pipedrive.quotes!.create(session, document), { id: '88', ref: null })
    assert.equal(seen.length, 3)
    // 3 × 12,50 − 10 % = 33,75 ; + 20,00 = 53,75 HT.
    assert.deepEqual(seen[0]!.json, {
      title: 'Devis DV-2026-0001 — Salle Mont-Blanc',
      org_id: 41,
      value: 53.75,
      currency: 'EUR',
      person_id: 77,
      expected_close_date: '2026-12-31',
    })
    assert.equal(seen[1]!.url, 'https://api.pipedrive.com/api/v2/deals/88/products/bulk')
    assert.deepEqual(seen[1]!.json, {
      data: [
        {
          product_id: 1,
          item_price: 12.5,
          quantity: 3,
          tax: 20,
          tax_method: 'exclusive',
          discount: 10,
          discount_type: 'percentage',
          comments: 'Salle Mont-Blanc — Le 3 décembre',
        },
      ],
    })
    const note = seen[2]!.json as { content: string; deal_id: number }
    assert.equal(note.deal_id, 88)
    assert.match(note.content, /Café d’accueil : 1 × 20,00 € HT, TVA 10 % — total 20,00 € HT/)
    assert.match(note.content, /Prix à relire &lt;urgent&gt;/)
    assert.doesNotMatch(note.content, /<urgent>/)
  })

  it('met la référence dans le titre si le titre ne la porte pas', async () => {
    const { seen, session } = scripted([
      ['/products/bulk', { status: 201, body: { success: true, data: [] } }],
      ['POST https://api.pipedrive.com/api/v2/deals', { status: 200, body: { data: { id: 89 } } }],
    ])
    await pipedrive.quotes!.create(session, { ...document, title: 'Salle Mont-Blanc', publicNote: null, privateNote: null, lines: [document.lines[0]!] })
    assert.equal((seen[0]!.json as { title: string }).title, 'DV-2026-0001 — Salle Mont-Blanc')
    assert.equal(seen.length, 2)
  })

  it('retrouve l’affaire par la référence du site, pas par une référence voisine', async () => {
    const { seen, session } = scripted([
      [
        '/deals/search',
        searchReply([
          { id: 90, type: 'deal', title: 'Devis DV-2026-00010 — Autre', status: 'open' },
          { id: 88, type: 'deal', title: 'Devis DV-2026-0001 — Salle Mont-Blanc', status: 'open' },
        ]),
      ],
    ])
    assert.deepEqual(await pipedrive.quotes!.find(session, 'DV-2026-0001'), { id: '88', ref: null })
    assert.equal(params(seen[0]!.url).get('fields'), 'title')
    assert.equal(params(seen[0]!.url).get('term'), 'DV-2026-0001')
  })

  it('rend « rien » quand aucune affaire ne porte la référence', async () => {
    const { session } = scripted([['/deals/search', searchReply([{ id: 90, title: 'Devis DV-2026-00010' }])]])
    assert.equal(await pipedrive.quotes!.find(session, 'DV-2026-0001'), undefined)
  })

  it('lit l’issue : gagnée, perdue, en cours, supprimée', async () => {
    const { session } = scripted([
      ['/deals/1', { status: 200, body: { data: { id: 1, status: 'won', is_deleted: false } } }],
      ['/deals/2', { status: 200, body: { data: { id: 2, status: 'lost', is_deleted: false } } }],
      ['/deals/3', { status: 200, body: { data: { id: 3, status: 'open', is_deleted: false } } }],
      ['/deals/4', { status: 404, body: { success: false, error: 'Deal not found' } }],
      ['/deals/5', { status: 200, body: { data: { id: 5, status: 'lost', is_deleted: true } } }],
    ])
    assert.equal(await pipedrive.quotes!.outcome(session, '1'), 'accepted')
    assert.equal(await pipedrive.quotes!.outcome(session, '2'), 'refused')
    assert.equal(await pipedrive.quotes!.outcome(session, '3'), 'open')
    assert.equal(await pipedrive.quotes!.outcome(session, '4'), 'missing')
    assert.equal(await pipedrive.quotes!.outcome(session, '5'), 'missing')
  })

  it('reporte l’issue : passe l’affaire perdue avec son motif et une note', async () => {
    const { seen, session } = scripted([
      ['GET https://api.pipedrive.com/api/v2/deals/88', { status: 200, body: { data: { id: 88, status: 'open' } } }],
      ['PATCH https://api.pipedrive.com/api/v2/deals/88', { status: 200, body: { data: { id: 88, status: 'lost' } } }],
      ['POST https://api.pipedrive.com/v1/notes', { status: 200, body: { data: { id: 6 } } }],
    ])
    await pipedrive.quotes!.close!(session, '88', false, 'Refusé par Claire Dupont le 01/12/2026')
    assert.deepEqual(seen[1]!.json, { status: 'lost', lost_reason: 'Refusé par Claire Dupont le 01/12/2026' })
    assert.deepEqual(seen[2]!.json, { content: 'Refusé par Claire Dupont le 01/12/2026', deal_id: 88 })
  })

  it('ne réécrit pas une affaire déjà tranchée dans Pipedrive', async () => {
    const { seen, session } = scripted([['GET https://api.pipedrive.com/api/v2/deals/88', { status: 200, body: { data: { id: 88, status: 'won' } } }]])
    await pipedrive.quotes!.close!(session, '88', true, 'Accepté')
    assert.equal(seen.length, 1)
  })

  it('n’a ni factures ni contrats, et le dit à la direction', () => {
    assert.equal(pipedrive.invoices, undefined)
    assert.equal(pipedrive.pull.invoices, undefined)
    assert.equal(pipedrive.pull.contracts, undefined)
    assert.ok(pipedrive.limits.some((line) => /factures se font hors de Pipedrive/.test(line)))
  })
})

describe('connecteur Pipedrive : organisations reçues', () => {
  const organizations = [
    {
      id: 41,
      name: 'Atelier Martin',
      update_time: '2026-11-30T11:00:00Z',
      is_deleted: false,
      won_deals_count: 2,
      address: {
        value: '3 rue des Lilas, 69002 Lyon, France',
        country: 'France',
        locality: 'Lyon',
        route: 'Rue des Lilas',
        street_number: '3',
        subpremise: null,
        postal_code: '69002',
      },
      custom_fields: { [SIRET_FIELD]: '123 456 789 00012' },
    },
    { id: 42, name: 'Prospect Belge', is_deleted: false, won_deals_count: 0, address: { value: 'Bruxelles', country: 'Belgique', locality: 'Bruxelles' }, custom_fields: {} },
    { id: 43, name: 'Fermée', is_deleted: true },
  ]

  it('rend des corps que le site relit comme ceux de Dolibarr', async () => {
    const { seen, session } = scripted(
      [['GET https://api.pipedrive.com/api/v2/organizations?', { status: 200, body: { success: true, data: organizations, additional_data: { next_cursor: 'c2' } } }]],
      { apiToken: 'jeton', siretField: SIRET_FIELD },
    )
    const page = await pipedrive.pull.third_parties!(session, { since: new Date('2026-11-30T10:00:00.000Z'), page: null })
    assert.equal(page.next, 'c2')
    assert.equal(page.items.length, 3)

    const first = readThirdParty(page.items[0])
    assert.ok(first.ok)
    assert.equal(first.value.removed, false)
    if (!first.value.removed) {
      assert.equal(first.value.crmId, '41')
      assert.equal(first.value.fields.status, 'active')
      assert.equal(first.value.fields.siret, '12345678900012')
      assert.equal(first.value.fields.addressLine1, '3 Rue des Lilas')
      assert.equal(first.value.fields.postalCode, '69002')
      assert.equal(first.value.fields.country, 'FR')
      assert.equal(first.value.contacts, undefined)
    }

    const second = readThirdParty(page.items[1])
    assert.ok(second.ok)
    if (!second.value.removed) {
      assert.equal(second.value.fields.status, 'prospect')
      assert.equal(second.value.fields.country, 'BE')
      assert.equal(second.value.fields.siret, null)
    }

    const third = readThirdParty(page.items[2])
    assert.ok(third.ok)
    assert.equal(third.value.removed, true)

    const query = params(seen[0]!.url)
    assert.equal(query.get('updated_since'), '2026-11-30T10:00:00Z')
    assert.equal(query.get('sort_by'), 'update_time')
    assert.equal(query.get('include_fields'), 'won_deals_count')
    assert.equal(query.get('custom_fields'), SIRET_FIELD)
    assert.equal(query.get('cursor'), null)
  })

  it('lit la page suivante par son curseur, et s’arrête à la dernière', async () => {
    const { seen, session } = scripted([
      ['/organizations?', { status: 200, body: { success: true, data: [organizations[1]], additional_data: { next_cursor: null } } }],
    ])
    const page = await pipedrive.pull.third_parties!(session, { since: null, page: 'c2' })
    assert.equal(page.next, null)
    const query = params(seen[0]!.url)
    assert.equal(query.get('cursor'), 'c2')
    assert.equal(query.get('updated_since'), null)
    assert.equal(query.get('custom_fields'), null)
  })

  it('un SIRET mal saisi dans Pipedrive fait écarter la fiche, pas effacer celui du site', async () => {
    const { session } = scripted(
      [['/organizations?', { status: 200, body: { data: [{ id: 50, name: 'X', won_deals_count: 1, custom_fields: { [SIRET_FIELD]: '1234' } }] } }]],
      { apiToken: 'jeton', siretField: SIRET_FIELD },
    )
    const page = await pipedrive.pull.third_parties!(session, { since: null, page: null })
    const read = readThirdParty(page.items[0])
    assert.equal(read.ok, false)
  })

  it('écarte, en le disant, une organisation sans nom', async () => {
    const { session } = scripted([['/organizations?', { status: 200, body: { data: [{ id: 51, name: '  ' }] } }]])
    const page = await pipedrive.pull.third_parties!(session, { since: null, page: null })
    assert.equal(page.items.length, 0)
    assert.deepEqual(page.skipped, ['organisation Pipedrive 51 sans nom'])
  })
})

describe('connecteur Pipedrive : outils', () => {
  it('lit le pays en nom français ou anglais', () => {
    assert.equal(countryCode('France'), 'FR')
    assert.equal(countryCode('Belgium'), 'BE')
    assert.equal(countryCode('Suisse'), 'CH')
    assert.equal(countryCode('USA'), 'US')
    assert.equal(countryCode('fr'), 'FR')
    assert.equal(countryCode('Atlantide'), null)
    assert.equal(countryCode(null), null)
  })

  it('reconnaît la référence comme un mot entier du titre', () => {
    assert.equal(titleHasReference('Devis DV-2026-0001 — Salle', 'DV-2026-0001'), true)
    assert.equal(titleHasReference('[dv-2026-0001] Salle', 'DV-2026-0001'), true)
    assert.equal(titleHasReference('Devis DV-2026-00012', 'DV-2026-0001'), false)
    assert.equal(titleHasReference('XDV-2026-0001', 'DV-2026-0001'), false)
  })
})
