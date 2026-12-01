import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import type { CrmRequest } from '../adresse.ts'
import { readCrmInvoice } from '../factures.ts'
import { CrmApiError, type CrmApiSession, type CrmDocumentInput, type CrmLineInput } from './commun.ts'
import { invoiceStatusOf, quoteOutcomeOf, readCursor, zohoConnector, zohoCriteria, zohoCriterionValue, zohoDateTime } from './zoho.ts'

/**
 * Le connecteur Zoho CRM (ADR 102) : ce qu'il demande à Zoho, ce qu'il
 * comprend des réponses, ce qu'il rend au moteur.
 */

type Seen = { url: string; method: string; headers: Record<string, string>; json?: unknown; form?: Record<string, string> }
type Reply = { status: number; body?: unknown }

const TOKEN_REPLY: Reply = {
  status: 200,
  body: { access_token: 'jeton-acces', api_domain: 'https://www.zohoapis.eu', token_type: 'Bearer', expires_in: 3600 },
}

let sessions = 0

/**
 * Un double de Zoho : chaque route est « MÉTHODE morceau-d’adresse » ; une
 * liste de réponses se consomme dans l'ordre (la dernière reste). Chaque
 * session a ses propres identifiants : le jeton gardé en mémoire ne passe pas
 * d'un test à l'autre.
 */
function fakeZoho(routes: Record<string, Reply | Reply[]>, credentials: Record<string, string> = {}) {
  const seen: Seen[] = []
  const queues = new Map(Object.entries({ 'POST /oauth/v2/token': TOKEN_REPLY, ...routes }).map(([key, value]) => [key, Array.isArray(value) ? [...value] : [value]]))
  const request: CrmRequest = async ({ url, method, headers, json, form }) => {
    seen.push({ url, method, headers, json, form })
    const target = `${method} ${decodeURIComponent(url)}`
    // La route la plus précise d'abord.
    const key = [...queues.keys()].sort((a, b) => b.length - a.length).find((pattern) => {
      const [verb, ...rest] = pattern.split(' ')
      return target.startsWith(`${verb} `) && target.includes(rest.join(' '))
    })
    const queue = key ? queues.get(key)! : []
    const reply = (queue.length > 1 ? queue.shift() : queue[0]) ?? { status: 500, body: 'rien de prévu' }
    const text = reply.body === undefined ? '' : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
    return { status: reply.status, text: async () => text }
  }
  sessions += 1
  const session: CrmApiSession = {
    credentials: { region: 'eu', clientId: `1000.client${sessions}`, clientSecret: 'secret-client', refreshToken: 'jeton-rafraichissement', ...credentials },
    request,
  }
  return { seen, session, api: () => seen.filter((call) => !call.url.includes('/oauth/')) }
}

const line = (overrides: Partial<CrmLineInput> = {}): CrmLineInput => ({
  label: 'Salle Mont-Blanc — demi-journée',
  description: null,
  quantity: 3,
  unitPriceCents: 1250,
  vatRateBp: 2000,
  discountBp: 1000,
  productId: '5550001',
  ...overrides,
})

const quote = (overrides: Partial<CrmDocumentInput> = {}): CrmDocumentInput => ({
  reference: 'DV-2026-0001',
  companyId: '4440001',
  contactId: '3330001',
  title: 'Salle Mont-Blanc',
  issuedOn: '2026-12-01',
  validUntil: '2026-12-31',
  currency: 'EUR',
  publicNote: 'Merci de votre confiance.',
  privateNote: 'À relire.',
  lines: [line()],
  ...overrides,
})

const TAXES: Reply = { status: 200, body: { taxes: [{ id: '1', name: 'TVA 20', display_label: 'TVA 20', value: 20 }, { id: '2', name: 'TVA 10', value: 10.0 }] } }
const CREATED = (id: string): Reply => ({ status: 201, body: { data: [{ code: 'SUCCESS', status: 'success', message: 'record added', details: { id } }] } })

