import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import { readCrmContract } from '../../contrats/contrats-crm.ts'
import type { CrmRequest } from '../adresse.ts'
import { CrmApiError, type CrmApiSession, type CrmDocumentInput } from './commun.ts'
import {
  SALESFORCE_API_VERSION,
  accountToSiteBody,
  opportunityName,
  salesforceConnector as sf,
  soqlDateTime,
  soqlLikeContains,
  soqlQuote,
} from './salesforce.ts'

/**
 * Le connecteur Salesforce (ADR 102) : ce qu'il demande à l'API REST, ce
 * qu'il comprend des réponses, ce qu'il refuse de mettre dans une requête.
 * Un double de `session.request` joue Salesforce.
 */

const BASE = 'https://centre.my.salesforce.com'
const DATA = `/services/data/${SALESFORCE_API_VERSION}`

type Seen = { method: string; url: string; headers: Record<string, string>; json?: unknown; form?: Record<string, string> }
type Reply = { status: number; body?: unknown }

let instance = 0

/**
 * Un Salesforce scripté : `route` répond aux appels de l'API ; la demande de
 * jeton répond seule (`jeton-1`, `jeton-2`…), sauf si `token` la remplace.
 * Chaque appel à `fake` a ses propres identifiants : le cache des jetons ne
 * passe pas d'un test à l'autre.
 */
function fake(
  route: (call: Seen, soql: string | null) => Reply | undefined,
  options: { token?: (call: Seen) => Reply; credentials?: Record<string, string> } = {},
) {
  const seen: Seen[] = []
  let tokens = 0
  instance += 1
  const request: CrmRequest = async ({ url, method, headers, json, form }) => {
    const call = { url, method, headers, json, form }
    seen.push(call)
    let reply: Reply | undefined
    if (url === `${BASE}/services/oauth2/token`) {
      tokens += 1
      reply = options.token ? options.token(call) : { status: 200, body: { access_token: `jeton-${tokens}`, instance_url: BASE, token_type: 'Bearer' } }
    } else {
      reply = route(call, soqlOf(url))
    }
    reply ??= { status: 500, body: 'rien de prévu' }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null)
    return { status: reply.status, text: async () => text }
  }
  const session: CrmApiSession = {
    credentials: { baseUrl: BASE, clientId: `cle-${instance}`, clientSecret: 'secret-tres-secret', ...options.credentials },
    request,
  }
  const api = () => seen.filter((call) => !call.url.endsWith('/services/oauth2/token'))
  return { seen, api, session, tokenRequests: () => tokens }
}

function soqlOf(url: string): string | null {
  const at = url.indexOf('?q=')
  return at < 0 ? null : decodeURIComponent(url.slice(at + 3))
}

const page = (records: unknown[], nextRecordsUrl?: string): Reply => ({
  status: 200,
  body: { totalSize: records.length, done: !nextRecordsUrl, records, ...(nextRecordsUrl ? { nextRecordsUrl } : {}) },
})

const ACCOUNT = '001000000000001AAA'
const CONTACT = '003000000000001AAA'
const OPPORTUNITY = '006000000000001AAA'
const PRODUCT = '01t000000000001AAA'
const PRICEBOOK = '01s000000000001AAA'
const ENTRY_PRODUCT = '01u000000000001AAA'
const ENTRY_FREE = '01u000000000002AAA'

