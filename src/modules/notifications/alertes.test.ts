import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { products } from '../ressources/produits.ts'
import { alertTypeOfResource, chooseAlertRecipients, requestAlertTypeLabels, requestAlertTypes, type AlertMember } from './alertes.ts'

/** Destinataires du courriel « demande à valider » (ADR 090), la règle seule. */
describe('alertes des demandes : la règle', () => {
  const direction: AlertMember = { id: 'd', email: 'direction@centre.exemple', fullName: 'Alexis', role: 'super_admin' }
  const pat: AlertMember = { id: 'p', email: 'pat@centre.exemple', fullName: 'Pat', role: 'admin' }
  const sam: AlertMember = { id: 's', email: 'sam@centre.exemple', fullName: 'Sam', role: 'admin' }
  const accueil: AlertMember = { id: 'a', email: 'accueil@centre.exemple', fullName: null, role: 'staff' }
  const equipe = [direction, pat, sam, accueil]

  it('sans réglage, tous les exploitants, et eux seuls', () => {
    assert.deepEqual(chooseAlertRecipients(equipe, undefined), [pat, sam])
    assert.deepEqual(chooseAlertRecipients(equipe, []), [pat, sam])
  })

  it('avec un réglage, les seuls membres cochés, quel que soit leur rôle', () => {
    assert.deepEqual(chooseAlertRecipients(equipe, ['d', 'a']), [direction, accueil])
  })

  it('un membre coché puis retiré de l’équipe ne reçoit plus rien', () => {
    // `members` ne contient que les membres actifs : Sam, retiré, n'y est plus.
    assert.deepEqual(chooseAlertRecipients([direction, pat, accueil], ['s', 'p']), [pat])
  })

  it('un type de demande par produit, dans l’ordre du menu, puis « Autres demandes »', () => {
    assert.deepEqual(requestAlertTypes, [...products.map((product) => product.key), 'autres'])
    assert.equal(requestAlertTypeLabels.vehicules, 'Véhicule')
    assert.equal(requestAlertTypeLabels.autres, 'Autres demandes')
  })

  it('une réservation relève du produit de sa ressource', () => {
    assert.equal(alertTypeOfResource('salle'), 'salles')
    assert.equal(alertTypeOfResource('casier'), 'bureaux')
    assert.equal(alertTypeOfResource('vehicule'), 'vehicules')
    assert.equal(alertTypeOfResource('boite_aux_lettres'), 'domiciliation')
  })
})
