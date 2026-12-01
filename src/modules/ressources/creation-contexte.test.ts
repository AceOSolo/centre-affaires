import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { creationContext, newResourceHref } from './creation-contexte.ts'
import { resourceTypes } from './schema.ts'

describe('« Nouvelle ressource » part du rayon (ADR 096)', () => {
  it('depuis le parc des véhicules : le seul type véhicule, et retour à ce parc', () => {
    assert.deepEqual(creationContext({ type: 'vehicule' }), {
      types: ['vehicule'],
      initialType: 'vehicule',
      retour: '/ressources?type=vehicule',
    })
  })

  it('depuis le parc des casiers : les types des bureaux, casier choisi', () => {
    assert.deepEqual(creationContext({ type: 'casier' }), {
      types: ['bureau', 'casier'],
      initialType: 'casier',
      retour: '/ressources?type=casier',
    })
  })

  it('par le produit : ses types, le premier choisi', () => {
    assert.deepEqual(creationContext({ produit: 'bureaux' }), {
      types: ['bureau', 'casier'],
      initialType: 'bureau',
      retour: '/ressources?type=bureau',
    })
    assert.deepEqual(creationContext({ produit: 'vehicules' }).types, ['vehicule'])
  })

  it('le type l’emporte sur le produit', () => {
    assert.equal(creationContext({ type: 'salle', produit: 'vehicules' }).initialType, 'salle')
  })

  it('sans contexte ou avec un contexte inconnu : tous les types, comme avant', () => {
    for (const params of [{}, { type: 'fusee' }, { produit: 'inconnu' }]) {
      assert.deepEqual(creationContext(params), { types: [...resourceTypes], initialType: 'salle', retour: '/ressources' })
    }
  })

  it('un paramètre répété : le premier compte', () => {
    assert.equal(creationContext({ type: ['vehicule', 'salle'] }).initialType, 'vehicule')
  })

  it('le lien du parc porte son filtre', () => {
    assert.equal(newResourceHref('vehicule'), '/ressources/nouvelle?type=vehicule')
    assert.equal(newResourceHref(undefined), '/ressources/nouvelle')
  })
})