describe('Zoho CRM — jeton', () => {
  it('demande le jeton une fois, à la région du compte, et appelle le domaine d’API qu’il rend', async () => {
    const { seen, session, api } = fakeZoho({
      'GET /crm/v8/org': { status: 200, body: { org: [{ company_name: 'Centre Lyon' }] } },
      'GET /crm/v8/Products/search': { status: 204 },
    })
    assert.equal((await zohoConnector.test(session)).ok, true)
    assert.equal(await zohoConnector.products.find(session, 'tarif.salle.heure'), undefined)
    const tokenCalls = seen.filter((call) => call.url.includes('/oauth/v2/token'))
    assert.equal(tokenCalls.length, 1)
    assert.equal(tokenCalls[0]!.url, 'https://accounts.zoho.eu/oauth/v2/token')
    assert.deepEqual(tokenCalls[0]!.form, {
      grant_type: 'refresh_token',
      client_id: session.credentials.clientId,
      client_secret: 'secret-client',
      refresh_token: 'jeton-rafraichissement',
    })
    assert.equal(api().length, 2)
    for (const call of api()) {
      assert.ok(call.url.startsWith('https://www.zohoapis.eu/crm/v8/'))
      assert.equal(call.headers.authorization, 'Zoho-oauthtoken jeton-acces')
    }
  })

  it('suit la région choisie, et n’envoie jamais le jeton à un domaine qui n’est pas celui de Zoho', async () => {
    const { seen, session } = fakeZoho(
      {
        'POST /oauth/v2/token': { status: 200, body: { access_token: 'jeton', api_domain: 'https://zohoapis.exemple.fr', expires_in: 3600 } },
        'GET /crm/v8/org': { status: 200, body: { org: [{}] } },
      },
      { region: 'com' },
    )
    assert.equal((await zohoConnector.test(session)).ok, true)
    assert.equal(seen[0]!.url, 'https://accounts.zoho.com/oauth/v2/token')
    assert.equal(seen[1]!.url, 'https://www.zohoapis.com/crm/v8/org')
  })

  it('redemande le jeton une fois quand Zoho le refuse avant l’heure', async () => {
    const { seen, session } = fakeZoho({
      'GET /crm/v8/org': [{ status: 401, body: { code: 'INVALID_TOKEN', message: 'invalid oauth token' } }, { status: 200, body: { org: [{}] } }],
    })
    assert.equal((await zohoConnector.test(session)).ok, true)
    assert.equal(seen.filter((call) => call.url.includes('/oauth/')).length, 2)
  })

  it('date If-Modified-Since au format de Zoho', () => {
    assert.equal(zohoDateTime(new Date('2026-12-01T09:30:15.123Z')), '2026-12-01T09:30:15+00:00')
  })
})

describe('Zoho CRM — test de connexion', () => {
  it('réussit et nomme l’organisation', async () => {
    const { session } = fakeZoho({ 'GET /crm/v8/org': { status: 200, body: { org: [{ company_name: 'Centre Lyon' }] } } })
    const outcome = await zohoConnector.test(session)
    assert.deepEqual(outcome, { ok: true, statusCode: 200, message: 'Connexion à Zoho CRM réussie (organisation « Centre Lyon »).' })
  })

  it('dit un jeton de rafraîchissement refusé (Zoho répond 200 avec « error »), sans jamais citer de secret', async () => {
    const { session, api } = fakeZoho({ 'POST /oauth/v2/token': { status: 200, body: { error: 'invalid_code' } } })
    const outcome = await zohoConnector.test(session)
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /jeton de rafraîchissement refusé/)
    assert.doesNotMatch(outcome.message, /secret-client|jeton-rafraichissement/)
    assert.equal(api().length, 0)
  })

  it('dit un Client Secret refusé', async () => {
    const { session } = fakeZoho({ 'POST /oauth/v2/token': { status: 200, body: { error: 'invalid_client' } } })
    assert.match((await zohoConnector.test(session)).message, /Client ID ou Client Secret refusé/)
  })

  it('dit des droits manquants (scope) sans redemander le jeton', async () => {
    const { seen, session } = fakeZoho({ 'GET /crm/v8/org': { status: 401, body: { code: 'OAUTH_SCOPE_MISMATCH', message: 'invalid oauth scope' } } })
    const outcome = await zohoConnector.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 401)
    assert.match(outcome.message, /scopes/)
    assert.equal(seen.filter((call) => call.url.includes('/oauth/')).length, 1)
  })

  it('refuse une région inconnue et un identifiant manquant sans appeler', async () => {
    const { seen, session } = fakeZoho({}, { region: 'mars' })
    assert.match((await zohoConnector.test(session)).message, /Région Zoho « mars » inconnue/)
    const { session: sansCle } = fakeZoho({}, { refreshToken: '' })
    assert.match((await zohoConnector.test(sansCle)).message, /Jeton de rafraîchissement manquant/)
    assert.equal(seen.length, 0)
  })
})