describe('Salesforce : jeton et connexion', () => {
  it('demande le jeton par le flux client credentials, puis le réemploie', async () => {
    const { seen, api, session, tokenRequests } = fake((_call, soql) => (soql?.includes('FROM Account') ? page([{ Id: ACCOUNT }]) : undefined))
    assert.equal(await sf.companies.find(session, { siret: null, siren: null, email: null, name: 'Atelier Martin' }), ACCOUNT)
    assert.equal(await sf.companies.find(session, { siret: null, siren: null, email: null, name: 'Atelier Martin' }), ACCOUNT)
    assert.equal(tokenRequests(), 1)
    const token = seen[0]!
    assert.equal(token.method, 'POST')
    assert.deepEqual(token.form, { grant_type: 'client_credentials', client_id: session.credentials.clientId, client_secret: 'secret-tres-secret' })
    for (const call of api()) {
      assert.equal(call.headers.authorization, 'Bearer jeton-1')
      assert.ok(call.url.startsWith(`${BASE}${DATA}/query?q=`))
      assert.equal(call.headers['Sforce-Query-Options'], 'batchSize=200')
    }
  })

  it('sur 401, oublie le jeton, en redemande un et refait l’appel une fois', async () => {
    let calls = 0
    const { api, session, tokenRequests } = fake((call) => {
      calls += 1
      return call.headers.authorization === 'Bearer jeton-1' ? { status: 401, body: [{ errorCode: 'INVALID_SESSION_ID' }] } : page([{ Id: ACCOUNT }])
    })
    assert.equal(await sf.companies.find(session, { siret: null, siren: null, email: null, name: 'Atelier Martin' }), ACCOUNT)
    assert.equal(tokenRequests(), 2)
    assert.equal(calls, 2)
    assert.equal(api()[1]!.headers.authorization, 'Bearer jeton-2')
  })

  it('test de connexion : identifiants acceptés', async () => {
    const { api, session } = fake((call) => (call.url === `${BASE}${DATA}/` ? { status: 200, body: { sobjects: `${DATA}/sobjects` } } : undefined))
    const outcome = await sf.test(session)
    assert.equal(outcome.ok, true)
    assert.match(outcome.message, /accepte/)
    assert.equal(api().length, 1)
  })

  it('test de connexion : clé refusée, dit quoi corriger sans jamais citer le secret', async () => {
    const { seen, session } = fake(() => undefined, {
      token: () => ({ status: 400, body: { error: 'invalid_client', error_description: 'invalid client credentials' } }),
    })
    const outcome = await sf.test(session)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.statusCode, 400)
    assert.match(outcome.message, /clé ou le secret du consommateur/)
    assert.doesNotMatch(outcome.message, /secret-tres-secret/)
    assert.equal(seen.length, 1)
  })

  it('test de connexion : sans utilisateur d’exécution, le dit', async () => {
    const { session } = fake(() => undefined, {
      token: () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'no client credentials user enabled' } }),
    })
    const outcome = await sf.test(session)
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /utilisateur d’exécution/)
  })

  it('une erreur gardée au journal ne porte jamais le secret envoyé pour le jeton', async () => {
    const { session } = fake(() => undefined, { token: () => ({ status: 500, body: 'panne' }) })
    await assert.rejects(
      sf.companies.find(session, { siret: null, siren: null, email: null, name: 'Atelier' }),
      (error: unknown) => error instanceof CrmApiError && error.sent === undefined && !error.message.includes('secret-tres-secret'),
    )
  })
})

describe('Salesforce : SOQL', () => {
  it('échappe apostrophes et antislashs, et les jokers d’un LIKE', () => {
    assert.equal(soqlQuote("Atelier d'Anne"), "'Atelier d\\'Anne'")
    assert.equal(soqlQuote('a\\b'), "'a\\\\b'")
    assert.equal(soqlQuote("x\\' OR Name != '"), "'x\\\\\\' OR Name != \\''")
    assert.equal(soqlLikeContains('DV_2026%1'), "'%DV\\_2026\\%1%'")
    assert.equal(soqlDateTime(new Date('2026-12-01T09:30:12.345Z')), '2026-12-01T09:30:12Z')
  })

  it('met le nom échappé dans la requête', async () => {
    const { api, session } = fake(() => page([]))
    await sf.companies.find(session, { siret: null, siren: null, email: null, name: "Atelier d'Anne" })
    assert.equal(soqlOf(api()[0]!.url), "SELECT Id FROM Account WHERE Name = 'Atelier d\\'Anne' ORDER BY CreatedDate LIMIT 1")
  })

  it('ne cherche jamais une valeur qui pourrait sortir de sa chaîne', async () => {
    const { api, session } = fake(() => page([]))
    assert.equal(await sf.companies.find(session, { siret: null, siren: null, email: "a')OR(1=1", name: "x' OR Name != ('" }), undefined)
    assert.equal(await sf.contacts.find(session, ACCOUNT, "a'b@c.fr) OR (1=1"), undefined)
    assert.equal(await sf.contacts.find(session, "001' OR ''='", 'a@b.fr'), undefined)
    assert.equal(await sf.quotes!.find(session, 'DV-1;DROP'), undefined)
    assert.equal(api().length, 0)
  })

  it('refuse un nom de champ réglé à l’écran qui n’en est pas un', async () => {
    const { api, session } = fake(() => page([]), { credentials: { siretField: 'SIRET__c FROM User --' } })
    await assert.rejects(sf.companies.find(session, { siret: '12345678900012', siren: null, email: null, name: 'A' }), /nom d’API/)
    assert.equal(api().length, 0)
  })
})

