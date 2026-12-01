import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'

import { crmConnectors } from './catalogue.ts'
import { crmShowcase, crmShowcaseState, crmLogoPath, orderShowcase } from './vitrine.ts'

/** La vitrine des CRM (ADR 098). */
describe('vitrine des CRM', () => {
  it('montre Dolibarr d’abord, puis les autres par ordre alphabétique', () => {
    assert.equal(crmShowcase[0].id, 'dolibarr')
    const others = crmShowcase.slice(1).map((entry) => entry.label)
    assert.deepEqual(others, [...others].sort((a, b) => a.localeCompare(b, 'fr')))
    assert.deepEqual(
      orderShowcase([
        { id: 'z', label: 'Zeta', logo: '', summary: '' },
        { id: 'a', label: 'alpha', logo: '', summary: '' },
        { id: 'd', label: 'Dolibarr', logo: '', summary: '', connector: 'dolibarr' },
      ]).map((entry) => entry.id),
      ['d', 'a', 'z'],
    )
  })

  it('ne rend réglables que les CRM qui ont un connecteur', () => {
    for (const entry of crmShowcase) {
      if (entry.connector) assert.ok(crmConnectors[entry.connector], entry.id)
      else assert.match(entry.keyPageUrl ?? '', /^https:\/\//, entry.id)
    }
    const ids = crmShowcase.map((entry) => entry.id)
    assert.equal(new Set(ids).size, ids.length)
  })

  it('a un logo dans le dépôt pour chaque CRM', () => {
    for (const entry of crmShowcase) {
      assert.ok(existsSync(new URL(`../../../public${crmLogoPath(entry)}`, import.meta.url)), entry.id)
    }
  })
})

describe('état de Dolibarr sur sa carte', () => {
  const availableFlows = ['quotes', 'products', 'third_parties'] as const

  it('est branché par le jeton de l’écran ou par celui du serveur', () => {
    const base = { enabledFlows: [], availableFlows }
    assert.equal(crmShowcaseState({ ...base, hasToken: true, serverToken: false }).connected, true)
    assert.equal(crmShowcaseState({ ...base, hasToken: false, serverToken: true }).connected, true)
    const off = crmShowcaseState({ ...base, hasToken: false, serverToken: false })
    assert.equal(off.connected, false)
    assert.equal(off.label, 'Pas encore branché')
  })

  it('compte les seuls flux ouverts que le connecteur sait servir', () => {
    const state = crmShowcaseState({
      hasToken: true,
      serverToken: false,
      enabledFlows: ['quotes', 'products', 'invoices'],
      availableFlows,
    })
    assert.equal(state.label, 'Branché')
    assert.equal(state.detail, '2 flux ouverts sur 3 : devis, produits et tarifs.')
    assert.equal(
      crmShowcaseState({ hasToken: true, serverToken: false, enabledFlows: [], availableFlows }).detail,
      'Aucun flux ouvert sur 3.',
    )
  })
})

describe('état d’un CRM en ligne sur sa carte (ADR 102)', () => {
  it('est branché quand ses identifiants sont enregistrés, quel que soit le jeton', () => {
    const base = { hasToken: false, serverToken: false, enabledFlows: [], availableFlows: ['quotes'] as const }
    assert.equal(crmShowcaseState({ ...base, credentialsSet: true }).connected, true)
    const off = crmShowcaseState({ ...base, hasToken: true, credentialsSet: false })
    assert.equal(off.connected, false)
    assert.equal(off.detail, 'Identifiants non réglés. Aucun flux ouvert sur 1.')
  })

  it('rend tous les CRM de la vitrine réglables', () => {
    for (const entry of crmShowcase) assert.ok(entry.connector, entry.id)
  })
})