describe('Zoho CRM — critères de recherche', () => {
  it('échappe parenthèses et virgules d’une barre oblique inverse', () => {
    assert.equal(zohoCriteria('Account_Name', 'equals', 'Martin (SARL), Lyon'), '((Account_Name:equals:Martin \\(SARL\\)\\, Lyon))')
    assert.equal(zohoCriteria('Email', 'equals', 'claire@exemple.fr'), '((Email:equals:claire@exemple.fr))')
  })

  it('ne cherche ni une valeur hors du jeu admis, ni une valeur d’un caractère', () => {
    assert.equal(zohoCriterionValue('a'), undefined)
    assert.equal(zohoCriterionValue('x\\y'), undefined)
    assert.equal(zohoCriterionValue('a:b'), undefined)
    assert.equal(zohoCriterionValue('nom;drop'), undefined)
    // Une valeur qui tenterait de fermer le critère reste une valeur : ses parenthèses sont échappées.
    assert.equal(zohoCriterionValue('x)or(Email'), 'x\\)or\\(Email')
  })

  it('encode la valeur échappée dans l’adresse, comme l’exemple de la documentation (%5C%2C)', async () => {
    const { session, api } = fakeZoho({ 'GET /crm/v8/Accounts/search': { status: 204 } })
    assert.equal(await zohoConnector.companies.find(session, { siret: null, siren: null, email: null, name: 'Burns,B (Lyon)' }), undefined)
    assert.ok(api()[0]!.url.includes('criteria=((Account_Name%3Aequals%3ABurns%5C%2CB%20%5C(Lyon%5C)))&'), api()[0]!.url)
  })

  it('n’appelle pas Zoho pour une valeur non cherchable', async () => {
    const { session, api } = fakeZoho({})
    assert.equal(await zohoConnector.companies.find(session, { siret: null, siren: null, email: 'a:b@c.fr', name: 'x' }), undefined)
    assert.equal(api().length, 0)
  })
})