describe('Salesforce : comptes et contacts', () => {
  it('cherche par SIRET, puis SIREN, et s’arrête au premier trouvé', async () => {
    const { api, session } = fake((_call, soql) => (soql?.includes("LIKE '123456789%'") ? page([{ Id: ACCOUNT }]) : page([])), {
      credentials: { siretField: 'SIRET__c' },
    })
    assert.equal(await sf.companies.find(session, { siret: '12345678900012', siren: '123456789', email: 'a@b.fr', name: 'Atelier' }), ACCOUNT)
    assert.equal(api().length, 2)
    assert.match(soqlOf(api()[0]!.url)!, /WHERE SIRET__c = '12345678900012'/)
    assert.match(soqlOf(api()[1]!.url)!, /WHERE SIRET__c LIKE '123456789%'/)
  })

  it('sans champ SIRET, cherche par l’adresse d’un contact puis par le nom exact', async () => {
    const { api, session } = fake((_call, soql) => (soql?.includes('FROM Contact') ? page([]) : page([{ Id: ACCOUNT }])))
    assert.equal(await sf.companies.find(session, { siret: '12345678900012', siren: null, email: 'Claire@Exemple.fr', name: 'Atelier' }), ACCOUNT)
    assert.equal(
      soqlOf(api()[0]!.url),
      "SELECT AccountId FROM Contact WHERE Email = 'claire@exemple.fr' AND AccountId != null ORDER BY CreatedDate LIMIT 1",
    )
    assert.match(soqlOf(api()[1]!.url)!, /FROM Account WHERE Name = 'Atelier'/)
  })

  it('crée le compte avec son SIRET dans le champ désigné', async () => {
    const { api, session } = fake((call) =>
      call.method === 'POST' && call.url === `${BASE}${DATA}/sobjects/Account` ? { status: 201, body: { id: ACCOUNT, success: true, errors: [] } } : undefined,
    { credentials: { siretField: 'SIRET__c' } })
    const id = await sf.companies.create(session, {
      name: 'Atelier Martin',
      siret: '12345678900012',
      siren: '123456789',
      vatNumber: null,
      email: 'contact@atelier.fr',
      phone: '04 00 00 00 00',
      addressLine1: '3 rue des Lilas',
      addressLine2: 'Bâtiment B',
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      customer: true,
    })
    assert.equal(id, ACCOUNT)
    assert.deepEqual(api()[0]!.json, {
      Name: 'Atelier Martin',
      Type: 'Customer - Direct',
      Phone: '04 00 00 00 00',
      BillingStreet: '3 rue des Lilas\nBâtiment B',
      BillingPostalCode: '69002',
      BillingCity: 'Lyon',
      BillingCountry: 'FR',
      SIRET__c: '12345678900012',
    })
  })

  it('cherche et crée le contact du compte', async () => {
    const { api, session } = fake((call, soql) => {
      if (soql) return page([{ Id: CONTACT }])
      if (call.url.endsWith('/sobjects/Contact')) return { status: 201, body: { id: CONTACT, success: true } }
      return undefined
    })
    assert.equal(await sf.contacts.find(session, ACCOUNT, 'Claire@Exemple.fr'), CONTACT)
    assert.match(soqlOf(api()[0]!.url)!, new RegExp(`AccountId = '${ACCOUNT}' AND Email = 'claire@exemple.fr'`))
    assert.equal(await sf.contacts.create(session, ACCOUNT, { firstName: 'Claire', lastName: 'Dupont', email: 'Claire@Exemple.fr', phone: null }), CONTACT)
    assert.deepEqual(api()[1]!.json, { AccountId: ACCOUNT, FirstName: 'Claire', LastName: 'Dupont', Email: 'claire@exemple.fr' })
  })

  it('un refus de Salesforce devient une phrase lisible, avec l’appel en cause', async () => {
    const { session } = fake(() => ({ status: 400, body: [{ message: 'Required fields are missing: [LastName]', errorCode: 'REQUIRED_FIELD_MISSING' }] }))
    await assert.rejects(sf.contacts.create(session, ACCOUNT, { firstName: '', lastName: 'X', email: null, phone: null }), (error: unknown) => {
      assert.ok(error instanceof CrmApiError)
      assert.equal(error.status, 400)
      assert.equal(error.endpoint, `POST ${DATA}/sobjects/Contact`)
      assert.match(error.message, /Création du contact : réponse 400 de Salesforce — Required fields are missing/)
      return true
    })
  })
})

