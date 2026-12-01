import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import { readCrmContract } from '../../contrats/contrats-crm.ts'
import type { CrmRequest } from '../adresse.ts'
import { readCrmInvoice } from '../factures.ts'
import { axonautConnector, chapterOf, contractKindOf, countryCode, mentionsReference } from './axonaut.ts'
import { CrmApiError, type CrmApiSession, type CrmDocumentInput } from './commun.ts'

/**
 * Le connecteur Axonaut (ADR 102) : ce qu'il demande à l'API v2 d'Axonaut,
 * ce qu'il comprend de ses réponses (tirées de sa documentation Swagger), et
 * les corps qu'il rend au moteur, relus par les lecteurs du site.
 */

type Seen = { url: string; method: string; headers: Record<string, string>; json?: unknown }
type Reply = { status: number; body?: unknown }

/** Un double de `session.request` : la réponse est choisie par `route`, chaque appel est gardé. */
function fake(route: (call: Seen) => Reply | undefined) {
  const seen: Seen[] = []
  const request: CrmRequest = async ({ url, method, headers, json }) => {
    // Le corps tel qu'il part sur le réseau : sérialisé, sans les champs `undefined`.
    const call = { url, method, headers, json: json === undefined ? undefined : JSON.parse(JSON.stringify(json)) }
    seen.push(call)
    const reply = route(call) ?? { status: 500, body: 'rien de prévu' }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null)
    return { status: reply.status, text: async () => text }
  }
  const session: CrmApiSession = { credentials: { apiKey: 'cle-secrete' }, request }
  return { seen, session }
}

const on = (method: string, path: string, call: Seen) => call.method === method && new URL(call.url).pathname === `/api/v2${path}`
const param = (call: Seen, name: string) => new URL(call.url).searchParams.get(name)

const quotationReply = {
  id: 912,
  number: 'D-2026-12-0007',
  title: 'D-2026-12-0007',
  status: 'pending',
  company_id: 412,
  quotation_lines: [{ product_id: 489, chapter: 'Devis DV-2026-0001 — Salle Mont-Blanc', title: 'Salle Mont-Blanc' }],
}

const document: CrmDocumentInput = {
  reference: 'DV-2026-0001',
  companyId: '412',
  contactId: '88',
  title: 'Devis DV-2026-0001 — Salle Mont-Blanc',
  issuedOn: '2026-12-01',
  validUntil: '2026-12-31',
  currency: 'EUR',
  publicNote: 'Merci de votre confiance.',
  privateNote: null,
  lines: [
    { label: 'Salle Mont-Blanc — demi-journée', description: null, quantity: 3, unitPriceCents: 12_990, vatRateBp: 2000, discountBp: null, productId: '489' },
    { label: 'Café d’accueil', description: '10 personnes', quantity: 1.5, unitPriceCents: 1_005, vatRateBp: 550, discountBp: 1250, productId: null },
  ],
}

describe('connecteur Axonaut — connexion', () => {
  it('éprouve la clé par GET /me, dans l’en-tête userApiKey, sans la répéter', async () => {
    const { seen, session } = fake((call) =>
      on('GET', '/me', call)
        ? { status: 200, body: { id: 3, email: 'direction@exemple.fr', user_api_key: 'cle-secrete', account: [{ company_name: 'Centre Exemple' }] } }
        : undefined,
    )
    const outcome = await axonautConnector.test(session)
    assert.equal(outcome.ok, true)
    assert.equal(outcome.statusCode, 200)
    assert.match(outcome.message, /Centre Exemple/)
    assert.doesNotMatch(outcome.message, /cle-secrete/)
    assert.equal(seen[0]!.url, 'https://axonaut.com/api/v2/me')
    assert.equal(seen[0]!.headers.userApiKey, 'cle-secrete')
  })

  it('dit une clé refusée (401) en français, sans lever', async () => {
    const { session } = fake(() => ({ status: 401, body: { error: { message: 'Invalid API key' } } }))
    const outcome = await axonautConnector.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 401)
    assert.match(outcome.message, /refuse les identifiants/)
  })

  it('dit une clé absente sans appeler Axonaut', async () => {
    const { seen, session } = fake(() => ({ status: 200 }))
    const outcome = await axonautConnector.test({ ...session, credentials: {} })
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /Clé d’API Axonaut absente/)
    assert.equal(seen.length, 0)
  })

  it('n’offre pas de factures brouillon : Axonaut ne crée que des factures définitives', () => {
    assert.equal(axonautConnector.invoices, undefined)
    assert.ok(axonautConnector.limits.some((line) => /factures définitives/.test(line)))
  })
})