describe('Zoho CRM — entreprises et contacts', () => {
  it('cherche par SIRET (champ réglé), puis adresse d’un contact, puis nom exact', async () => {
    const { session, api } = fakeZoho(
      {
        'GET /crm/v8/Accounts/search?criteria=((SIRET:equals': { status: 204 },
        'GET /crm/v8/Contacts/search': { status: 200, body: { data: [{ id: '1', Email: 'autre@exemple.fr', Account_Name: { id: '9' } }] } },
        'GET /crm/v8/Accounts/search?criteria=((Account_Name:equals': {
          status: 200,
          body: { data: [{ id: '777', Account_Name: 'Atelier Martin Lyon' }, { id: '778', Account_Name: 'atelier martin' }] },
        },
      },
      { siretField: 'SIRET' },
    )
    const id = await zohoConnector.companies.find(session, { siret: '12345678900012', siren: '123456789', email: 'claire@exemple.fr', name: 'Atelier Martin' })
    assert.equal(id, '778')
    const urls = api().map((call) => decodeURIComponent(call.url))
    assert.equal(urls.length, 3)
    assert.match(urls[0]!, /criteria=\(\(SIRET:equals:12345678900012\)\)/)
    assert.match(urls[1]!, /Contacts\/search\?criteria=\(\(Email:equals:claire@exemple\.fr\)\)/)
    assert.match(urls[2]!, /criteria=\(\(Account_Name:equals:Atelier Martin\)\)/)
  })

  it('retrouve l’entreprise par l’adresse de son contact', async () => {
    const { session, api } = fakeZoho({
      'GET /crm/v8/Contacts/search': { status: 200, body: { data: [{ id: '1', Email: 'Claire@Exemple.fr', Account_Name: { id: '4440001', name: 'Atelier' } }] } },
    })
    assert.equal(await zohoConnector.companies.find(session, { siret: '12345678900012', siren: null, email: 'claire@exemple.fr', name: 'Atelier' }), '4440001')
    // Sans champ SIRET réglé, le SIRET n'est pas cherché.
    assert.equal(api().length, 1)
  })

  it('crée le compte : type de compte, adresse de facturation, SIRET dans son champ, sans workflow', async () => {
    const { session, api } = fakeZoho({ 'POST /crm/v8/Accounts': CREATED('4440002') }, { siretField: 'SIRET' })
    const id = await zohoConnector.companies.create(session, {
      name: 'Atelier Martin',
      siret: '12345678900012',
      siren: '123456789',
      vatNumber: 'FR12123456789',
      email: 'contact@atelier.fr',
      phone: '04 00 00 00 00',
      addressLine1: '3 rue des Lilas',
      addressLine2: 'Bâtiment B',
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      customer: true,
    })
    assert.equal(id, '4440002')
    assert.deepEqual(api()[0]!.json, {
      data: [
        {
          Account_Name: 'Atelier Martin',
          Account_Type: 'Customer',
          Phone: '04 00 00 00 00',
          Billing_Street: '3 rue des Lilas, Bâtiment B',
          Billing_Code: '69002',
          Billing_City: 'Lyon',
          Billing_Country: 'FR',
          SIRET: '12345678900012',
          Description: 'TVA intracommunautaire : FR12123456789',
        },
      ],
      trigger: [],
    })
  })

  it('rend la fiche existante quand une règle de doublon de Zoho refuse la création', async () => {
    const { session } = fakeZoho({
      'POST /crm/v8/Accounts': {
        status: 400,
        body: { data: [{ code: 'DUPLICATE_DATA', status: 'error', message: 'duplicate data', details: { api_name: 'Account_Name', duplicate_record: { id: '4440003' } } }] },
      },
    })
    assert.equal(await zohoConnector.companies.create(session, companyInput()), '4440003')
  })

  it('lève une erreur lisible quand Zoho refuse l’enregistrement', async () => {
    const { session } = fakeZoho({
      'POST /crm/v8/Accounts': { status: 400, body: { data: [{ code: 'MANDATORY_NOT_FOUND', status: 'error', message: 'required field not found', details: { api_name: 'Account_Name' } }] } },
    })
    await assert.rejects(zohoConnector.companies.create(session, companyInput()), (error: unknown) => {
      assert.ok(error instanceof CrmApiError)
      assert.match(error.message, /Création de l’entreprise : Zoho CRM refuse l’enregistrement \(required field not found — Account_Name\)/)
      return true
    })
  })

  it('cherche le contact de l’entreprise, et crée un contact rattaché', async () => {
    const { session, api } = fakeZoho({
      'GET /crm/v8/Contacts/search': {
        status: 200,
        body: { data: [{ id: '1', Email: 'claire@exemple.fr', Account_Name: { id: '9' } }, { id: '2', Email: 'claire@exemple.fr', Account_Name: { id: '4440001' } }] },
      },
      'POST /crm/v8/Contacts': CREATED('3330009'),
    })
    assert.equal(await zohoConnector.contacts.find(session, '4440001', 'claire@exemple.fr'), '2')
    assert.equal(await zohoConnector.contacts.create(session, '4440001', { firstName: 'Claire', lastName: 'Dupont', email: 'claire@exemple.fr', phone: null }), '3330009')
    assert.deepEqual(api()[1]!.json, {
      data: [{ Last_Name: 'Dupont', First_Name: 'Claire', Email: 'claire@exemple.fr', Account_Name: { id: '4440001' } }],
      trigger: [],
    })
  })
})

function companyInput() {
  return {
    name: 'Atelier Martin',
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
  }
}

describe('Zoho CRM — produits', () => {
  it('retrouve un produit par son code exact, avec prix et TVA', async () => {
    const { session } = fakeZoho({
      'GET /crm/v8/Products/search': {
        status: 200,
        body: {
          data: [
            { id: '1', Product_Code: 'tarif.salle.heure.bis', Unit_Price: 1 },
            { id: '5550001', Product_Code: 'TARIF.SALLE.HEURE', Unit_Price: 42.5, Tax: ['TVA 20'] },
          ],
        },
      },
      'GET /crm/v8/org/taxes': TAXES,
    })
    assert.deepEqual(await zohoConnector.products.find(session, 'tarif.salle.heure'), { id: '5550001', priceCents: 4250, vatRateBp: 2000 })
  })
})