describe('Salesforce : produits', () => {
  it('retrouve un produit par son code, avec le prix du catalogue standard', async () => {
    const { api, session } = fake((_call, soql) => {
      if (soql?.includes('FROM Pricebook2')) return page([{ Id: PRICEBOOK }])
      if (soql?.includes('FROM Product2')) return page([{ Id: PRODUCT, PricebookEntries: { totalSize: 1, done: true, records: [{ UnitPrice: 45.5 }] } }])
      return undefined
    })
    assert.deepEqual(await sf.products.find(session, 'tarif.salle.heure'), { id: PRODUCT, priceCents: 4550, vatRateBp: null })
    assert.match(soqlOf(api()[1]!.url)!, /WHERE ProductCode = 'tarif\.salle\.heure'/)
    assert.match(soqlOf(api()[1]!.url)!, new RegExp(`Pricebook2Id = '${PRICEBOOK}'`))
  })

  it('lit les produits changés, puis les prix changés seuls', async () => {
    const since = new Date('2026-11-30T08:00:00Z')
    const { api, session } = fake((call, soql) => {
      if (soql?.includes('FROM Pricebook2')) return page([{ Id: PRICEBOOK }])
      if (soql?.includes('FROM Product2'))
        return page([
          { Id: PRODUCT, ProductCode: 'tarif.salle.heure', Name: 'Salle à l’heure', IsActive: true, IsDeleted: false, PricebookEntries: { done: true, records: [{ UnitPrice: 30, IsActive: true }] } },
          { Id: '01t000000000009AAA', ProductCode: 'SITE-LIGNE-LIBRE', Name: 'Ligne libre', IsActive: true, IsDeleted: false, PricebookEntries: null },
          { Id: '01t000000000010AAA', ProductCode: null, Name: 'Sans code', IsActive: true, IsDeleted: false },
        ])
      if (soql?.includes('FROM PricebookEntry'))
        return page([{ Id: ENTRY_PRODUCT, UnitPrice: 12.345, IsActive: true, Product2: { Id: PRODUCT, ProductCode: 'tarif.bureau.mois', Name: 'Bureau', IsActive: true } }])
      return undefined
    })
    const first = await sf.pull.products!(session, { since, page: null })
    assert.ok(api()[1]!.url.includes(`${DATA}/queryAll?q=`), 'depuis une date : queryAll, pour voir les suppressions')
    assert.deepEqual(first.items, [
      { crmId: PRODUCT, ref: 'tarif.salle.heure', label: 'Salle à l’heure', description: null, priceCents: 3000, vatRateBp: null, isService: true, monthly: false, active: true, removed: false },
    ])
    assert.equal(first.skipped?.length, 1)
    assert.equal(first.next, 'prix:')
    const second = await sf.pull.products!(session, { since, page: first.next })
    assert.match(soqlOf(api().at(-1)!.url)!, /FROM PricebookEntry WHERE Pricebook2Id = '01s000000000001AAA' AND SystemModstamp > 2026-11-30T08:00:00Z/)
    assert.equal(second.items[0]!.priceCents, 1235)
    assert.equal(second.next, null)
  })
})

