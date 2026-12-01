import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readThirdParty } from '../../clients/tiers-crm.ts'
import { readDolibarrProductEvent } from '../../facturation/produits-dolibarr.ts'
import { crmConnectors } from '../catalogue.ts'
import { crmConnectorIds } from '../connecteurs.ts'
import { apiFlows, crmApiConnectors } from './catalogue.ts'
import {
  cachedAccessToken,
  centsToDecimal,
  crmApiIds,
  crmFailureMessage,
  decimalToCents,
  isCrmApiId,
  lineTotalCents,
  percentToBasisPoints,
  splitFullName,
  type CrmApiConnector,
} from './commun.ts'
import { afterPage, nextSince, readFlowState, SYNC_OVERLAP_MS } from './etat.ts'
import { credentialsComplete, parseStoredCredentials, publicCredentialValues, readApiCredentials, withDefaults } from './identifiants.ts'
import { productAsDolibarrEvent } from './produits.ts'

/** Le socle commun des CRM en ligne (ADR 102). */

describe('catalogue des CRM en ligne', () => {
  it('suit la liste des connecteurs, après Dolibarr', () => {
    assert.deepEqual([...crmConnectorIds], ['dolibarr', ...crmApiIds])
    for (const id of crmApiIds) {
      assert.equal(crmApiConnectors[id].id, id)
      assert.equal(crmConnectors[id].api, crmApiConnectors[id])
      assert.ok(isCrmApiId(id))
    }
    assert.equal(isCrmApiId('dolibarr'), false)
  })

  it('tire les flux de ce que le connecteur sait faire', () => {
    const base = crmApiConnectors.pipedrive
    const api = { ...base, quotes: base.quotes, invoices: undefined, pull: { third_parties: base.pull.third_parties } } as CrmApiConnector
    assert.deepEqual(apiFlows({ ...api, quotes: undefined }), ['third_parties'])
    assert.deepEqual(apiFlows({ ...api, quotes: {} as never }), ['quotes', 'third_parties'])
    assert.deepEqual(apiFlows({ ...api, invoices: {} as never, pull: { invoices: (() => {}) as never } }), ['quotes', 'consumptions', 'invoices'])
  })

  it('donne à chaque CRM des identifiants, une page officielle et des étapes', () => {
    for (const api of Object.values(crmApiConnectors)) {
      assert.ok(api.credentialFields.length > 0, api.id)
      assert.ok(api.credentialFields.some((field) => field.secret), `${api.id} : aucun secret`)
      assert.match(api.keyPageUrl, /^https:\/\//, api.id)
      assert.ok(api.setupSteps.length > 0, api.id)
      const names = api.credentialFields.map((field) => field.name)
      assert.equal(new Set(names).size, names.length, `${api.id} : champ en double`)
    }
  })
})

describe('identifiants d’un CRM en ligne', () => {
  const api = {
    credentialFields: [
      { name: 'baseUrl', label: 'Adresse', help: '', secret: false, kind: 'url' },
      { name: 'apiKey', label: 'Clé', help: '', secret: true },
      { name: 'region', label: 'Région', help: '', secret: false, kind: 'select', options: [{ value: 'eu', label: 'Europe' }, { value: 'com', label: 'Monde' }], defaultValue: 'eu' },
      { name: 'siretField', label: 'Champ SIRET', help: '', secret: false, optional: true },
    ],
  } as unknown as CrmApiConnector

  it('lit, normalise l’adresse et applique les valeurs par défaut', () => {
    const read = readApiCredentials(api, { baseUrl: ' https://crm.exemple.fr/ ', apiKey: 'abc', region: '' }, null)
    assert.deepEqual(read, { ok: true, credentials: { baseUrl: 'https://crm.exemple.fr', apiKey: 'abc', region: 'eu' }, baseUrl: 'https://crm.exemple.fr' })
  })

  it('garde un secret laissé vide, jamais un champ public', () => {
    const read = readApiCredentials(api, { baseUrl: 'https://crm.exemple.fr', apiKey: '', region: 'com' }, { apiKey: 'ancienne', siretField: 'SIRET__c' })
    assert.ok(read.ok)
    assert.equal(read.credentials.apiKey, 'ancienne')
    assert.equal(read.credentials.siretField, undefined)
  })

  it('refuse un champ obligatoire vide, une adresse en http, une valeur hors liste', () => {
    assert.deepEqual(readApiCredentials(api, { baseUrl: 'https://crm.exemple.fr' }, null), { ok: false, field: 'apiKey', message: '« Clé » est obligatoire.' })
    const http = readApiCredentials(api, { baseUrl: 'http://crm.exemple.fr', apiKey: 'x' }, null)
    assert.equal(http.ok, false)
    assert.equal(!http.ok && http.field, 'baseUrl')
    const region = readApiCredentials(api, { baseUrl: 'https://crm.exemple.fr', apiKey: 'x', region: 'mars' }, null)
    assert.equal(!region.ok && region.field, 'region')
  })

  it('relit le JSON chiffré, ne réaffiche que le public, dit s’il est complet', () => {
    assert.deepEqual(parseStoredCredentials('{"apiKey":"k","region":"eu"}'), { apiKey: 'k', region: 'eu' })
    assert.equal(parseStoredCredentials('une-cle-dolibarr'), null)
    assert.equal(parseStoredCredentials('{"apiKey":3}'), null)
    assert.deepEqual(publicCredentialValues(api, { baseUrl: 'https://a.fr', apiKey: 'k', region: 'eu' }), { baseUrl: 'https://a.fr', region: 'eu' })
    assert.equal(credentialsComplete(api, { baseUrl: 'https://a.fr', apiKey: 'k' }), true)
    assert.equal(credentialsComplete(api, { baseUrl: 'https://a.fr' }), false)
    assert.deepEqual(withDefaults(api, { apiKey: 'k' }), { apiKey: 'k', region: 'eu' })
  })
})

describe('où en est la lecture', () => {
  const start = new Date('2026-12-01T10:00:00Z')

  it('lit tout la première fois, puis depuis le dernier passage moins la marge', () => {
    const first = readFlowState(null, 'third_parties')
    assert.equal(nextSince(first), null)
    const done = afterPage(first, { next: null, since: null, runStartedAt: start })
    assert.deepEqual(done, { doneAt: start.toISOString(), page: null, pageSince: null })
    assert.equal(nextSince(done)?.getTime(), start.getTime() - SYNC_OVERLAP_MS)
  })

  it('reprend une lecture coupée à sa page, avec sa borne', () => {
    const since = new Date('2026-12-01T09:00:00Z')
    const cut = afterPage({ doneAt: '2026-12-01T09:10:00.000Z', page: null, pageSince: null }, { next: 'p2', since, runStartedAt: start })
    assert.deepEqual(cut, { doneAt: '2026-12-01T09:10:00.000Z', page: 'p2', pageSince: since.toISOString() })
    assert.equal(nextSince(cut)?.toISOString(), since.toISOString())
  })

  it('ignore un état illisible', () => {
    assert.deepEqual(readFlowState({ products: { doneAt: 'hier', page: 3 } as never }, 'products'), { doneAt: null, page: null, pageSince: null })
  })
})

describe('outils des connecteurs', () => {
  it('convertit les montants sans flottant', () => {
    assert.equal(centsToDecimal(1250), '12.50')
    assert.equal(centsToDecimal(-5), '-0.05')
    assert.equal(decimalToCents('12.5'), 1250)
    assert.equal(decimalToCents('12,505'), 1251)
    assert.equal(decimalToCents(0.1 + 0.2), 30)
    assert.equal(decimalToCents('-3.00'), -300)
    assert.equal(decimalToCents('abc'), undefined)
    assert.equal(percentToBasisPoints('20.000'), 2000)
    assert.equal(percentToBasisPoints(5.5), 550)
    assert.equal(percentToBasisPoints(120), undefined)
  })

  it('calcule le total d’une ligne remisée et coupe un nom', () => {
    assert.equal(lineTotalCents({ label: '', description: null, quantity: 1.5, unitPriceCents: 3000, vatRateBp: 2000, discountBp: 1000, productId: null }), 4050)
    assert.deepEqual(splitFullName('Jeanne Marie Martin'), { firstName: 'Jeanne Marie', lastName: 'Martin' })
    assert.deepEqual(splitFullName('Martin'), { firstName: '', lastName: 'Martin' })
  })

  it('dit un refus de façon lisible, sans recopier une clé', () => {
    assert.match(crmFailureMessage('Création', 'HubSpot', 401, {}), /refuse les identifiants/)
    assert.equal(crmFailureMessage('Création', 'HubSpot', 400, { message: 'Property siret does not exist' }), 'Création : réponse 400 de HubSpot — Property siret does not exist.')
  })

  it('garde un jeton jusqu’à une minute avant sa fin', async () => {
    let now = 0
    let calls = 0
    const fetchToken = async () => ({ token: `t${++calls}`, expiresInSeconds: 3600 })
    assert.equal((await cachedAccessToken('k', fetchToken, () => now)).token, 't1')
    now = 3_500_000
    assert.equal((await cachedAccessToken('k', fetchToken, () => now)).token, 't1')
    now = 3_545_000
    assert.equal((await cachedAccessToken('k', fetchToken, () => now)).token, 't2')
  })
})

describe('produits d’un CRM en ligne, lus comme ceux de Dolibarr', () => {
  const product = { crmId: '9', ref: 'TARIF.SALLE.HEURE', label: 'Salle à l’heure', description: null, priceCents: 3500, vatRateBp: 2000, isService: true, monthly: false, active: true, removed: false }

  it('un tarif de la grille', () => {
    const decision = readDolibarrProductEvent(productAsDolibarrEvent(product))
    assert.equal(decision.kind, 'tarif')
    assert.equal(decision.kind === 'tarif' && decision.amountCents, 3500)
  })

  it('un service mensuel, un bien physique ignoré, un produit retiré', () => {
    const service = readDolibarrProductEvent(productAsDolibarrEvent({ ...product, ref: 'domiciliation', monthly: true }))
    assert.equal(service.kind === 'service' && service.nature, 'package')
    assert.equal(readDolibarrProductEvent(productAsDolibarrEvent({ ...product, ref: 'cafe', isService: false })).kind, 'ignore')
    const removed = readDolibarrProductEvent(productAsDolibarrEvent({ ...product, priceCents: null, removed: true }))
    assert.equal(removed.kind === 'tarif' && removed.removed, true)
  })
})

describe('corps reçus relus par le site', () => {
  it('une entreprise au format de l’API du site passe la lecture des tiers', () => {
    const read = readThirdParty({ dolibarrId: 'hs-42', nom: 'Studio Nord', statut: 'client', siret: null, adresse: { pays: 'FR' } })
    assert.equal(read.ok, true)
  })
})