describe('Zoho CRM — devis', () => {
  it('crée le devis : sujet qui commence par la référence, lignes aux montants exacts, taxe nommée', async () => {
    const { session, api } = fakeZoho({ 'GET /crm/v8/org/taxes': TAXES, 'POST /crm/v8/Quotes': CREATED('6660001') })
    const ref = await zohoConnector.quotes!.create(
      session,
      quote({ lines: [line(), line({ quantity: 1.5, unitPriceCents: 4000, discountBp: null, vatRateBp: 1000, description: 'Vidéoprojecteur' })] }),
    )
    assert.deepEqual(ref, { id: '6660001', ref: null })
    const sent = api().find((call) => call.method === 'POST')!.json as { data: Record<string, unknown>[]; trigger: unknown[] }
    assert.deepEqual(sent.trigger, [])
    const record = sent.data[0]!
    assert.equal(record.Subject, 'DV-2026-0001 — Salle Mont-Blanc')
    assert.deepEqual(record.Account_Name, { id: '4440001' })
    assert.deepEqual(record.Contact_Name, { id: '3330001' })
    assert.equal(record.Quote_Stage, 'Draft')
    assert.equal(record.Valid_Till, '2026-12-31')
    assert.equal(record.Terms_and_Conditions, 'Merci de votre confiance.')
    assert.deepEqual(record.Quoted_Items, [
      // 3 × 12,50 € = 37,50 € ; remise de 10 % = 3,75 € ; HT 33,75 €.
      {
        Product_Name: { id: '5550001' },
        Quantity: 3,
        List_Price: 12.5,
        Discount: 3.75,
        Description: 'Salle Mont-Blanc — demi-journée',
        Line_Tax: [{ name: 'TVA 20', percentage: 20 }],
      },
      // 1,5 × 40,00 € : une ligne de quantité 1 à 60,00 €, le détail dans la description.
      {
        Product_Name: { id: '5550001' },
        Quantity: 1,
        List_Price: 60,
        Discount: 0,
        Description: 'Salle Mont-Blanc — demi-journée\nVidéoprojecteur\n1.5 × 40.00 EUR',
        Line_Tax: [{ name: 'TVA 10', percentage: 10 }],
      },
    ])
  })

  it('range la référence dans le champ réglé plutôt que de la chercher dans le sujet', async () => {
    const { session, api } = fakeZoho(
      {
        'GET /crm/v8/org/taxes': TAXES,
        'POST /crm/v8/Quotes': CREATED('6660002'),
        'GET /crm/v8/Quotes/search': { status: 200, body: { data: [{ id: '6660002', Reference_site: 'DV-2026-0001', Quote_Number: '17' }] } },
      },
      { siteReferenceField: 'Reference_site' },
    )
    await zohoConnector.quotes!.create(session, quote({ title: 'Devis DV-2026-0001 — Salle' }))
    const record = (api()[1]!.json as { data: Record<string, unknown>[] }).data[0]!
    assert.equal(record.Reference_site, 'DV-2026-0001')
    assert.equal(record.Subject, 'DV-2026-0001 — Devis DV-2026-0001 — Salle')
    assert.deepEqual(await zohoConnector.quotes!.find(session, 'DV-2026-0001'), { id: '6660002', ref: '17' })
    assert.match(decodeURIComponent(api()[2]!.url), /criteria=\(\(Reference_site:equals:DV-2026-0001\)\)/)
  })

  it('refuse, avant tout envoi, une ligne sans produit quand aucun produit « ligne libre » n’est réglé', async () => {
    const { session, api } = fakeZoho({})
    await assert.rejects(zohoConnector.quotes!.create(session, quote({ lines: [line({ productId: null, label: 'Café' })] })), /ligne « Café » n’a pas de produit/)
    assert.equal(api().length, 0)
  })

  it('met les lignes sans produit sur le produit « ligne libre » réglé', async () => {
    const { session, api } = fakeZoho(
      {
        'GET /crm/v8/Products/search': { status: 200, body: { data: [{ id: '5559999', Product_Code: 'LIGNE-LIBRE', Unit_Price: 0 }] } },
        'GET /crm/v8/org/taxes': TAXES,
        'POST /crm/v8/Quotes': CREATED('6660003'),
      },
      { freeLineProductCode: 'LIGNE-LIBRE' },
    )
    await zohoConnector.quotes!.create(session, quote({ lines: [line({ productId: null, label: 'Café', quantity: 2, unitPriceCents: 250, discountBp: null })] }))
    const item = ((api().at(-1)!.json as { data: Record<string, unknown>[] }).data[0]!.Quoted_Items as Record<string, unknown>[])[0]!
    assert.deepEqual(item, { Product_Name: { id: '5559999' }, Quantity: 2, List_Price: 2.5, Discount: 0, Description: 'Café', Line_Tax: [{ name: 'TVA 20', percentage: 20 }] })
  })

  it('dit la taxe manquante dans Zoho', async () => {
    const { session } = fakeZoho({ 'GET /crm/v8/org/taxes': TAXES })
    await assert.rejects(zohoConnector.quotes!.create(session, quote({ lines: [line({ vatRateBp: 550 })] })), /aucune taxe de 5,5 % dans Zoho CRM/)
  })

  it('retrouve le devis par le début de son sujet, à la référence exacte', async () => {
    const { session, api } = fakeZoho({
      'GET /crm/v8/Quotes/search': {
        status: 200,
        body: {
          data: [
            { id: '1', Subject: 'DV-2026-00012 — Autre' },
            { id: '6660001', Subject: 'DV-2026-0001 — Salle Mont-Blanc', Quote_Number: 'Q-42' },
          ],
        },
      },
    })
    assert.deepEqual(await zohoConnector.quotes!.find(session, 'DV-2026-0001'), { id: '6660001', ref: 'Q-42' })
    assert.match(decodeURIComponent(api()[0]!.url), /criteria=\(\(Subject:starts_with:DV-2026-0001\)\)/)
    const { session: vide } = fakeZoho({ 'GET /crm/v8/Quotes/search': { status: 204 } })
    assert.equal(await zohoConnector.quotes!.find(vide, 'DV-2026-0001'), undefined)
  })

  it('lit l’issue du devis par son stade', async () => {
    assert.equal(quoteOutcomeOf('Closed Won'), 'accepted')
    assert.equal(quoteOutcomeOf('Confirmed'), 'accepted')
    assert.equal(quoteOutcomeOf('Closed Lost'), 'refused')
    assert.equal(quoteOutcomeOf('Negotiation'), 'open')
    assert.equal(quoteOutcomeOf('Draft'), 'open')
    const { session, api } = fakeZoho({ 'GET /crm/v8/Quotes/6660001': { status: 200, body: { data: [{ id: '6660001', Quote_Stage: 'Closed Won' }] } } })
    assert.equal(await zohoConnector.quotes!.outcome(session, '6660001'), 'accepted')
    assert.match(api()[0]!.url, /\/Quotes\/6660001\?fields=Quote_Stage$/)
    const { session: supprime } = fakeZoho({ 'GET /crm/v8/Quotes/6660001': { status: 204 } })
    assert.equal(await zohoConnector.quotes!.outcome(supprime, '6660001'), 'missing')
    await assert.rejects(zohoConnector.quotes!.outcome(supprime, '../org'), CrmApiError)
  })

  it('clôt le devis : stade gagné ou perdu, puis une note', async () => {
    const { session, api } = fakeZoho({
      'PUT /crm/v8/Quotes/6660001': { status: 200, body: { data: [{ code: 'SUCCESS', status: 'success', details: { id: '6660001' } }] } },
      'POST /crm/v8/Notes': CREATED('8880001'),
    })
    await zohoConnector.quotes!.close!(session, '6660001', false, 'Refusé dans l’espace client par Claire Dupont le 01/12/2026.')
    assert.deepEqual(api()[0]!.json, { data: [{ Quote_Stage: 'Closed Lost' }], trigger: [] })
    assert.deepEqual(api()[1]!.json, {
      data: [{ Parent_Id: { module: { api_name: 'Quotes' }, id: '6660001' }, Note_Content: 'Refusé dans l’espace client par Claire Dupont le 01/12/2026.' }],
      trigger: [],
    })
  })

  it('ne crée pas de factures brouillon : Zoho CRM numérote dès la création', () => {
    assert.equal(zohoConnector.invoices, undefined)
    assert.ok(zohoConnector.limits.some((limit) => /factures brouillon/.test(limit)))
  })
})