describe('Salesforce : devis', () => {
  const quote: CrmDocumentInput = {
    reference: 'DV-2026-0001',
    companyId: ACCOUNT,
    contactId: CONTACT,
    title: 'Devis DV-2026-0001 — Salle Mont-Blanc',
    issuedOn: '2026-12-01',
    validUntil: '2026-12-31',
    currency: 'EUR',
    publicNote: 'Merci de votre demande.',
    privateNote: null,
    lines: [
      { label: 'Salle Mont-Blanc', description: 'Le 12/12, 9 h–12 h', quantity: 3, unitPriceCents: 4550, vatRateBp: 2000, discountBp: 1000, productId: PRODUCT },
      { label: 'Café d’accueil', description: null, quantity: 12, unitPriceCents: 125, vatRateBp: 550, discountBp: null, productId: null },
    ],
  }

  function quoteSalesforce(composite: (call: Seen) => Reply = () => ({
    status: 200,
    body: {
      compositeResponse: [
        { body: { id: OPPORTUNITY, success: true, errors: [] }, httpStatusCode: 201, referenceId: 'devis' },
        { body: { id: '00K000000000001AAA', success: true, errors: [] }, httpStatusCode: 201, referenceId: 'interlocuteur' },
        { body: [{ id: '00k000000000001AAA', success: true }, { id: '00k000000000002AAA', success: true }], httpStatusCode: 200, referenceId: 'lignes1' },
      ],
    },
  })) {
    return fake((call, soql) => {
      if (soql?.includes('FROM OpportunityStage')) return page([{ ApiName: 'Prospecting', MasterLabel: 'Prospection' }])
      if (soql?.includes('FROM Pricebook2')) return page([{ Id: PRICEBOOK }])
      if (soql?.includes('FROM PricebookEntry'))
        return page([
          { Id: ENTRY_FREE, Product2Id: '01t000000000009AAA', Product2: { ProductCode: 'SITE-LIGNE-LIBRE' } },
          { Id: ENTRY_PRODUCT, Product2Id: PRODUCT, Product2: { ProductCode: 'tarif.salle.heure' } },
        ])
      if (call.url === `${BASE}${DATA}/composite`) return composite(call)
      return undefined
    })
  }

  it('crée l’opportunité, son interlocuteur et ses lignes d’un seul appel « tout ou rien », montants exacts', async () => {
    const { api, session } = quoteSalesforce()
    assert.deepEqual(await sf.quotes!.create(session, quote), { id: OPPORTUNITY, ref: null })
    const composite = api().at(-1)!.json as { allOrNone: boolean; compositeRequest: { url: string; referenceId: string; body: Record<string, unknown> }[] }
    assert.equal(composite.allOrNone, true)
    const [opportunity, role, lines] = composite.compositeRequest
    assert.equal(opportunity!.url, `${DATA}/sobjects/Opportunity`)
    assert.deepEqual(
      { ...opportunity!.body, Description: undefined },
      {
        Name: 'Devis DV-2026-0001 — Salle Mont-Blanc',
        AccountId: ACCOUNT,
        StageName: 'Prospecting',
        CloseDate: '2026-12-31',
        Pricebook2Id: PRICEBOOK,
        Description: undefined,
      },
    )
    assert.match(String(opportunity!.body.Description), /Merci de votre demande/)
    assert.deepEqual(role!.body, { OpportunityId: '@{devis.id}', ContactId: CONTACT, IsPrimary: true })
    assert.equal(lines!.url, `${DATA}/composite/sobjects`)
    assert.deepEqual(lines!.body, {
      allOrNone: true,
      records: [
        {
          attributes: { type: 'OpportunityLineItem' },
          OpportunityId: '@{devis.id}',
          PricebookEntryId: ENTRY_PRODUCT,
          Quantity: 3,
          UnitPrice: 45.5,
          Discount: 10,
          Description: 'Salle Mont-Blanc — Le 12/12, 9 h–12 h (TVA 20 %)',
        },
        {
          attributes: { type: 'OpportunityLineItem' },
          OpportunityId: '@{devis.id}',
          PricebookEntryId: ENTRY_FREE,
          Quantity: 12,
          UnitPrice: 1.25,
          Description: 'Café d’accueil (TVA 5,5 %)',
        },
      ],
    })
    // Le corps envoyé porte les montants en décimal exact, pas un flottant approché.
    assert.match(JSON.stringify(lines!.body), /"UnitPrice":45\.5,.*"UnitPrice":1\.25,/)
  })

  it('un refus dans l’appel composite remonte la vraie raison, pas l’annulation des autres', async () => {
    const { session } = quoteSalesforce(() => ({
      status: 200,
      body: {
        compositeResponse: [
          { body: [{ errorCode: 'PROCESSING_HALTED', message: 'The transaction was rolled back since another operation in the same transaction failed.' }], httpStatusCode: 400, referenceId: 'devis' },
          { body: [{ message: 'field integrity exception: PricebookEntryId', errorCode: 'FIELD_INTEGRITY_EXCEPTION' }], httpStatusCode: 400, referenceId: 'lignes1' },
        ],
      },
    }))
    await assert.rejects(sf.quotes!.create(session, quote), (error: unknown) => {
      assert.ok(error instanceof CrmApiError)
      assert.match(error.message, /Salesforce refuse — field integrity exception: PricebookEntryId/)
      assert.doesNotMatch(error.message, /rolled back/)
      return true
    })
  })

  it('sans produit générique, une ligne libre est refusée avant tout envoi', async () => {
    const { api, session } = fake((_call, soql) => {
      if (soql?.includes('FROM OpportunityStage')) return page([{ ApiName: 'Prospecting' }])
      if (soql?.includes('FROM Pricebook2')) return page([{ Id: PRICEBOOK }])
      if (soql?.includes('FROM PricebookEntry')) return page([])
      return undefined
    })
    await assert.rejects(sf.quotes!.create(session, { ...quote, lines: [quote.lines[1]!] }), /produit générique de code « SITE-LIGNE-LIBRE »/)
    assert.ok(api().every((call) => !call.url.endsWith('/composite')))
  })

  it('le nom de l’opportunité porte toujours la référence', () => {
    assert.equal(opportunityName('DV-2026-0001', 'Salle Mont-Blanc'), 'DV-2026-0001 — Salle Mont-Blanc')
    const long = opportunityName('DV-2026-0001', 'x'.repeat(200))
    assert.equal(long.length, 120)
    assert.ok(long.startsWith('DV-2026-0001 — '))
  })

  it('retrouve l’opportunité par la référence dans son nom, sans confondre une référence voisine', async () => {
    const { api, session } = fake(() =>
      page([
        { Id: '006000000000009AAA', Name: 'Devis DV-2026-00012 — Bureau' },
        { Id: OPPORTUNITY, Name: 'Devis DV-2026-0001 — Salle Mont-Blanc' },
      ]),
    )
    assert.deepEqual(await sf.quotes!.find(session, 'DV-2026-0001'), { id: OPPORTUNITY, ref: null })
    assert.match(soqlOf(api()[0]!.url)!, /WHERE Name LIKE '%DV-2026-0001%'/)
  })

  it('retrouve l’opportunité par le champ de référence désigné', async () => {
    const { api, session } = fake((_call, soql) => (soql ? page([{ Id: OPPORTUNITY }]) : undefined), { credentials: { siteReferenceField: 'Reference_site__c' } })
    assert.deepEqual(await sf.quotes!.find(session, 'DV-2026-0001'), { id: OPPORTUNITY, ref: null })
    assert.match(soqlOf(api()[0]!.url)!, /WHERE Reference_site__c = 'DV-2026-0001'/)
  })

  it('un envoi rejoué retrouve l’opportunité au lieu d’en créer une seconde', async () => {
    const { api, session } = fake(() => page([{ Id: OPPORTUNITY, Name: 'Devis DV-2026-0001 — Salle Mont-Blanc' }]))
    const found = await sf.quotes!.find(session, quote.reference)
    assert.equal(found?.id, OPPORTUNITY)
    assert.ok(api().every((call) => call.method === 'GET'))
  })

  it('lit l’issue : gagnée, perdue, en cours, supprimée', async () => {
    const states: Record<string, Reply> = {
      '006000000000001AAA': { status: 200, body: { IsClosed: true, IsWon: true } },
      '006000000000002AAA': { status: 200, body: { IsClosed: true, IsWon: false } },
      '006000000000003AAA': { status: 200, body: { IsClosed: false, IsWon: false } },
      '006000000000004AAA': { status: 404, body: [{ errorCode: 'ENTITY_IS_DELETED', message: 'entity is deleted' }] },
    }
    const { api, session } = fake((call) => states[call.url.split('/').pop()!.split('?')[0]!])
    assert.equal(await sf.quotes!.outcome(session, '006000000000001AAA'), 'accepted')
    assert.equal(await sf.quotes!.outcome(session, '006000000000002AAA'), 'refused')
    assert.equal(await sf.quotes!.outcome(session, '006000000000003AAA'), 'open')
    assert.equal(await sf.quotes!.outcome(session, '006000000000004AAA'), 'missing')
    assert.equal(await sf.quotes!.outcome(session, "x' OR 1=1"), 'missing')
    assert.equal(api()[0]!.url, `${BASE}${DATA}/sobjects/Opportunity/006000000000001AAA?fields=IsClosed,IsWon`)
  })

  it('clôt l’opportunité sur une étape gagnée lue dans OpportunityStage, note ajoutée', async () => {
    const { api, session } = fake((call, soql) => {
      if (soql?.includes('FROM OpportunityStage')) return page([{ ApiName: 'Closed Won', MasterLabel: 'Gagnée' }])
      if (call.method === 'GET') return { status: 200, body: { IsClosed: false, Description: 'Devis DV-2026-0001.' } }
      if (call.method === 'PATCH') return { status: 204 }
      return undefined
    })
    await sf.quotes!.close!(session, OPPORTUNITY, true, 'Accepté dans l’espace client par Claire Dupont le 01/12/2026.')
    const stageQuery = api().map((call) => soqlOf(call.url)).find((soql) => soql?.includes('OpportunityStage'))
    assert.match(stageQuery!, /IsActive = true AND IsClosed = true AND IsWon = true ORDER BY SortOrder/)
    const patch = api().find((call) => call.method === 'PATCH')!
    assert.deepEqual(patch.json, {
      StageName: 'Closed Won',
      Description: 'Devis DV-2026-0001.\n\nAccepté dans l’espace client par Claire Dupont le 01/12/2026.',
    })
  })

  it('ne touche pas une opportunité déjà close dans Salesforce', async () => {
    const { api, session } = fake((call) => (call.method === 'GET' ? { status: 200, body: { IsClosed: true, Description: null } } : undefined))
    await sf.quotes!.close!(session, OPPORTUNITY, false, 'Refusé.')
    assert.ok(api().every((call) => call.method === 'GET'))
  })

  it('n’a pas de factures : le flux des consommations ne s’ouvre pas', () => {
    assert.equal(sf.invoices, undefined)
    assert.equal(sf.pull.invoices, undefined)
    assert.ok(sf.limits.some((limit) => /factures/.test(limit)))
  })
})