describe('connecteur Axonaut — entreprises et contacts', () => {
  it('cherche par SIRET, puis SIREN, puis courriel d’un employé, puis nom exact', async () => {
    const { seen, session } = fake((call) => {
      if (on('GET', '/companies', call) && param(call, 'siret')) return { status: 200, body: [] }
      if (on('GET', '/employees', call)) return { status: 200, body: [{ id: 7, email: 'autre@exemple.fr', company_id: 99 }] }
      if (on('GET', '/companies', call) && param(call, 'search')) {
        return { status: 200, body: [{ id: 401, name: 'Atelier Martin et fils' }, { id: 412, name: 'atelier  martin' }] }
      }
      return undefined
    })
    const id = await axonautConnector.companies.find(session, {
      siret: '12345678900012',
      siren: '123456789',
      email: 'Contact@Atelier-Martin.fr',
      name: 'Atelier Martin',
    })
    assert.equal(id, '412')
    assert.equal(seen.length, 4)
    assert.equal(param(seen[0]!, 'siret'), '12345678900012')
    assert.equal(param(seen[1]!, 'siret'), '123456789')
    assert.equal(param(seen[2]!, 'email'), 'contact@atelier-martin.fr')
    assert.equal(param(seen[3]!, 'search'), 'Atelier Martin')
    assert.ok(seen.every((call) => call.headers.page === '1'))
  })

  it('revérifie le SIRET rendu, et s’arrête au premier trouvé', async () => {
    const { seen, session } = fake((call) =>
      on('GET', '/companies', call) ? { status: 200, body: [{ id: 5, siret: '12345678900099' }, { id: 6, siret: '123 456 789 00012' }] } : undefined,
    )
    assert.equal(await axonautConnector.companies.find(session, { siret: '12345678900012', siren: null, email: null, name: 'X' }), '6')
    assert.equal(seen.length, 1)
  })

  it('ne passe dans un filtre aucune valeur douteuse', async () => {
    const { seen, session } = fake(() => ({ status: 200, body: [] }))
    const found = await axonautConnector.companies.find(session, { siret: null, siren: null, email: "x'@b.fr;--", name: 'Martin (SARL) ; DROP' })
    assert.equal(found, undefined)
    assert.ok(seen.every((call) => !call.url.includes('DROP')))
  })

  it('crée l’entreprise : client, pays en toutes lettres, SIRET, courriel en commentaire', async () => {
    const { seen, session } = fake((call) => (on('POST', '/companies', call) ? { status: 200, body: { id: 412, name: 'Atelier Martin' } } : undefined))
    const id = await axonautConnector.companies.create(session, {
      name: 'Atelier Martin',
      siret: '12345678900012',
      siren: '123456789',
      vatNumber: 'FR12123456789',
      email: 'contact@atelier-martin.fr',
      phone: '04 00 00 00 00',
      addressLine1: '3 rue des Lilas',
      addressLine2: 'Bâtiment B',
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      customer: true,
    })
    assert.equal(id, '412')
    const body = seen[0]!.json as Record<string, unknown>
    assert.equal(body.name, 'Atelier Martin')
    assert.equal(body.is_customer, true)
    assert.equal(body.is_prospect, false)
    assert.equal(body.siret, '12345678900012')
    assert.equal(body.intracommunity_number, 'FR12123456789')
    assert.equal(body.address_street, '3 rue des Lilas\nBâtiment B')
    assert.equal(body.address_country, 'France')
    assert.match(String(body.comments), /contact@atelier-martin\.fr/)
  })

  it('retrouve le contact de cette entreprise par son adresse, et le crée rattaché', async () => {
    const { seen, session } = fake((call) => {
      if (on('GET', '/employees', call)) {
        return { status: 200, body: [{ id: 87, email: 'camille@exemple.fr', company_id: 99 }, { id: 88, email: 'Camille@exemple.fr', company_id: 412 }] }
      }
      if (on('POST', '/employees', call)) return { status: 200, body: { id: 120 } }
      return undefined
    })
    assert.equal(await axonautConnector.contacts.find(session, '412', 'camille@exemple.fr'), '88')
    assert.equal(await axonautConnector.contacts.create(session, '412', { firstName: 'Camille', lastName: 'Dupont', email: 'camille@exemple.fr', phone: null }), '120')
    assert.deepEqual(seen[1]!.json, { company_id: 412, firstname: 'Camille', lastname: 'Dupont', email: 'camille@exemple.fr' })
  })

  it('retrouve un produit par son code exact, prix et TVA convertis', async () => {
    const { session } = fake((call) =>
      on('GET', '/products', call)
        ? {
            status: 200,
            body: [
              { id: 488, product_code: 'tarif.salle.sal-mb.heure.promo', price: 1 },
              { id: 489, product_code: 'TARIF.SALLE.SAL-MB.HEURE', price: 26.3, tax_rate: 5.5 },
            ],
          }
        : undefined,
    )
    assert.deepEqual(await axonautConnector.products.find(session, 'tarif.salle.sal-mb.heure'), { id: '489', priceCents: 2630, vatRateBp: 550 })
  })
})