describe('Zoho CRM — lecture', () => {
  it('rend une page d’entreprises que readThirdParty accepte, avec leurs contacts', async () => {
    const { session, api } = fakeZoho(
      {
        'GET /crm/v8/Accounts?': {
          status: 200,
          body: {
            data: [
              {
                id: '4440001',
                Account_Name: 'Atelier Martin',
                Account_Type: 'Customer',
                Account_Number: 'CU-42',
                Phone: '04 00 00 00 00',
                Billing_Street: '3 rue des Lilas\nBâtiment B',
                Billing_Code: '69002',
                Billing_City: 'Lyon',
                Billing_Country: 'France',
                SIRET: '123 456 789 00012',
              },
              { id: '4440002', Account_Name: null },
            ],
            info: { more_records: true, next_page_token: 'jeton-page-2', page: 1, per_page: 50 },
          },
        },
        'GET /crm/v8/Accounts/4440001/Contacts': {
          status: 200,
          body: { data: [{ id: '3330001', Full_Name: 'Claire Dupont', Title: 'Gérante', Email: 'claire@exemple.fr', Phone: null, Mobile: '06 00 00 00 00' }], info: { more_records: false } },
        },
        'GET /crm/v8/Accounts/4440002/Contacts': { status: 204 },
      },
      { siretField: 'SIRET' },
    )
    const since = new Date('2026-11-30T12:00:00Z')
    const page = await zohoConnector.pull.third_parties!(session, { since, page: null })
    assert.equal(page.next, 'tjeton-page-2')
    assert.deepEqual(page.skipped, ['Compte Zoho 4440002 sans nom : écarté.'])
    assert.equal(page.items.length, 1)
    const body = page.items[0]!
    assert.deepEqual(body, {
      dolibarrId: '4440001',
      reference: 'CU-42',
      statut: 'client',
      nom: 'Atelier Martin',
      siret: '12345678900012',
      numeroTva: null,
      email: 'claire@exemple.fr',
      telephone: '04 00 00 00 00',
      adresse: { ligne1: '3 rue des Lilas', ligne2: 'Bâtiment B', codePostal: '69002', ville: 'Lyon', pays: 'FR' },
      contacts: [{ dolibarrId: '3330001', nom: 'Claire Dupont', fonction: 'Gérante', email: 'claire@exemple.fr', telephone: '06 00 00 00 00', facturation: false }],
    })
    const read = readThirdParty(body)
    assert.equal(read.ok, true, read.ok ? '' : read.message)

    const list = api()[0]!
    assert.equal(list.headers['if-modified-since'], '2026-11-30T12:00:00+00:00')
    const url = new URL(list.url)
    assert.equal(url.searchParams.get('per_page'), '50')
    assert.equal(url.searchParams.get('sort_by'), 'Modified_Time')
    assert.equal(url.searchParams.get('page'), '1')
    assert.match(url.searchParams.get('fields')!, /Account_Name.*SIRET/)
  })

  it('pagine : jeton de page, numéro de page, puis les fiches supprimées depuis', async () => {
    const { session, api } = fakeZoho({
      'GET /crm/v8/Accounts?': [
        { status: 200, body: { data: [], info: { more_records: true } } },
        { status: 200, body: { data: [], info: { more_records: false } } },
      ],
      'GET /crm/v8/Accounts/deleted': [
        { status: 200, body: { data: [{ id: '4449999', display_name: 'Ancien', type: 'recycle' }], info: { more_records: true } } },
        { status: 204 },
      ],
    })
    const since = new Date('2026-11-30T12:00:00Z')
    const first = await zohoConnector.pull.third_parties!(session, { since, page: 'tjeton-page-2' })
    assert.equal(new URL(api()[0]!.url).searchParams.get('page_token'), 'jeton-page-2')
    assert.equal(new URL(api()[0]!.url).searchParams.get('page'), null)
    // Zoho dit qu'il en reste sans rendre de jeton : la lecture ne peut pas continuer sûrement.
    assert.equal(first.next, null)

    const numbered = await zohoConnector.pull.third_parties!(session, { since, page: 'p2' })
    assert.equal(new URL(api()[1]!.url).searchParams.get('page'), '2')
    assert.equal(numbered.next, 'd1')

    const deleted = await zohoConnector.pull.third_parties!(session, { since, page: 'd1' })
    assert.deepEqual(deleted.items, [{ dolibarrId: '4449999', supprime: true }])
    assert.equal(deleted.next, 'd2')
    assert.equal(api()[2]!.headers['if-modified-since'], '2026-11-30T12:00:00+00:00')
    assert.match(api()[2]!.url, /\/Accounts\/deleted\?type=all&page=1&per_page=200$/)
    const read = readThirdParty(deleted.items[0])
    assert.equal(read.ok && read.value.removed, true)

    const last = await zohoConnector.pull.third_parties!(session, { since, page: 'd2' })
    assert.deepEqual(last, { items: [], next: null })
  })

  it('lit tout sans passer par les supprimées, et un 304 « rien de changé » rend une page vide', async () => {
    const { session } = fakeZoho({ 'GET /crm/v8/Accounts?': { status: 304 } })
    assert.deepEqual(await zohoConnector.pull.third_parties!(session, { since: null, page: null }), { items: [], next: null })
    assert.equal(readCursor(null).phase, 'records')
    assert.throws(() => readCursor('pX'), CrmApiError)
  })

  it('rend les factures émises au format que readCrmInvoice accepte', async () => {
    const { session } = fakeZoho({
      'GET /crm/v8/Invoices?': {
        status: 200,
        body: {
          data: [
            {
              id: '7770001',
              Invoice_Number: 'INV-0042',
              Status: 'Delivered',
              Invoice_Date: '2026-11-30',
              Due_Date: '2026-12-30',
              Sub_Total: 120,
              Discount: 0,
              Tax: 24,
              Grand_Total: 144,
              Account_Name: { id: '4440001', name: 'Atelier Martin' },
              Currency: 'EUR',
            },
            { id: '7770002', Invoice_Number: 'INV-0043', Status: 'Created', Invoice_Date: '2026-12-01', Grand_Total: 10, Account_Name: { id: '4440001' } },
            { id: '7770003', Invoice_Number: 'INV-0044', Status: 'Approved', Grand_Total: 10, Tax: 0, Account_Name: { id: '4440001' } },
          ],
          info: { more_records: false },
        },
      },
    })
    const page = await zohoConnector.pull.invoices!(session, { since: null, page: null })
    assert.equal(page.next, null)
    assert.deepEqual(page.skipped, ['Facture Zoho INV-0044 sans date de facture : écartée.'])
    assert.deepEqual(page.items[0], {
      dolibarrId: '7770001',
      tiersDolibarrId: '4440001',
      numero: 'INV-0042',
      type: 'facture',
      statut: 'a_payer',
      date: '2026-11-30',
      echeance: '2026-12-30',
      montantHtCentimes: 12000,
      montantTtcCentimes: 14400,
      resteAPayerCentimes: null,
      devise: 'EUR',
      pdf: null,
    })
    const read = readCrmInvoice(page.items[0])
    assert.equal(read.ok, true, read.ok ? '' : read.message)
    // Le brouillon (Created) quitte l'espace client.
    const draft = readCrmInvoice(page.items[1])
    assert.equal(draft.ok && draft.value.removed, true)
  })

  it('lit le statut d’une facture Zoho', () => {
    assert.equal(invoiceStatusOf('Created'), 'brouillon')
    assert.equal(invoiceStatusOf('Approved'), 'a_payer')
    assert.equal(invoiceStatusOf('Delivered'), 'a_payer')
    assert.equal(invoiceStatusOf('Paid'), 'payee')
    assert.equal(invoiceStatusOf('Cancelled'), 'abandonnee')
  })

  it('lit les produits : code, prix, TVA, abonnement mensuel', async () => {
    const { session } = fakeZoho({
      'GET /crm/v8/Products?': {
        status: 200,
        body: {
          data: [
            { id: '5550001', Product_Code: 'tarif.bureau.mois', Product_Name: 'Bureau fermé', Unit_Price: '450.00', Tax: ['TVA - 20.0 %'], Product_Active: true, Usage_Unit: 'Mois' },
            { id: '5550002', Product_Name: 'Sans code' },
          ],
          info: { more_records: true, page: 1 },
        },
      },
    })
    const page = await zohoConnector.pull.products!(session, { since: null, page: null })
    assert.equal(page.next, 'p2')
    assert.deepEqual(page.skipped, ['Produit Zoho 5550002 sans code produit : écarté (la référence fait tout).'])
    assert.deepEqual(page.items, [
      {
        crmId: '5550001',
        ref: 'tarif.bureau.mois',
        label: 'Bureau fermé',
        description: null,
        priceCents: 45000,
        vatRateBp: 2000,
        isService: true,
        monthly: true,
        active: true,
        removed: false,
      },
    ])
  })
})
