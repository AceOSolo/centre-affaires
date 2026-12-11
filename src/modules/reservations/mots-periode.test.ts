import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { DEFAULT_FORMULA_LIMITS, choiceRejectionMessage, endDayIssueMessage } from './formules-periode.ts'
import { periodFieldLabels, periodWordsFor } from './mots-periode.ts'

/** Les mots du début et de la fin suivent le produit (recette du 11/12, lot 1). */
describe('mots de la période', () => {
  it('les espaces gardent « Arrivée » et « Départ »', () => {
    for (const type of ['salle', 'bureau', 'casier'] as const) {
      assert.equal(periodWordsFor(type).start, 'Arrivée')
      assert.equal(periodWordsFor(type).end, 'Départ')
    }
  })

  it('on part avec le véhicule au début, on le rend à la fin', () => {
    const words = periodWordsFor('vehicule')
    assert.equal(words.start, 'Départ')
    assert.equal(words.end, 'Retour')
    assert.deepEqual(periodFieldLabels(words), {
      startTime: 'Heure de départ',
      endDate: 'Jour de retour',
      endTime: 'Heure de retour',
      count: 'Jour de retour',
    })
  })

  it('le matériel se loue du début à la fin de la location', () => {
    const words = periodWordsFor('materiel')
    assert.equal(words.start, 'Début de la location')
    assert.equal(words.end, 'Fin de la location')
  })

  it('les messages d’erreur parlent les mots du produit', () => {
    const vehicule = periodWordsFor('vehicule')
    assert.equal(
      endDayIssueMessage({ kind: 'avant-arrivee' }, 3, String, vehicule),
      'Le retour ne peut pas précéder le départ.',
    )
    assert.equal(
      endDayIssueMessage({ kind: 'occupe' }, 3, String, periodWordsFor('materiel')),
      'L’espace n’est pas libre jusqu’à ce jour-là. Choisissez une fin plus tôt.',
    )
    assert.match(choiceRejectionMessage('jour-ferme', 1, DEFAULT_FORMULA_LIMITS, vehicule), /autre jour de départ\.$/)
    // Sans mots donnés : ceux des espaces, comme avant.
    assert.equal(endDayIssueMessage({ kind: 'avant-arrivee' }, 3, String), 'Le départ ne peut pas précéder l’arrivée.')
  })
})