describe('connecteur Axonaut — devis', () => {
  it('crée le devis : montants HT en euros exacts, référence du site dans le chapitre des lignes', async () => {
    const { seen, session } = fake((call) => (on('POST', '/quotations', call) ? { status: 200, body: quotationReply } : undefined))
    const ref = await axonautConnector.quotes!.create(session, document)
    assert.deepEqual(ref, { id: '912', ref: 'D-2026-12-0007' })
    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0]!.json, {
      company_id: 412,
      date: '2026-12-01T12:00:00+00:00',
      expiry_date: '2026-12-31T12:00:00+00:00',
      comments: 'Merci de votre confiance.',
      products: [
        { id: 489, name: 'Salle Mont-Blanc — demi-journée', price: 129.9, tax_rate: 20, quantity: 3, chapter: 'Devis DV-2026-0001 — Salle Mont-Blanc' },
        {
          name: 'Café d’accueil',
          description: '10 personnes',
          price: 10.05,
          tax_rate: 5.5,
          quantity: 1.5,
          chapter: 'Devis DV-2026-0001 — Salle Mont-Blanc',
          discount_percent: 12.5,
        },
      ],
    })
  })

  it('range la note interne en note de l’entreprise', async () => {
    const { seen, session } = fake((call) => {
      if (on('POST', '/quotations', call)) return { status: 200, body: quotationReply }
      if (on('POST', '/events', call)) return { status: 200, body: { id: 5 } }
      return undefined
    })
    await axonautConnector.quotes!.create(session, { ...document, privateNote: 'Ligne café sans prix : à relire.' })
    const note = seen[1]!.json as Record<string, unknown>
    assert.equal(note.company_id, 412)
    assert.equal(note.nature, 6)
    assert.equal(note.content, 'Ligne café sans prix : à relire.')
    assert.match(String(note.title), /D-2026-12-0007/)
  })

  it('dit lisiblement un refus d’Axonaut, avec le corps envoyé', async () => {
    const { session } = fake(() => ({ status: 400, body: { error: { message: 'company_id : company not found' } } }))
    await assert.rejects(axonautConnector.quotes!.create(session, document), (error: unknown) => {
      assert.ok(error instanceof CrmApiError)
      assert.match(error.message, /^Création du devis : réponse 400 de Axonaut — company_id : company not found\.$/)
      assert.equal(error.endpoint, 'POST /api/v2/quotations')
      assert.equal((error.sent as { company_id: number }).company_id, 412)
      assert.doesNotMatch(error.message, /cle-secrete/)
      return true
    })
  })

  it('un titre sans la référence la reçoit en tête du chapitre', () => {
    assert.equal(chapterOf({ reference: 'DV-2026-0002', title: 'Salle Mont-Blanc' }), 'DV-2026-0002 — Salle Mont-Blanc')
    assert.equal(mentionsReference('Devis DV-2026-00011 — X', 'DV-2026-0001'), false)
    assert.equal(mentionsReference('Devis DV-2026-0001-2', 'DV-2026-0001'), false)
    assert.equal(mentionsReference('Devis DV-2026-0001 — X', 'DV-2026-0001'), true)
  })

  it('retrouve un devis par la référence du site, page après page', async () => {
    const { seen, session } = fake((call) => {
      if (!on('GET', '/quotations', call)) return undefined
      if (call.headers.page === '1') return { status: 200, body: [{ id: 900, number: 'D-1', quotation_lines: [{ chapter: 'Devis DV-2026-00012' }] }] }
      if (call.headers.page === '2') return { status: 200, body: [quotationReply] }
      return { status: 200, body: [] }
    })
    assert.deepEqual(await axonautConnector.quotes!.find(session, 'DV-2026-0001'), { id: '912', ref: 'D-2026-12-0007' })
    assert.equal(seen.length, 2)
    assert.match(param(seen[0]!, 'date_after') ?? '', /^\d{4}-\d{2}-\d{2}$/)
  })

  it('rend « introuvable » après la dernière page', async () => {
    const { seen, session } = fake((call) => (call.headers.page === '1' ? { status: 200, body: [{ id: 1, quotation_lines: [] }] } : { status: 200, body: [] }))
    assert.equal(await axonautConnector.quotes!.find(session, 'DV-2026-0001'), undefined)
    assert.equal(seen.length, 2)
  })

  it('lit l’issue du devis : accepté, refusé, en attente, supprimé', async () => {
    const statuses: Record<string, Reply> = {
      '1': { status: 200, body: { id: 1, status: 'accepted' } },
      '2': { status: 200, body: { id: 2, status: 'refused' } },
      '3': { status: 200, body: { id: 3, status: 'pending' } },
      '4': { status: 404, body: { error: { message: 'Quotation not found' } } },
    }
    const { session } = fake((call) => statuses[new URL(call.url).pathname.split('/').at(-1)!])
    assert.equal(await axonautConnector.quotes!.outcome(session, '1'), 'accepted')
    assert.equal(await axonautConnector.quotes!.outcome(session, '2'), 'refused')
    assert.equal(await axonautConnector.quotes!.outcome(session, '3'), 'open')
    assert.equal(await axonautConnector.quotes!.outcome(session, '4'), 'missing')
  })

  it('reporte l’acceptation, avec une note sur l’entreprise ; sans effet si déjà acceptée', async () => {
    let status = 'pending'
    const { seen, session } = fake((call) => {
      if (on('GET', '/quotations/912', call)) return { status: 200, body: { ...quotationReply, status } }
      if (on('PATCH', '/quotations/912/accepted', call)) {
        status = 'accepted'
        return { status: 200, body: { ...quotationReply, status } }
      }
      if (on('POST', '/events', call)) return { status: 200, body: { id: 6 } }
      return undefined
    })
    await axonautConnector.quotes!.close!(session, '912', true, 'Accepté par Camille Dupont le 01/12/2026.')
    assert.deepEqual(
      seen.map((call) => `${call.method} ${new URL(call.url).pathname}`),
      ['GET /api/v2/quotations/912', 'PATCH /api/v2/quotations/912/accepted', 'POST /api/v2/events'],
    )
    await axonautConnector.quotes!.close!(session, '912', true, 'encore')
    assert.equal(seen.length, 4)
  })
})

