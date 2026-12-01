import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { chercherReglages, normaliserRecherche } from './recherche.ts'
import { reglagesSections } from './sections.ts'

const trouves = (recherche: string) =>
  chercherReglages(reglagesSections, recherche).flatMap((section) => section.links.map((link) => link.href))

/** Barre de recherche de la page Réglages (ADR 100). */
describe('recherche dans les réglages', () => {
  it('ignore majuscules, accents et apostrophes', () => {
    assert.equal(normaliserRecherche('  Équipe  D’ÉTAT '), 'equipe d etat')
    assert.deepEqual(trouves('EQUIPE'), trouves('équipe'))
    assert.ok(trouves('equipe').includes('/equipe'))
  })

  it('rend tout quand la recherche est vide', () => {
    assert.deepEqual(chercherReglages(reglagesSections, '   '), [...reglagesSections])
  })

  it('cherche dans le libellé, la phrase et les mots-clés', () => {
    // Libellé.
    assert.ok(trouves('logo').includes('/configuration#identite-courriels'))
    // Phrase.
    assert.ok(trouves('ouverture').includes('/disponibilites'))
    // Mots-clés seuls.
    assert.ok(trouves('mail').includes('/reglages/alertes'))
    assert.ok(trouves('tva').includes('/tarifs'))
    assert.ok(trouves('kbis').includes('/reglages/pieces'))
    assert.ok(trouves('dolibarr').includes('/reglages/crm'))
  })

  it('cherche aussi le titre du groupe', () => {
    const domiciliation = reglagesSections.find((section) => section.key === 'domiciliation')
    assert.ok(domiciliation)
    for (const link of domiciliation.links) assert.ok(trouves('domiciliation').includes(link.href), link.href)
  })

  it('demande chaque mot tapé, même en morceau', () => {
    assert.deepEqual(trouves('formulaire salles'), ['/reglages/formulaires/salle'])
    assert.ok(trouves('reexp').includes('/reglages/reexpedition'))
  })

  it('retire les groupes sans résultat, et ne trouve rien sans correspondance', () => {
    const sections = chercherReglages(reglagesSections, 'cloche')
    assert.deepEqual(sections.map((section) => section.key), ['clients'])
    assert.deepEqual(chercherReglages(reglagesSections, 'zzzz'), [])
  })
})