describe('Salesforce : lecture des comptes et des contrats', () => {
  const account = {
    attributes: { type: 'Account' },
    Id: ACCOUNT,
    Name: 'Atelier Martin',
    AccountNumber: 'CU-42',
    Type: 'Customer - Direct',
    Phone: '04 00 00 00 00',
    BillingStreet: '3 rue des Lilas\nBâtiment B',
    BillingPostalCode: '69002',
    BillingCity: 'Lyon',
    BillingCountry: 'France',
    IsDeleted: false,
    SIRET__c: '123 456 789 00012',
    Contacts: {
      totalSize: 2,
      done: true,
      records: [
        { Id: CONTACT, FirstName: 'Camille', LastName: 'Dupont', Title: 'Gérante', Email: 'camille@exemple.fr', Phone: null },
        { Id: '003000000000002AAA', FirstName: null, LastName: 'Comptabilité', Title: null, Email: 'pas une adresse', Phone: '0600000000' },
      ],
    },
  }

  it('rend une page de comptes que le lecteur des tiers accepte, et la page suivante', async () => {
    const next = `${DATA}/query/01gD0000002HU6KIAW-200`
    const { api, session } = fake((call, soql) => {
      if (soql?.includes('FROM Account')) return page([account, { Id: '001000000000002AAA', IsDeleted: true }], next)
      if (call.url === `${BASE}${next}`) return page([{ ...account, Id: '001000000000003AAA', Type: 'Prospect', Contacts: null }])
      return undefined
    }, { credentials: { siretField: 'SIRET__c' } })

    const first = await sf.pull.third_parties!(session, { since: null, page: null })
    const query = soqlOf(api()[0]!.url)!
    assert.ok(api()[0]!.url.includes(`${DATA}/query?q=`), 'premier passage : query, sans les supprimés')
    assert.match(query, /SIRET__c, \(SELECT Id, FirstName, LastName, Title, Email, Phone FROM Contacts/)
    assert.match(query, /FROM Account ORDER BY SystemModstamp, Id$/)
    assert.equal(first.next, next)
    assert.equal(first.items.length, 2)

    const read = readThirdParty(first.items[0])
    assert.ok(read.ok, read.ok ? '' : read.message)
    assert.equal(read.value.removed, false)
    if (read.value.removed) return
    assert.equal(read.value.crmId, ACCOUNT)
    assert.equal(read.value.crmRef, 'CU-42')
    assert.deepEqual(read.value.fields, {
      name: 'Atelier Martin',
      legalForm: null,
      siret: '12345678900012',
      vatNumber: null,
      email: 'camille@exemple.fr',
      phone: read.value.fields.phone,
      addressLine1: '3 rue des Lilas',
      addressLine2: 'Bâtiment B',
      postalCode: '69002',
      city: 'Lyon',
      country: 'FR',
      status: 'active',
    })
    assert.equal(read.value.contacts?.length, 2)
    assert.deepEqual(read.value.warnings, ['Adresse électronique du contact 003000000000002AAA illisible, non reprise.'])

    const removed = readThirdParty(first.items[1])
    assert.ok(removed.ok && removed.value.removed)

    const second = await sf.pull.third_parties!(session, { since: null, page: first.next })
    assert.equal(second.next, null)
    const prospect = readThirdParty(second.items[0])
    assert.ok(prospect.ok && !prospect.value.removed)
    if (prospect.ok && !prospect.value.removed) {
      assert.equal(prospect.value.fields.status, 'prospect')
      assert.deepEqual(prospect.value.contacts, [])
    }
  })

  it('depuis une date : queryAll et SystemModstamp, pour voir aussi les suppressions', async () => {
    const { api, session } = fake(() => page([]))
    await sf.pull.third_parties!(session, { since: new Date('2026-11-30T08:00:00.500Z'), page: null })
    assert.ok(api()[0]!.url.includes(`${DATA}/queryAll?q=`))
    assert.match(soqlOf(api()[0]!.url)!, /FROM Account WHERE SystemModstamp > 2026-11-30T08:00:00Z ORDER BY/)
  })

  it('ne suit qu’une page suivante de Salesforce', async () => {
    const { api, session } = fake(() => page([]))
    await assert.rejects(sf.pull.third_parties!(session, { since: null, page: 'https://ailleurs.exemple/vol' }), /page suivante illisible/)
    await assert.rejects(sf.pull.third_parties!(session, { since: null, page: `${DATA}/sobjects/User` }), /page suivante illisible/)
    assert.equal(api().length, 0)
  })

  it('un contact incomplet (plus de 200) laisse les contacts du site tels quels', () => {
    const body = accountToSiteBody({ ...account, Contacts: { done: false, records: [] } }, null)
    assert.ok(body && !('contacts' in body))
  })

  it('sans champ du loyer, les contrats ne sont pas lus et le journal dit pourquoi', async () => {
    const { api, session } = fake(() => page([]))
    const result = await sf.pull.contracts!(session, { since: null, page: null })
    assert.deepEqual(result.items, [])
    assert.match(result.skipped![0]!, /loyer mensuel/)
    assert.equal(api().length, 0)
  })

  it('rend des contrats que le lecteur des contrats accepte', async () => {
    const { api, session } = fake(() =>
      page([
        {
          Id: '800000000000001AAA',
          ContractNumber: '00000100',
          AccountId: ACCOUNT,
          StatusCode: 'Activated',
          StartDate: '2026-11-01',
          EndDate: '2027-10-31',
          ContractTerm: 12,
          IsDeleted: false,
          Loyer__c: 450.5,
          Type_contrat__c: 'Bureau',
          Ressource__c: 'BUR-12',
        },
        { Id: '800000000000002AAA', ContractNumber: '00000101', AccountId: ACCOUNT, StatusCode: 'Expired', StartDate: '2025-01-01', EndDate: '2025-12-31', IsDeleted: false, Loyer__c: 90, Type_contrat__c: 'Domiciliation' },
        { Id: '800000000000003AAA', IsDeleted: true },
        { Id: '800000000000004AAA', ContractNumber: '00000102', AccountId: ACCOUNT, StatusCode: 'Draft', StartDate: '2026-12-01', IsDeleted: false, Loyer__c: null },
      ]),
      { credentials: { contractAmountField: 'Loyer__c', contractTypeField: 'Type_contrat__c', contractResourceField: 'Ressource__c' } },
    )
    const result = await sf.pull.contracts!(session, { since: null, page: null })
    assert.match(soqlOf(api()[0]!.url)!, /SELECT Id, ContractNumber, AccountId, StatusCode, StartDate, EndDate, ContractTerm, IsDeleted, Loyer__c, Type_contrat__c, Ressource__c FROM Contract/)
    assert.equal(result.items.length, 3)
    assert.deepEqual(result.skipped, ['Contrat 00000102 : loyer mensuel HT absent ou illisible, non repris.'])

    const active = readCrmContract(result.items[0])
    assert.ok(active.ok, active.ok ? '' : active.message)
    assert.ok(!active.value.removed)
    if (!active.value.removed) {
      assert.equal(active.value.thirdPartyCrmId, ACCOUNT)
      assert.equal(active.value.resourceCode, 'BUR-12')
      assert.deepEqual(
        { ...active.value.fields },
        {
          reference: '00000100',
          contractType: 'bureau',
          status: 'active',
          startsOn: '2026-11-01',
          endsOn: '2027-10-31',
          terminatedOn: null,
          terminationReason: null,
          amountCents: 45050,
          billingPeriod: 'monthly',
          vatRateBp: 2000,
          currency: 'EUR',
          commitmentMonths: 12,
        },
      )
    }
    const ended = readCrmContract(result.items[1])
    assert.ok(ended.ok && !ended.value.removed)
    if (ended.ok && !ended.value.removed) {
      assert.equal(ended.value.fields.status, 'terminated')
      assert.equal(ended.value.fields.terminatedOn, '2025-12-31')
      assert.equal(ended.value.fields.contractType, 'domiciliation')
    }
    const removed = readCrmContract(result.items[2])
    assert.ok(removed.ok && removed.value.removed)
  })
})