describe('connecteur Axonaut — lectures', () => {
  const companies = [
    {
      id: 412,
      name: 'Atelier Martin',
      address_street: '3 rue des Lilas\nBâtiment B',
      address_zip_code: '69002',
      address_city: 'Lyon',
      address_country: 'France',
      is_prospect: false,
      is_customer: true,
      thirdparty_code: '411MART',
      intracommunity_number: 'FR12123456789',
      siret: '123 456 789 00012',
      is_disabled: false,
      employees: [
        { id: 88, firstname: 'Camille', lastname: 'Dupont', email: 'camille@exemple.fr', phone_number: '0102030405', job: 'Gérante', is_billing_contact: true, company_id: 412 },
      ],
    },
    { id: 413, name: 'Fournitures Durand', is_prospect: false, is_customer: false },
    { id: 414, name: 'Studio Nord', is_prospect: true, is_customer: false, address_country: 'Belgique', siret: '' },
    { id: 415, name: '', is_customer: true },
  ]

  it('rend une page de tiers que readThirdParty accepte', async () => {
    const { seen, session } = fake((call) => (on('GET', '/companies', call) && call.headers.page === '1' ? { status: 200, body: companies } : undefined))
    const page = await axonautConnector.pull.third_parties!(session, { since: null, page: null })
    assert.equal(page.items.length, 2)
    assert.deepEqual(page.skipped, ['Entreprise 415 sans nom : écartée.'])
    assert.equal(page.next, 'a:2:0')
    assert.equal(param(seen[0]!, 'is_disabled'), null)

    const first = readThirdParty(page.items[0])
    assert.ok(first.ok, first.ok ? '' : first.message)
    assert.equal(first.value.crmId, '412')
    assert.ok(!first.value.removed)
    if (!first.value.removed) {
      assert.equal(first.value.fields.siret, '12345678900012')
      assert.equal(first.value.fields.status, 'active')
      assert.equal(first.value.fields.email, 'camille@exemple.fr')
      assert.equal(first.value.fields.addressLine2, 'Bâtiment B')
      assert.equal(first.value.fields.country, 'FR')
      assert.equal(first.value.contacts?.[0]?.fullName, 'Camille Dupont')
      assert.equal(first.value.contacts?.[0]?.isBilling, true)
    }
    const second = readThirdParty(page.items[1])
    assert.ok(second.ok && !second.value.removed && second.value.fields.status === 'prospect' && second.value.fields.country === 'BE')
  })

  it('passe des entreprises actives aux archivées (« ferme »), puis s’arrête', async () => {
    const { seen, session } = fake((call) => {
      if (!on('GET', '/companies', call)) return undefined
      if (param(call, 'is_disabled') === 'true' && call.headers.page === '1') return { status: 200, body: [{ id: 420, name: 'Ancienne SARL', is_customer: true, is_disabled: true }] }
      return { status: 200, body: [] }
    })
    const end = await axonautConnector.pull.third_parties!(session, { since: null, page: 'a:5:0' })
    assert.deepEqual(end, { items: [], next: 'd:1:0' })
    const archived = await axonautConnector.pull.third_parties!(session, { since: null, page: end.next })
    assert.equal(archived.next, 'd:2:0')
    const read = readThirdParty(archived.items[0])
    assert.ok(read.ok && !read.value.removed && read.value.fields.status === 'inactive')
    const done = await axonautConnector.pull.third_parties!(session, { since: null, page: archived.next })
    assert.equal(done.next, null)
    assert.equal(seen[1]!.headers.page, '1')
  })

  it('découpe une page d’Axonaut en tranches de 100 au plus', async () => {
    const products = Array.from({ length: 250 }, (_, index) => ({ id: index + 1, product_code: `svc-${index + 1}`, name: `Service ${index + 1}`, type: 'Service', price: 10 }))
    const { seen, session } = fake((call) => (on('GET', '/products', call) ? { status: 200, body: call.headers.page === '1' ? products : [] } : undefined))
    const first = await axonautConnector.pull.products!(session, { since: null, page: null })
    assert.equal(first.items.length, 100)
    assert.equal(first.next, '1:100')
    const second = await axonautConnector.pull.products!(session, { since: null, page: first.next })
    assert.equal(second.items[0]!.ref, 'svc-101')
    const third = await axonautConnector.pull.products!(session, { since: null, page: second.next })
    assert.equal(third.items.length, 50)
    assert.equal(third.next, '2:0')
    const last = await axonautConnector.pull.products!(session, { since: null, page: third.next })
    assert.deepEqual(last, { items: [], next: null })
    assert.equal(param(seen[0]!, 'with_disabled'), 'true')
  })

  it('lit un produit : référence, prix en centimes, TVA, service, mensuel, désactivé', async () => {
    const { session } = fake(() => ({
      status: 200,
      body: [
        { id: 7, product_code: 'domiciliation-premium', name: 'Domiciliation premium', price: 49.9, tax_rate: 20, type: 'Service', unit: 'mois', disabled: true },
        { id: 8, product_code: '', name: 'Produit créé par une ligne libre', price: 3 },
      ],
    }))
    const page = await axonautConnector.pull.products!(session, { since: null, page: '1:0' })
    assert.deepEqual(page.items, [
      {
        crmId: '7',
        ref: 'domiciliation-premium',
        label: 'Domiciliation premium',
        description: null,
        priceCents: 4990,
        vatRateBp: 2000,
        isService: true,
        monthly: true,
        active: false,
        removed: false,
      },
    ])
  })

  it('rend les factures émises que readCrmInvoice accepte, filtrées par date de mise à jour', async () => {
    const invoices = [
      {
        id: 1834,
        number: 'FAC2026-11-00042',
        date: '2026-11-30',
        due_date: '2026-12-30',
        total: 144,
        tax_amount: 24,
        outstanding_amount: 44,
        currency: 'EUR',
        public_path: 'https://axonaut.com/public/invoice/pdf/XDJC51321',
        company: { id: 412, name: 'Atelier Martin' },
      },
      { id: 1835, number: 'FAC2026-11-00043', date: '2026-11-30', paid_date: '2026-12-01', total: 60, tax_amount: 10, outstanding_amount: 0, company: { id: 412 } },
      { id: 1836, number: 'AV2026-11-00001', date: '2026-11-30', total: -12, tax_amount: -2, company: { id: 412 } },
      { id: 1837, number: 'FAC2026-11-00044', total: 10, company: { id: 412 } },
    ]
    const { seen, session } = fake((call) => (on('GET', '/invoices', call) ? { status: 200, body: invoices } : undefined))
    const page = await axonautConnector.pull.invoices!(session, { since: new Date('2026-12-01T08:00:00Z'), page: null })
    assert.equal(param(seen[0]!, 'updated_after'), '30/11/2026')
    assert.equal(page.items.length, 3)
    assert.equal(page.skipped?.length, 1)

    const unpaid = readCrmInvoice(page.items[0])
    assert.ok(unpaid.ok && !unpaid.value.removed)
    if (unpaid.ok && !unpaid.value.removed) {
      assert.equal(unpaid.value.thirdPartyCrmId, '412')
      assert.equal(unpaid.value.fields.totalExclTaxCents, 12_000)
      assert.equal(unpaid.value.fields.totalInclTaxCents, 14_400)
      assert.equal(unpaid.value.fields.amountDueCents, 4_400)
      assert.equal(unpaid.value.fields.status, 'unpaid')
      assert.equal(unpaid.value.fields.pdfUrl, 'https://axonaut.com/public/invoice/pdf/XDJC51321')
    }
    const paid = readCrmInvoice(page.items[1])
    assert.ok(paid.ok && !paid.value.removed && paid.value.fields.status === 'paid')
    const credit = readCrmInvoice(page.items[2])
    assert.ok(credit.ok && !credit.value.removed && credit.value.fields.kind === 'credit_note' && credit.value.fields.totalInclTaxCents === 1_200)
  })

  it('ne rend en contrats que les commandes récurrentes d’un bureau, d’une boîte ou d’une domiciliation', async () => {
    const contracts = [
      {
        id: 57,
        reference: 'CMD-2026-0003',
        company: { id: 412 },
        contract_forecasts: [{ id: 1, start_date: '2026-11-01', end_date: null, frequency_in_months: 1, pre_tax_amount: 450, total_amount: 540 }],
        products: [{ product_code: 'tarif.bureau.bur-12.mois' }],
      },
      { id: 58, company: { id: 412 }, contract_forecasts: [], products: [{ product_code: 'tarif.salle.sal-mb.heure' }] },
      {
        id: 59,
        company: { id: 414 },
        contract_forecasts: [{ start_date: '2025-01-01', end_date: '2025-12-31', frequency_in_months: 3, pre_tax_amount: 90, total_amount: 108 }],
        products: [{ product_code: 'domiciliation-standard' }],
      },
      { id: 60, company: { id: 412 }, contract_forecasts: [{ start_date: '2026-01-01', frequency_in_months: 1, pre_tax_amount: 10 }], products: [{ product_code: 'cafe' }] },
    ]
    const { seen, session } = fake((call) => (on('GET', '/contracts', call) ? { status: 200, body: contracts } : undefined))
    const page = await axonautConnector.pull.contracts!(session, { since: null, page: null })
    assert.equal(param(seen[0]!, 'updated_after'), null)
    assert.equal(page.items.length, 2)
    assert.equal(page.skipped?.length, 1)

    const office = readCrmContract(page.items[0])
    assert.ok(office.ok && !office.value.removed)
    if (office.ok && !office.value.removed) {
      assert.equal(office.value.resourceCode, 'bur-12')
      assert.equal(office.value.fields.contractType, 'bureau')
      assert.equal(office.value.fields.amountCents, 45_000)
      assert.equal(office.value.fields.billingPeriod, 'monthly')
      assert.equal(office.value.fields.vatRateBp, 2000)
      assert.equal(office.value.fields.status, 'active')
    }
    const ended = readCrmContract(page.items[1])
    assert.ok(ended.ok && !ended.value.removed && ended.value.fields.status === 'terminated' && ended.value.fields.reference === 'AXO-59')
  })

  it('reconnaît les références de tarif et les pays', () => {
    assert.deepEqual(contractKindOf('tarif.boite_aux_lettres.bal-04.mois'), { type: 'domiciliation', ressource: 'bal-04' })
    assert.deepEqual(contractKindOf('tarif.bureau.mois'), { type: 'bureau', ressource: null })
    assert.equal(contractKindOf('tarif.salle.heure'), undefined)
    assert.equal(countryCode('France'), 'FR')
    assert.equal(countryCode('Royaume-Uni'), 'GB')
    assert.equal(countryCode('Germany'), 'DE')
    assert.equal(countryCode('Atlantide'), null)
  })
})
