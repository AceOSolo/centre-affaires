import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { products } from '../ressources/produits.ts'
import {
  alertTypeOfResource,
  announcedToNobody,
  chooseAlertRecipients,
  describeAlertReceivers,
  requestAlertTypeLabels,
  requestAlertTypes,
  resolveAlertRecipients,
  type AlertMember,
} from './alertes.ts'
import { unannouncedJournalHref, unannouncedReason } from './cloche.ts'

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

  it('tous les cochés retirés : le défaut reprend, plutôt que personne (ADR 107)', () => {
    assert.deepEqual(resolveAlertRecipients([direction, pat, accueil], ['s']), { members: [pat], source: 'exploitants' })
  })

  it('sans exploitant, la direction ; sans direction non plus, personne (l’adresse du centre)', () => {
    assert.deepEqual(resolveAlertRecipients([direction, accueil], undefined), { members: [direction], source: 'direction' })
    assert.deepEqual(resolveAlertRecipients([accueil], undefined), { members: [], source: 'personne' })
    // Un réglage qui vise l'accueil reste servi, même sans exploitant.
    assert.deepEqual(resolveAlertRecipients([direction, accueil], ['a']), { members: [accueil], source: 'reglage' })
  })

  it('dit en clair qui reçoit aujourd’hui', () => {
    assert.equal(describeAlertReceivers(['Pat', 'Sam'], 'exploitants', null), 'Reçoit aujourd’hui : Pat, Sam — par défaut, les exploitants')
    assert.equal(
      describeAlertReceivers(['Alexis'], 'direction', null),
      'Reçoit aujourd’hui : Alexis — par défaut, la direction, faute d’exploitant',
    )
    assert.equal(
      describeAlertReceivers([], 'personne', 'contact@centre.exemple'),
      'Reçoit aujourd’hui : l’adresse du centre, contact@centre.exemple — personne dans l’équipe',
    )
    assert.match(describeAlertReceivers([], 'personne', null), /^Personne ne reçoit/)
  })

  it('un type de demande par produit, dans l’ordre du menu, puis « Autres demandes »', () => {
    assert.deepEqual(requestAlertTypes, [...products.map((product) => product.key), 'autres'])
    assert.equal(requestAlertTypeLabels.vehicules, 'Véhicule')
    assert.equal(requestAlertTypeLabels.autres, 'Autres demandes')
  })

  it('bandeau : une alerte non partie, ou refusée pour toutes ses adresses, n’a prévenu personne', () => {
    const base = { recipients: ['pat@centre.exemple', 'sam@centre.exemple'], failedRecipients: [] as string[] }
    assert.equal(announcedToNobody({ ...base, status: 'sent' }), false)
    assert.equal(announcedToNobody({ ...base, status: 'not_configured' }), true)
    assert.equal(announcedToNobody({ recipients: [], failedRecipients: [], status: 'skipped' }), true)
    assert.equal(announcedToNobody({ ...base, status: 'failed', failedRecipients: ['pat@centre.exemple'] }), false)
    assert.equal(announcedToNobody({ ...base, status: 'failed', failedRecipients: [...base.recipients] }), true)
  })

  it('bandeau : la raison en clair, et « Messages envoyés » du jour de l’alerte', () => {
    assert.equal(unannouncedReason('not_configured', null), 'l’envoi des courriels n’est pas configuré sur le serveur')
    assert.equal(
      unannouncedReason('skipped', 'Le centre n’a pas d’adresse de courriel : renseignez-la dans la configuration.'),
      'le centre n’a pas d’adresse de courriel : renseignez-la dans la configuration',
    )
    // 23h30 UTC le 10/12 = 00h30 le 11/12 à Paris : le jour du centre.
    assert.equal(
      unannouncedJournalHref(new Date('2026-12-10T23:30:00Z'), 'Europe/Paris'),
      '/notifications?du=2026-12-11&au=2026-12-11',
    )
  })

  it('une réservation relève du produit de sa ressource', () => {
    assert.equal(alertTypeOfResource('salle'), 'salles')
    assert.equal(alertTypeOfResource('casier'), 'bureaux')
    assert.equal(alertTypeOfResource('vehicule'), 'vehicules')
    assert.equal(alertTypeOfResource('boite_aux_lettres'), 'domiciliation')
  })
})
